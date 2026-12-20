import json
import uuid
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import Client, TransactionTestCase, override_settings


@override_settings(DEKSI_PUBLIC_ENGINE_AI_ENABLED=True, DEKSI_ENGINE_AI_DAILY_LIMIT=3)
class PublicEngineAITests(TransactionTestCase):
    def setUp(self):
        self.client = Client(enforce_csrf_checks=True)
        self.admin = get_user_model().objects.create_user(username='engine-ai-admin', is_staff=True)
        permission = Permission.objects.get(codename='review_publicengineairequest')
        self.admin.user_permissions.add(permission)
        self.csrf = self.client.get('/api/auth/csrf/').json()['csrfToken']

    def post(self, body):
        return self.client.post('/api/public-engine-ai/requests/', json.dumps(body), content_type='application/json',
                                HTTP_X_CSRFTOKEN=self.csrf)

    def post_review(self, request_id, digest, decision, expert_review):
        return self.client.post(f'/api/admin/public-engine-ai/{request_id}/review/',
            json.dumps({'contentDigest': digest, 'decision': decision, 'notes': '',
                        'expertReview': expert_review}), content_type='application/json',
            HTTP_X_CSRFTOKEN=self.csrf)

    def test_public_click_queues_idempotently_but_never_generates_in_request(self):
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'availableMetrics': {'pmtb_share': {'value': '20.00', 'resultDigest': 'a' * 64}},
                'inputDigest': 'b' * 64, 'period': 'Q1 2025', 'resultDigest': 'a' * 64}) as snapshot, \
             patch('indicators.public_engine_ai.call_provider') as provider:
            body = {'requestKey': str(uuid.uuid4()), 'quarter': '2025-03-31'}
            first = self.post(body)
            again = self.post(body)
        self.assertEqual(first.status_code, 202)
        self.assertEqual(again.status_code, 200)
        self.assertEqual(first.json()['request']['status'], 'queued')
        self.assertEqual(again.json()['request']['requestKey'], first.json()['request']['requestKey'])
        provider.assert_not_called()
        self.assertEqual(snapshot.call_count, 1)

    def test_explicit_retry_creates_one_new_attempt_without_rewriting_failed_history(self):
        from indicators.public_engine_ai import PublicEngineAIError, calculate_snapshot, create_request, retry_request
        from indicators.models import PublicEngineAIRequest, PublicEngineAIDailyUsage
        from pathlib import Path
        metrics = json.loads((Path(__file__).parent / 'fixtures/engine_gdp_preview.json').read_text())['metrics']
        with patch('indicators.public_engine_ai.calculate_gdp_shares', return_value=metrics), \
                patch('indicators.public_engine_ai.call_provider') as provider:
            old, _ = create_request(uuid.uuid4(), '2025-03-31')
            old.status, old.error_code = 'failed', 'stale_input'
            old.save(update_fields=['status', 'error_code'])
            old.refresh_from_db()
            before = PublicEngineAIRequest.objects.filter(pk=old.pk).values().get()
            preview, created = retry_request(old.pk)
            self.assertFalse(created)
            self.assertEqual(preview.pk, old.pk)
            self.assertEqual(PublicEngineAIRequest.objects.count(), 1)
            fresh, created = retry_request(old.pk, confirm=True)
            self.assertTrue(created)
            self.assertNotEqual(fresh.pk, old.pk)
            self.assertEqual(fresh.attempt, old.attempt + 1)
            self.assertEqual(fresh.status, 'queued')
            self.assertIsNone(fresh.narrative)
            self.assertEqual(fresh.input_digest, calculate_snapshot('2025-03-31')['inputDigest'])
            self.assertEqual(PublicEngineAIRequest.objects.filter(pk=old.pk).values().get(), before)
            reused, created = create_request(uuid.uuid4(), '2025-03-31')
            self.assertFalse(created)
            self.assertEqual(reused.pk, fresh.pk)
            with self.assertRaises(PublicEngineAIError) as blocked:
                retry_request(old.pk, confirm=True)
            self.assertEqual(blocked.exception.code, 'retry_conflict')
            self.assertEqual(PublicEngineAIRequest.objects.count(), 2)
            self.assertEqual(sum(PublicEngineAIDailyUsage.objects.values_list('count', flat=True)), 2)
            provider.assert_not_called()

    def test_retry_blocks_unknown_active_stale_and_exhausted_quota_without_dispatch(self):
        from pathlib import Path
        from indicators.public_engine_ai import PublicEngineAIError, create_request, retry_request
        from indicators.models import PublicEngineAIRequest, PublicEngineAIDailyUsage
        metrics = json.loads((Path(__file__).parent / 'fixtures/engine_gdp_preview.json').read_text())['metrics']
        with patch('indicators.public_engine_ai.calculate_gdp_shares', return_value=metrics), \
                patch('indicators.public_engine_ai.call_provider') as provider:
            row, _ = create_request(uuid.uuid4(), '2025-03-31')
            for status in ('unknown', 'queued', 'running', 'ready', 'approved', 'rejected'):
                PublicEngineAIRequest.objects.filter(pk=row.pk).update(status=status, error_code='provider_error')
                with self.subTest(status=status), self.assertRaises(PublicEngineAIError) as denied:
                    retry_request(row.pk, confirm=True)
                self.assertEqual(denied.exception.code, 'retry_not_allowed')
            PublicEngineAIRequest.objects.filter(pk=row.pk).update(status='failed')
            with override_settings(DEKSI_ENGINE_AI_DAILY_LIMIT=1), self.assertRaises(PublicEngineAIError) as quota:
                retry_request(row.pk, confirm=True)
            self.assertEqual(quota.exception.code, 'daily_limit')
            with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                    'inputDigest': 'f' * 64, 'resultDigest': row.result_digest}), self.assertRaises(PublicEngineAIError) as stale:
                retry_request(row.pk, confirm=True)
            self.assertEqual(stale.exception.code, 'stale_input')
            PublicEngineAIRequest.objects.create(period_end='2025-06-30', input_digest='f' * 64,
                result_digest='a' * 64, snapshot={'period': 'Q2 2025'})
            with self.assertRaises(PublicEngineAIError) as busy:
                retry_request(row.pk, confirm=True)
            self.assertEqual(busy.exception.code, 'busy')
            self.assertEqual(PublicEngineAIRequest.objects.count(), 2)
            self.assertEqual(sum(PublicEngineAIDailyUsage.objects.values_list('count', flat=True)), 1)
            provider.assert_not_called()

    def test_retry_command_defaults_to_preview_and_requires_the_exact_confirm_flag(self):
        import io
        from contextlib import redirect_stderr
        from pathlib import Path
        from django.core.management import call_command
        from indicators.public_engine_ai import create_request
        from indicators.management.commands.retry_public_engine_ai import Command
        from django.core.management.base import CommandError
        from indicators.models import PublicEngineAIRequest
        metrics = json.loads((Path(__file__).parent / 'fixtures/engine_gdp_preview.json').read_text())['metrics']
        with patch('indicators.public_engine_ai.calculate_gdp_shares', return_value=metrics), \
                patch('indicators.public_engine_ai.call_provider') as provider:
            row, _ = create_request(uuid.uuid4(), '2025-03-31')
            row.status, row.error_code = 'failed', 'stale_input'
            row.save(update_fields=['status', 'error_code'])
            preview = io.StringIO()
            call_command('retry_public_engine_ai', request_id=row.pk, stdout=preview)
            self.assertFalse(json.loads(preview.getvalue())['created'])
            self.assertEqual(PublicEngineAIRequest.objects.count(), 1)
            with redirect_stderr(io.StringIO()), self.assertRaises(CommandError):
                Command().create_parser('manage.py', 'retry_public_engine_ai').parse_args(['--request-id', str(row.pk), '--conf'])
            output = io.StringIO()
            call_command('retry_public_engine_ai', request_id=row.pk, confirm=True, stdout=output)
            result = json.loads(output.getvalue())
            self.assertTrue(result['created'])
            self.assertFalse(result['providerCalledByCommand'])
            self.assertEqual(PublicEngineAIRequest.objects.count(), 2)
            provider.assert_not_called()

    def test_public_read_hides_unapproved_and_requires_exact_metric_digest(self):
        from indicators.public_engine_ai import create_request
        from indicators.models import PublicEngineAIRequest
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'availableMetrics': {'pmtb_share': {'value': '20.00', 'resultDigest': 'a' * 64, 'inputDigest': 'c' * 64}},
                'inputDigest': 'b' * 64, 'period': 'Q1 2025', 'resultDigest': 'a' * 64}):
            row, _ = create_request(uuid.uuid4(), '2025-03-31')
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}):
            response = self.client.get(f'/api/public-engine-ai/requests/{row.request_key}/')
        self.assertEqual(response.json()['request']['status'], 'queued')
        self.assertNotIn('narrative', response.json()['request'])
        row.status = PublicEngineAIRequest.Status.APPROVED
        row.approved_result_digest = 'a' * 64
        row.narrative = {'summary': '<script>alert(1)</script>'}
        from indicators.public_engine_ai import _review_digest
        row.approved_content_digest = _review_digest(row)
        row.save(update_fields=['status', 'approved_result_digest', 'approved_content_digest', 'narrative'])
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}):
            response = self.client.get(f'/api/public-engine-ai/requests/{row.request_key}/')
        self.assertNotIn('<script>', response.content.decode())
        self.assertEqual(response.json()['request']['resultDigest'], 'a' * 64)
        self.assertEqual(response.json()['request']['metricsBinding'], {
            'pmtb_share': {'inputDigest': 'c' * 64, 'resultDigest': 'a' * 64}})

    def test_ready_current_narrative_is_public_before_expert_review(self):
        from indicators.models import PublicEngineAIRequest
        from indicators.public_engine_ai import _review_digest
        row = PublicEngineAIRequest.objects.create(
            period_end='2025-03-31', input_digest='b' * 64, result_digest='a' * 64,
            status=PublicEngineAIRequest.Status.READY,
            snapshot={'period': 'Q1 2025', 'availableMetrics': {
                'pmtb_share': {'inputDigest': 'c' * 64, 'resultDigest': 'a' * 64}}},
            narrative={'summary': 'Penjelasan hasil sintetis.'})
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}):
            response = self.client.get(f'/api/public-engine-ai/requests/{row.request_key}/')
        body = response.json()['request']
        self.assertEqual(body['status'], 'ready')
        self.assertEqual(body['contentDigest'], _review_digest(row))
        self.assertEqual(body['narrative'], row.narrative)
        self.assertIsNone(body['expertReview'])

    def test_approval_requires_valid_expert_metadata_and_never_creates_a_partial_audit(self):
        from django.utils import timezone
        from indicators.models import PublicEngineAIRequest, PublicEngineAIReview
        from indicators.public_engine_ai import _review_digest
        row = PublicEngineAIRequest.objects.create(period_end='2025-03-31', input_digest='b' * 64,
            result_digest='a' * 64, status='ready', snapshot={'period': 'Q1 2025'},
            narrative={'summary': 'Teks sintetis.'})
        digest = _review_digest(row)
        self.client.force_login(self.admin)
        today = timezone.localdate().isoformat()
        invalid = [None, {}, {'expertName': '', 'reviewedOn': today, 'confirmed': True},
            {'expertName': '   ', 'reviewedOn': today, 'confirmed': True},
            {'expertName': '<img>', 'reviewedOn': today, 'confirmed': True},
            {'expertName': 'Nama\x1f', 'reviewedOn': today, 'confirmed': True},
            {'expertName': 'Nama&Co', 'reviewedOn': today, 'confirmed': True},
            {'expertName': ' Nama ', 'reviewedOn': today, 'confirmed': True},
            {'expertName': 'x' * 121, 'reviewedOn': today, 'confirmed': True},
            {'expertName': 'Nama', 'reviewedOn': '2025-02-29', 'confirmed': True},
            {'expertName': 'Nama', 'reviewedOn': '2099-01-01', 'confirmed': True},
            {'expertName': 'Nama', 'reviewedOn': today, 'confirmed': False}]
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}):
            for metadata in invalid:
                with self.subTest(metadata=metadata):
                    response = self.post_review(row.pk, digest, 'approved', metadata)
                    self.assertEqual(response.status_code, 400)
        self.assertEqual(PublicEngineAIReview.objects.filter(request=row).count(), 0)
        self.assertEqual(PublicEngineAIRequest.objects.get(pk=row.pk).status, 'ready')
        valid = {'expertName': 'Nama Ekonom', 'reviewedOn': timezone.localdate().isoformat(), 'confirmed': True}
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}):
            response = self.post_review(row.pk, digest, 'approved', valid)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(PublicEngineAIReview.objects.get(request=row).expert_name, 'Nama Ekonom')

    def test_historical_approval_without_expert_review_can_be_reviewed_once(self):
        from django.utils import timezone
        from indicators.models import PublicEngineAIRequest, PublicEngineAIReview
        from indicators.public_engine_ai import _review_digest
        row = PublicEngineAIRequest.objects.create(period_end='2025-03-31', input_digest='b' * 64,
            result_digest='a' * 64, status='approved', snapshot={'period': 'Q1 2025', 'availableMetrics': {
                'pmtb_share': {'inputDigest': 'c' * 64, 'resultDigest': 'a' * 64}}},
            narrative={'summary': 'Teks lama.'}, approved_result_digest='a' * 64,
            approved_content_digest='')
        digest = _review_digest(row)
        PublicEngineAIReview.objects.create(request=row, result_digest=row.result_digest,
            content_digest=digest, decision='approved', notes='Approval Admin historis', reviewed_by=self.admin)
        self.client.force_login(self.admin)
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}):
            historical = self.client.get(f'/api/public-engine-ai/requests/{row.request_key}/').json()['request']
        self.assertIsNone(historical['expertReview'])
        payload = {'expertName': 'Nama Ekonom', 'reviewedOn': timezone.localdate().isoformat(), 'confirmed': True}
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}):
            response = self.post_review(row.pk, digest, 'approved', payload)
            self.assertEqual(response.status_code, 200)
            public = self.client.get(f'/api/public-engine-ai/requests/{row.request_key}/').json()['request']
            self.assertEqual(public['expertReview']['expertName'], 'Nama Ekonom')
            again = self.post_review(row.pk, digest, 'approved', payload)
        self.assertEqual(again.status_code, 409)
        self.assertEqual(PublicEngineAIReview.objects.filter(request=row).count(), 2)

    def test_worker_is_disabled_by_default_and_does_not_claim_or_send(self):
        with override_settings(DEKSI_PUBLIC_ENGINE_AI_ENABLED=False):
            from indicators.public_engine_ai import run_once
            with patch('indicators.public_engine_ai.call_provider') as provider:
                self.assertIsNone(run_once())
            provider.assert_not_called()

    @override_settings(DEKSI_PUBLIC_ENGINE_AI_MODEL='gemini-synthetic-test')
    def test_worker_persists_safe_reason_and_command_prints_it_without_replaying_history(self):
        import io
        from pathlib import Path
        import httpx
        from django.core.management import call_command
        from indicators.models import PublicEngineAIRequest, PublicEngineAIReview
        from indicators.public_engine_ai import calculate_snapshot, run_once
        old = PublicEngineAIRequest.objects.create(period_end='2026-09-30', status='failed',
            error_code='invalid_output', input_digest='d' * 64, result_digest='e' * 64,
            snapshot={'period': 'Q3 2026'})
        before = PublicEngineAIRequest.objects.filter(pk=old.pk).values().get()
        packet = json.loads((Path(__file__).parent / 'fixtures/engine_gdp_preview.json').read_text())
        with patch('indicators.public_engine_ai.calculate_gdp_shares', return_value=packet['metrics']):
            snapshot = calculate_snapshot('2025-03-31')
        queued = PublicEngineAIRequest.objects.create(period_end='2025-03-31', input_digest=snapshot['inputDigest'],
            result_digest=snapshot['resultDigest'], snapshot=snapshot)
        calls = []
        output = {'summary': 'Porsi komponen dalam total PDB.', 'meaning': 'Bukan pertumbuhan.',
            'comparison': None, 'limitations': 'Belum diverifikasi independen.',
            'factRefs': [f'metrics.{key}' for key in packet['metrics']]}
        marker = 'SYNTHETIC-PRIVATE-MODEL-NOT-LOGGED'
        def handle(request):
            calls.append(request)
            return httpx.Response(200, json={'model': marker, 'choices': [{'finish_reason': 'stop',
                'message': {'role': 'assistant', 'content': json.dumps(output)}}]})
        stdout = io.StringIO()
        with patch.dict('os.environ', {'GEMINI_API_KEY': 'SYNTHETIC-NOT-A-REAL-KEY'}), \
             patch('indicators.public_engine_ai.calculate_gdp_shares', return_value=packet['metrics']), \
             patch('indicators.management.commands.process_public_engine_ai.run_once',
                   side_effect=lambda: run_once(transport=httpx.MockTransport(handle))):
            call_command('process_public_engine_ai', once=True, stdout=stdout)
            call_command('process_public_engine_ai', once=True, stdout=stdout)
        queued.refresh_from_db()
        self.assertEqual(queued.status, 'failed')
        self.assertEqual(queued.error_code, 'invalid_output.model_mismatch')
        self.assertIsNone(queued.narrative)
        self.assertIn('error code invalid_output.model_mismatch', stdout.getvalue())
        self.assertNotIn(marker, stdout.getvalue())
        self.assertNotIn('SYNTHETIC-NOT-A-REAL-KEY', stdout.getvalue())
        self.assertEqual(len(calls), 1)
        self.assertEqual(PublicEngineAIReview.objects.count(), 0)
        self.assertEqual(PublicEngineAIRequest.objects.filter(pk=old.pk).values().get(), before)

    def test_worker_accepts_only_fixed_diagnostic_labels_within_existing_field_size(self):
        from indicators.ai_narrative_policy import INVALID_OUTPUT_REASONS, NarrativeError
        from indicators.models import PublicEngineAIRequest
        from indicators.public_engine_ai import run_once
        for index, reason in enumerate(sorted(INVALID_OUTPUT_REASONS)):
            row = PublicEngineAIRequest.objects.create(period_end='2025-03-31',
                input_digest=f'{index:064x}', result_digest='a' * 64, snapshot={'period': 'Q1 2025'})
            with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                    'inputDigest': row.input_digest, 'resultDigest': row.result_digest}), \
                 patch('indicators.public_engine_ai.call_provider',
                       side_effect=NarrativeError('invalid_output', reason=reason)) as provider:
                saved = run_once()
                self.assertIsNone(run_once())
            with self.subTest(reason=reason):
                assert saved is not None
                self.assertEqual(saved.pk, row.pk)
                self.assertEqual(saved.error_code, 'invalid_output.' + reason)
                self.assertLessEqual(len(saved.error_code), PublicEngineAIRequest._meta.get_field('error_code').max_length)
                self.assertEqual(provider.call_count, 1)
        error = NarrativeError('invalid_output')
        error.reason = 'SYNTHETIC SECRET\nforged log'
        row = PublicEngineAIRequest.objects.create(period_end='2025-06-30', input_digest='f' * 64,
            result_digest='a' * 64, snapshot={'period': 'Q2 2025'})
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}), \
             patch('indicators.public_engine_ai.call_provider', side_effect=error):
            saved = run_once()
            assert saved is not None
            self.assertEqual(saved.error_code, 'invalid_output')

    def test_prompt_version_changes_request_identity_without_rewriting_history_or_generating(self):
        from pathlib import Path
        from indicators.ai_engine_pilot import PROMPT_VERSION
        from indicators.models import PublicEngineAIRequest
        from indicators.public_engine_ai import calculate_snapshot, create_request, serialize_public
        self.assertEqual(PROMPT_VERSION, 'gdp-shares-plain-id.v2')
        metrics = json.loads((Path(__file__).parent / 'fixtures/engine_gdp_preview.json').read_text())['metrics']
        with patch('indicators.public_engine_ai.calculate_gdp_shares', return_value=metrics), \
             patch('indicators.public_engine_ai.call_provider') as provider:
            with patch('indicators.ai_engine_pilot.PROMPT_VERSION', 'gdp-shares-plain-id.v1'):
                old, created = create_request(uuid.uuid4(), '2025-03-31')
                self.assertTrue(created)
                old.status = 'failed'
                old.error_code = 'invalid_output'
                old.save(update_fields=['status', 'error_code'])
                old.refresh_from_db()
                legacy_snapshot = calculate_snapshot('2025-03-31')
            before = PublicEngineAIRequest.objects.filter(pk=old.pk).values().get()
            current_snapshot = calculate_snapshot('2025-03-31')
            self.assertNotEqual(current_snapshot['inputDigest'], legacy_snapshot['inputDigest'])
            self.assertEqual(current_snapshot['resultDigest'], legacy_snapshot['resultDigest'])
            self.assertEqual(current_snapshot['availableMetrics'], legacy_snapshot['availableMetrics'])
            reused, created = create_request(old.request_key, '2025-03-31')
            self.assertFalse(created)
            self.assertEqual(reused.pk, old.pk)
            fresh, created = create_request(uuid.uuid4(), '2025-03-31')
            self.assertTrue(created)
            self.assertNotEqual(fresh.pk, old.pk)
            self.assertEqual(fresh.status, 'queued')
            self.assertIsNone(fresh.narrative)
            self.assertEqual(fresh.approved_content_digest, '')
            public = serialize_public(old)
            self.assertEqual(public['status'], 'stale')
            self.assertNotIn('narrative', public)
            self.assertEqual(PublicEngineAIRequest.objects.filter(pk=old.pk).values().get(), before)
            provider.assert_not_called()

    def test_worker_does_not_send_a_queued_request_from_the_previous_prompt_version(self):
        from pathlib import Path
        from indicators.models import PublicEngineAIDailyUsage, PublicEngineAIRequest
        from indicators.public_engine_ai import create_request, run_once
        metrics = json.loads((Path(__file__).parent / 'fixtures/engine_gdp_preview.json').read_text())['metrics']
        PublicEngineAIRequest.objects.create(period_end='2026-09-30', status='failed',
            error_code='invalid_output', input_digest='d' * 64, result_digest='e' * 64,
            snapshot={'period': 'Q3 2026', 'fixture': 'synthetic history'})
        with patch('indicators.public_engine_ai.calculate_gdp_shares', return_value=metrics):
            with patch('indicators.ai_engine_pilot.PROMPT_VERSION', 'gdp-shares-plain-id.v1'):
                queued, _ = create_request(uuid.uuid4(), '2025-03-31')
            content_before = queued.snapshot
            history_before = list(PublicEngineAIRequest.objects.exclude(pk=queued.pk).order_by('id').values())
            usage_before = list(PublicEngineAIDailyUsage.objects.order_by('day').values())
            with patch('indicators.public_engine_ai.call_provider', return_value=({}, None)) as provider:
                result = run_once()
                provider.assert_not_called()
                self.assertIsNone(run_once())
                provider.assert_not_called()
        assert result is not None
        self.assertEqual(result.pk, queued.pk)
        self.assertEqual(result.status, 'failed')
        self.assertEqual(result.error_code, 'stale_input')
        self.assertIsNone(result.narrative)
        self.assertEqual(result.snapshot, content_before)
        self.assertEqual(result.input_digest, queued.input_digest)
        self.assertEqual(list(PublicEngineAIRequest.objects.exclude(pk=queued.pk).order_by('id').values()), history_before)
        self.assertEqual(list(PublicEngineAIDailyUsage.objects.order_by('day').values()), usage_before)

    def test_worker_rejects_changed_or_unavailable_inputs_without_calling_provider(self):
        from indicators.models import PublicEngineAIRequest
        from indicators.public_engine_ai import PublicEngineAIError, run_once
        cases = [
            {'inputDigest': 'c' * 64, 'resultDigest': 'a' * 64},
            {'inputDigest': 'b' * 64, 'resultDigest': 'c' * 64},
            PublicEngineAIError('no_available_metrics', 409),
            ValueError('SYNTHETIC unavailable source'),
        ]
        for index, current in enumerate(cases):
            row = PublicEngineAIRequest.objects.create(period_end='2025-03-31',
                input_digest=f'{index:064x}', result_digest='a' * 64, snapshot={'period': 'Q1 2025'})
            if isinstance(current, dict):
                current = {**current, 'inputDigest': row.input_digest if index == 1 else current['inputDigest']}
            with self.subTest(case=index), \
                 patch('indicators.public_engine_ai.calculate_snapshot', side_effect=[current]) as calculate, \
                 patch('indicators.public_engine_ai.call_provider') as provider:
                result = run_once()
                assert result is not None
                self.assertEqual(result.status, 'failed')
                self.assertEqual(result.error_code, 'stale_input')
                self.assertEqual(result.snapshot, row.snapshot)
                self.assertIsNotNone(result.completed_at)
                self.assertIsNone(result.narrative)
                self.assertIsNone(run_once())
                self.assertEqual(calculate.call_count, 1)
                provider.assert_not_called()

    def test_daily_hard_cap_is_enforced(self):
        from indicators.public_engine_ai import create_request
        from indicators.models import PublicEngineAIRequest
        snapshots = [{'availableMetrics': {'pmtb_share': {'value': '20.00', 'resultDigest': str(i) * 64}},
                      'inputDigest': str(i + 1) * 64, 'period': 'Q1 2025', 'resultDigest': str(i) * 64}
                     for i in range(1, 5)]
        with patch('indicators.public_engine_ai.calculate_snapshot', side_effect=snapshots):
            for _ in range(3):
                create_request(uuid.uuid4(), '2025-03-31')
            with self.assertRaises(Exception):
                create_request(uuid.uuid4(), '2025-03-31')
        self.assertEqual(PublicEngineAIRequest.objects.count(), 3)

    def test_admin_review_requires_staff_and_csrf(self):
        response = self.client.post('/api/admin/public-engine-ai/1/review/', '{}', content_type='application/json')
        self.assertEqual(response.status_code, 403)
        self.client.force_login(self.admin)
        response = self.client.post('/api/admin/public-engine-ai/1/review/',
            json.dumps({'contentDigest': 'a' * 64, 'decision': 'approved', 'notes': '',
                        'expertReview': {'expertName': 'Dr. Contoh', 'reviewedOn': '2026-12-20', 'confirmed': True}}),
            content_type='application/json', HTTP_X_CSRFTOKEN=self.csrf)
        self.assertEqual(response.status_code, 404)

    def test_worker_marks_abandoned_claim_unknown_without_retry(self):
        from datetime import timedelta
        from django.utils import timezone
        from indicators.public_engine_ai import create_request, run_once
        from indicators.models import PublicEngineAIRequest
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'availableMetrics': {'pmtb_share': {'value': '20.00', 'resultDigest': 'a' * 64}},
                'inputDigest': 'b' * 64, 'period': 'Q1 2025', 'resultDigest': 'a' * 64}):
            row, _ = create_request(uuid.uuid4(), '2025-03-31')
        row.status = PublicEngineAIRequest.Status.RUNNING
        row.claimed_at = timezone.now() - timedelta(minutes=4)
        row.save(update_fields=['status', 'claimed_at'])
        with patch('indicators.public_engine_ai.call_provider') as provider:
            result = run_once()
        row.refresh_from_db()
        self.assertIsNone(result)
        self.assertEqual(row.status, PublicEngineAIRequest.Status.UNKNOWN)
        provider.assert_not_called()

    def test_staff_without_review_permission_cannot_read_admin_queue(self):
        staff = get_user_model().objects.create_user(username='staff-no-review', is_staff=True)
        self.client.force_login(staff)
        self.assertEqual(self.client.get('/api/admin/public-engine-ai/').status_code, 403)

    def test_exact_admin_readback_retains_decision_when_inputs_become_stale(self):
        from indicators.models import PublicEngineAIRequest, PublicEngineAIReview
        from indicators.public_engine_ai import _review_digest
        row = PublicEngineAIRequest.objects.create(
            period_end='2025-03-31', input_digest='b' * 64, result_digest='a' * 64,
            status='approved', snapshot={'period': 'Q1 2025'}, narrative={'summary': 'synthetic'})
        digest = _review_digest(row)
        PublicEngineAIReview.objects.create(request=row, result_digest=row.result_digest,
            content_digest=digest, decision='approved', notes='synthetic review', reviewed_by=self.admin)
        self.client.force_login(self.admin)
        with patch('indicators.public_engine_ai.calculate_snapshot', side_effect=ValueError('unavailable')), \
             patch('indicators.public_engine_ai.call_provider') as provider:
            response = self.client.get(f'/api/admin/public-engine-ai/{row.pk}/')
        self.assertEqual(response.status_code, 200)
        body = response.json()['request']
        self.assertEqual(body['id'], row.pk)
        self.assertEqual(body['contentDigest'], digest)
        self.assertEqual(body['review']['contentDigest'], digest)
        self.assertEqual(body['review']['decision'], 'approved')
        self.assertIsNone(body['review']['expertReview'])
        self.assertFalse(body['current'])
        self.assertEqual(body['review']['notes'], 'synthetic review')
        self.assertNotIn('reviewedBy', body['review'])
        self.assertEqual(response['Cache-Control'], 'no-store')
        provider.assert_not_called()

    def test_exact_readback_permissions_and_nondecision_states(self):
        from indicators.models import PublicEngineAIRequest
        row = PublicEngineAIRequest.objects.create(period_end='2025-03-31', input_digest='b' * 64,
            result_digest='a' * 64, snapshot={'period': 'Q1 2025'}, status='ready')
        url = f'/api/admin/public-engine-ai/{row.pk}/'
        self.assertEqual(self.client.get(url).status_code, 403)
        staff = get_user_model().objects.create_user(username='readback-no-permission', is_staff=True)
        self.client.force_login(staff)
        self.assertEqual(self.client.get(url).status_code, 403)
        self.client.force_login(self.admin)
        with patch('indicators.public_engine_ai.calculate_snapshot', return_value={
                'inputDigest': row.input_digest, 'resultDigest': row.result_digest}):
            body = self.client.get(url).json()['request']
        self.assertEqual(body['status'], 'ready')
        self.assertTrue(body['current'])
        self.assertIsNone(body['review'])
        self.assertEqual(self.client.get('/api/admin/public-engine-ai/9999999/').status_code, 404)
        self.assertEqual(self.client.post(url, '{}', content_type='application/json',
            HTTP_X_CSRFTOKEN=self.csrf).status_code, 405)
        # A status label alone must not invent an audit record for the consumer.
        for status in ('approved', 'rejected', 'stale', 'failed', 'unknown'):
            with self.subTest(status=status):
                PublicEngineAIRequest.objects.filter(pk=row.pk).update(status=status)
                body = self.client.get(url).json()['request']
                self.assertEqual(body['status'], status)
                self.assertIsNone(body['review'])
        self.admin.is_staff = False
        self.admin.save(update_fields=['is_staff'])
        self.assertEqual(self.client.get(url).status_code, 403)
        self.admin.is_staff = True
        self.admin.is_active = False
        self.admin.save(update_fields=['is_staff', 'is_active'])
        self.assertEqual(self.client.get(url).status_code, 403)

    @override_settings(DEKSI_PUBLIC_ENGINE_AI_MODEL='gemini-synthetic-test')
    def test_partial_metric_queue_worker_review_and_public_read(self):
        from pathlib import Path
        import httpx
        from indicators.models import PublicEngineAIReview
        from indicators.public_engine_ai import run_once
        packet = json.loads((Path(__file__).parent / 'fixtures/engine_gdp_preview.json').read_text())
        metrics = {'pmtb_share': packet['metrics']['pmtb_share']}
        output = {'summary': 'Porsi komponen dalam PDB.', 'meaning': 'PMTB dibandingkan total PDB.',
                  'comparison': None, 'limitations': 'Status revisi dan tanggal rilis belum diketahui.',
                  'factRefs': ['metrics.pmtb_share']}
        calls = []
        def handle(request):
            calls.append(json.loads(request.content))
            return httpx.Response(200, json={'model': 'gemini-synthetic-test', 'choices': [
                {'finish_reason': 'stop', 'message': {'role': 'assistant', 'content': json.dumps(output)}}]})
        with patch('indicators.public_engine_ai.calculate_gdp_shares', return_value=metrics), \
             patch.dict('os.environ', {'GEMINI_API_KEY': 'synthetic-test-key'}):
            response = self.post({'requestKey': str(uuid.uuid4()), 'quarter': '2025-03-31'})
            self.assertEqual(response.status_code, 202)
            key = response.json()['request']['requestKey']
            worker = run_once(transport=httpx.MockTransport(handle))
            self.assertIsNotNone(worker)
            self.assertEqual(worker.status, 'ready')
            public = self.client.get(f'/api/public-engine-ai/requests/{key}/').json()['request']
            self.assertEqual(public['status'], 'ready')
            self.assertEqual(public['narrative'], output)
            self.assertIsNone(public['expertReview'])
            self.client.force_login(self.admin)
            queue = self.client.get('/api/admin/public-engine-ai/').json()['items']
            self.assertEqual(len(queue), 1)
            review = self.client.post(f'/api/admin/public-engine-ai/{worker.pk}/review/',
                json.dumps({'contentDigest': queue[0]['contentDigest'], 'decision': 'approved', 'notes': '',
                    'expertReview': {'expertName': 'Dr. Contoh', 'reviewedOn': '2026-12-20', 'confirmed': True}}),
                content_type='application/json', HTTP_X_CSRFTOKEN=self.csrf)
            self.assertEqual(review.status_code, 200)
            public = self.client.get(f'/api/public-engine-ai/requests/{key}/').json()['request']
            self.assertEqual(public['narrative'], output)
            self.assertEqual(set(public['metricsBinding']), {'pmtb_share'})
            self.assertEqual(public['expertReview']['expertName'], 'Dr. Contoh')
            self.assertEqual(public['expertReview']['reviewedOn'], '2026-12-20')
            self.assertEqual(public['expertReview']['contentDigest'], queue[0]['contentDigest'])
            queue_after = self.client.get('/api/admin/public-engine-ai/').json()['items']
            self.assertEqual(queue_after[0]['status'], 'approved')
            withdrawal = self.client.post(f'/api/admin/public-engine-ai/{worker.pk}/review/',
                json.dumps({'contentDigest': queue[0]['contentDigest'], 'decision': 'rejected', 'notes': 'Penarikan',
                            'expertReview': None}), content_type='application/json', HTTP_X_CSRFTOKEN=self.csrf)
            self.assertEqual(withdrawal.status_code, 200)
            self.assertEqual(withdrawal.json()['status'], 'rejected')
            self.assertIsNone(self.client.get(f'/api/public-engine-ai/requests/{key}/').json()['request'].get('narrative'))
            self.assertEqual(PublicEngineAIReview.objects.filter(request=worker).count(), 2)
            self.assertEqual(len(calls), 1)
