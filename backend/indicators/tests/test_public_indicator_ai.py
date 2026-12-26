"""Offline tests for card-bound explanations; all provider calls use fakes."""
import uuid
from unittest.mock import patch

from django.test import TransactionTestCase, override_settings
from django.contrib.auth import get_user_model

from indicators.models import Indicator, Observation, RawFile, Source


@override_settings(DEKSI_PUBLIC_ENGINE_AI_ENABLED=True, DEKSI_ENGINE_AI_DAILY_LIMIT=1)
class PublicIndicatorAIContractTests(TransactionTestCase):
    def setUp(self):
        self.reviewer = get_user_model().objects.create_user(username='source-reviewer-synthetic')
        self.source, _ = Source.objects.get_or_create(source_id='BPS', defaults={
            'source_name':'BPS', 'institution':'BPS', 'primary_url':'https://www.bps.go.id/', 'frequency':'quarterly'})
        self.indicator, _ = Indicator.objects.get_or_create(code='pdb', defaults={
            'name':'Pertumbuhan PDB', 'category':'ekonomi', 'unit':'%'})
        from indicators.storage import save_raw
        self.raw, _ = save_raw(self.source, b'offline synthetic raw', 'fixture.csv')
        self.current = Observation.objects.create(indicator=self.indicator, source=self.source, raw_file=self.raw,
            observation_date='1900-03-31', period_label='Q1 1900', frequency='quarterly', data_type='yoy',
            value='5.000000', unit='%', publication_date='1900-04-15',
            validation_status=Observation.Status.PUBLISHED, reviewed_by=self.reviewer, reviewed_at='1900-04-16T00:00:00Z')
        self.binding = {'value':'5', 'unit':'%', 'period':'Q1 1900', 'observationDate':'1900-03-31',
            'frequency':'quarterly', 'dataType':'yoy', 'sourceId':'BPS', 'publicationDate':'1900-04-15',
            'retrievedAt':self.raw.retrieved_at.isoformat()}

    def test_six_indicator_snapshot_contexts_are_explicitly_allowlisted(self):
        from indicators.public_indicator_ai import INDICATOR_CONTEXTS
        self.assertEqual(set(INDICATOR_CONTEXTS), {'pdb','inflasi','fiskal','investasi','birate','tpt'})
        self.assertEqual(INDICATOR_CONTEXTS['pdb']['frequency'], 'quarterly')
        self.assertEqual(INDICATOR_CONTEXTS['inflasi']['sourceId'], 'BPS')
        self.assertEqual(INDICATOR_CONTEXTS['fiskal']['dataType'], 'cumulative_ytd')
        self.assertEqual(INDICATOR_CONTEXTS['investasi']['dataType'], 'derived_sum')
        self.assertEqual(INDICATOR_CONTEXTS['birate']['frequency'], 'adhoc')
        self.assertEqual(INDICATOR_CONTEXTS['tpt']['frequency'], 'semiannual')

    def test_current_ready_is_public_before_expert_review(self):
        from types import SimpleNamespace
        from indicators.public_indicator_ai import serialize_public, _content_digest
        row = SimpleNamespace(request_key=uuid.uuid4(), indicator_code='pdb', status='ready', period='Q1 1900',
            binding=self.binding, input_digest='b' * 64, result_digest='c' * 64, content_digest='d' * 64,
            snapshot={'synthetic':True}, narrative={'summary':'Contoh ringkas.', 'meaning':'Makna sederhana.', 'impact':'Dapat berdampak.',
                'limitations':'Bukan kepastian.', 'factRefs':['facts.current']})
        row.content_digest = _content_digest(row)
        with patch('indicators.public_indicator_ai._is_current', return_value=True):
            dto = serialize_public(row)
        self.assertEqual(dto['status'], 'ready')
        self.assertIsNone(dto['expertReview'])
        self.assertEqual(dto['narrative']['factRefs'], ['facts.current'])

    def test_every_indicator_context_resolves_its_exact_production_pair(self):
        from indicators.public_indicator_ai import INDICATOR_CONTEXTS, calculate_snapshot
        from indicators.storage import save_raw
        for code, context in INDICATOR_CONTEXTS.items():
            source, _ = Source.objects.get_or_create(source_id=context['sourceId'], defaults={
                'source_name':context['sourceId'], 'institution':context['sourceId'],
                'primary_url':'https://www.example.test/', 'frequency':context['frequency']})
            indicator, _ = Indicator.objects.get_or_create(code=code, defaults={
                'name':code, 'category':'test', 'unit':context['unit']})
            raw, _ = save_raw(source, ('raw-' + code).encode(), code + '.csv')
            observation, _ = Observation.objects.get_or_create(indicator=indicator, source=source,
                observation_date='1900-06-30', data_type=context['dataType'], defaults={
                    'raw_file':raw, 'period_label':'synthetic period', 'frequency':context['frequency'],
                    'value':'5', 'unit':context['unit'], 'publication_date':'1900-07-15',
                    'validation_status':Observation.Status.PUBLISHED, 'reviewed_by':self.reviewer, 'reviewed_at':'1900-07-16T00:00:00Z'})
            binding = {'value':'5','unit':context['unit'],'period':observation.period_label,
                'observationDate':'1900-06-30','frequency':context['frequency'],'dataType':context['dataType'],
                'sourceId':context['sourceId'],'publicationDate':'1900-07-15',
                'retrievedAt':raw.retrieved_at.isoformat()}
            self.assertEqual(calculate_snapshot(code,binding)['facts']['current']['sourceId'],context['sourceId'])

    def test_provider_transport_is_fake_and_validated_narrative_becomes_public_ready(self):
        import json
        import os
        import httpx
        from indicators.public_indicator_ai import INDICATOR_CONTEXTS, create_request, run_once, serialize_public
        from indicators.storage import save_raw
        output = {'summary':'Ringkasan singkat.', 'meaning':'Makna indikator sederhana.',
            'impact':'Perubahan dapat memengaruhi keputusan secara tidak langsung.',
            'limitations':'Ini bukan sebab yang terbukti.', 'factRefs':['facts.current']}
        calls = []
        def handler(request):
            calls.append(request)
            return httpx.Response(200,json={'model':'gemini-synthetic-test','choices':[{
                'finish_reason':'stop','message':{'role':'assistant','content':json.dumps(output)}}]})
        rows = []
        with patch.dict(os.environ,{'GEMINI_API_KEY':'synthetic-test-key'}), \
             override_settings(DEKSI_PUBLIC_ENGINE_AI_MODEL='gemini-synthetic-test',DEKSI_ENGINE_AI_DAILY_LIMIT=10):
            for code, context in INDICATOR_CONTEXTS.items():
                if code == 'pdb':
                    binding = self.binding
                else:
                    source, _ = Source.objects.get_or_create(source_id=context['sourceId'],defaults={
                        'source_name':context['sourceId'],'institution':context['sourceId'],
                        'primary_url':'https://example.test/','frequency':context['frequency']})
                    indicator, _ = Indicator.objects.get_or_create(code=code,defaults={
                        'name':code,'category':'test','unit':context['unit']})
                    raw, _ = save_raw(source,('provider-'+code).encode(),code+'.raw')
                    observation = Observation.objects.create(indicator=indicator,source=source,raw_file=raw,
                        observation_date='1900-09-30',period_label='synthetic period',frequency=context['frequency'],
                        data_type=context['dataType'],value='7',unit=context['unit'],publication_date='1900-10-15',
                        validation_status=Observation.Status.PUBLISHED,reviewed_by=self.reviewer,reviewed_at='1900-10-16T00:00:00Z')
                    binding = {'value':'7','unit':context['unit'],'period':observation.period_label,
                        'observationDate':'1900-09-30','frequency':context['frequency'],'dataType':context['dataType'],
                        'sourceId':context['sourceId'],'publicationDate':'1900-10-15','retrievedAt':raw.retrieved_at.isoformat()}
                row, created = create_request(str(uuid.uuid4()),code,binding)
                self.assertTrue(created)
                rows.append(row)
            results = [run_once(transport=httpx.MockTransport(handler)) for _ in rows]
        self.assertEqual([row.status for row in results],['ready']*6)
        self.assertEqual(serialize_public(results[0])['narrative'],output)
        self.assertEqual(len(calls),6)

    def test_output_validator_rejects_numeric_or_extra_narrative_content(self):
        from indicators.public_indicator_ai import validate_narrative
        from indicators.ai_narrative_policy import NarrativeError
        valid = {'summary':'Ringkasan.', 'meaning':'Arti pengukuran.', 'impact':'Dapat berdampak bila kondisi berubah.',
            'limitations':'Bukan diagnosis.', 'factRefs':['facts.current']}
        self.assertEqual(validate_narrative(valid,{}),valid)
        for invalid in ({**valid,'summary':'Nilai 5 persen.'}, {**valid,'extra':'dilarang'}):
            with self.subTest(invalid=invalid):
                with self.assertRaises(NarrativeError):
                    validate_narrative(invalid,{})

    def test_review_and_withdrawal_append_audit_without_rewriting_narrative(self):
        from django.contrib.auth import get_user_model
        from django.contrib.auth.models import Permission
        from indicators.public_indicator_ai import review_request, serialize_public, _content_digest
        from indicators.models import PublicIndicatorAIRequest, PublicIndicatorAIReview
        user = get_user_model().objects.create_user(username='synthetic-reviewer',is_staff=True)
        user.user_permissions.add(Permission.objects.get(codename='review_publicindicatorairequest'))
        row = PublicIndicatorAIRequest.objects.create(request_key=uuid.uuid4(),indicator_code='pdb',binding=self.binding,
            period=self.binding['period'],input_digest='b'*64,result_digest='c'*64,snapshot={'fixture':True},status='ready',
            narrative={'summary':'Sintetis.','meaning':'Makna.','impact':'Dapat berdampak.','limitations':'Bukan fakta sebab.',
                'factRefs':['facts.current']})
        row.content_digest = _content_digest(row)
        row.save(update_fields=('content_digest',))
        with patch('indicators.public_indicator_ai._is_current',return_value=True):
            review_request(user,row.pk,content_digest=row.content_digest,decision='approved',
                expert_review={'expertName':'Penelaah Sintetis','reviewedOn':'1900-07-16','confirmed':True})
            review_request(user,row.pk,content_digest=row.content_digest,decision='rejected',notes='withdrawal')
            row.refresh_from_db()
            self.assertEqual(serialize_public(row)['status'],'rejected')
            self.assertIsNone(serialize_public(row)['narrative'])
        self.assertEqual(PublicIndicatorAIReview.objects.filter(request=row).count(),2)

    def test_public_request_body_is_strict_and_anonymous_post_requires_csrf(self):
        import json
        from django.test import Client
        client = Client(enforce_csrf_checks=True)
        denied = client.post('/api/public-indicator-ai/requests/',json.dumps({'requestKey':str(uuid.uuid4()),
            'indicatorCode':'pdb','binding':self.binding}),content_type='application/json')
        self.assertEqual(denied.status_code,403)
        invalid = self.client.post('/api/public-indicator-ai/requests/',json.dumps({'requestKey':str(uuid.uuid4()),
            'indicatorCode':'pdb','binding':self.binding,'unexpected':True}),content_type='application/json')
        self.assertEqual(invalid.status_code,400)

    def test_exact_dashboard_binding_is_required_and_client_value_is_not_used(self):
        from indicators.public_indicator_ai import calculate_snapshot
        snapshot = calculate_snapshot('pdb', self.binding)
        self.assertEqual(snapshot['facts']['current']['value'], '5')
        tampered = {**self.binding, 'value':'999999.000000'}
        with self.assertRaises(Exception):
            calculate_snapshot('pdb', tampered)

    def test_request_reuse_does_not_reserve_shared_daily_quota_twice(self):
        from indicators.public_indicator_ai import create_request
        with patch('indicators.public_indicator_ai.verified_raw_bytes', return_value=b'raw'):
            key = str(uuid.uuid4())
            first, created = create_request(key, 'pdb', self.binding)
            second, created_again = create_request(key, 'pdb', self.binding)
        self.assertTrue(created)
        self.assertFalse(created_again)
        self.assertEqual(first.pk, second.pk)
        from indicators.models import PublicEngineAIDailyUsage
        self.assertEqual(PublicEngineAIDailyUsage.objects.get().count, 1)

    def ready_row(self):
        from indicators.public_indicator_ai import create_request, _content_digest
        row, _ = create_request(str(uuid.uuid4()), 'pdb', self.binding)
        row.status = 'ready'
        row.narrative = {'summary':'SYNTHETIC QA.', 'meaning':'Makna indikator.', 'impact':'Dapat berdampak secara berbeda.',
            'limitations':'Bukan bukti penyebab.', 'factRefs':['facts.current']}
        row.content_digest = _content_digest(row)
        row.save(update_fields=['status','narrative','content_digest'])
        return row

    def expert(self):
        from django.contrib.auth.models import Permission
        user = get_user_model().objects.create_user(username='expert-recorder-synthetic', is_staff=True)
        user.user_permissions.add(Permission.objects.get(codename='review_publicindicatorairequest'))
        return user

    def test_missing_reviewer_is_not_published_data_for_ai(self):
        from indicators.public_indicator_ai import calculate_snapshot, PublicIndicatorAIError
        self.current.reviewed_by = None
        self.current.save(update_fields=['reviewed_by'])
        with self.assertRaises(PublicIndicatorAIError):
            calculate_snapshot('pdb', self.binding)

    def test_qualified_comparison_and_backend_delta_are_included_without_ai_arithmetic(self):
        from indicators.storage import save_raw
        from indicators.public_indicator_ai import calculate_snapshot
        raw, _ = save_raw(self.source, b'SYNTHETIC comparison value four', 'comparison.raw')
        previous = Observation.objects.create(indicator=self.indicator, source=self.source, raw_file=raw,
            observation_date='1899-12-31', period_label='Q4 1899', frequency='quarterly', data_type='yoy', value='4',
            unit='%', validation_status='published', reviewed_by=self.reviewer, reviewed_at='1900-01-16T00:00:00Z')
        snapshot = calculate_snapshot('pdb', self.binding)
        self.assertEqual(snapshot['facts']['comparison']['observationId'], previous.pk)
        self.assertEqual(snapshot['comparison']['changeValue'], '1')
        self.assertEqual(snapshot['comparison']['changeUnit'], 'percentage_point')

    def test_snapshot_or_text_tampering_never_inherits_public_expert_badge(self):
        from indicators.public_indicator_ai import review_request, serialize_public
        row = self.ready_row()
        review_request(self.expert(), row.pk, content_digest=row.content_digest, decision='approved',
            expert_review={'expertName':'Ahli Sintetis','reviewedOn':'1900-07-16','confirmed':True})
        row.refresh_from_db()
        row.narrative = {**row.narrative, 'meaning':'Teks berbeda tanpa tinjauan.'}
        row.save(update_fields=['narrative'])
        response = serialize_public(row)
        self.assertEqual(response['status'], 'stale')
        self.assertIsNone(response['narrative'])
        self.assertIsNone(response['expertReview'])

    def test_snapshot_tampering_before_dispatch_is_rejected_without_provider(self):
        from indicators.public_indicator_ai import create_request, run_once
        row, _ = create_request(str(uuid.uuid4()), 'pdb', self.binding)
        row.snapshot['facts']['current']['value'] = '999'
        row.save(update_fields=['snapshot'])
        with patch('indicators.public_indicator_ai._provider', side_effect=AssertionError('Must not call provider')) as provider:
            result = run_once()
        provider.assert_not_called()
        self.assertEqual(result.error_code, 'stale_input')

    def test_admin_detail_has_exact_readback_contract_and_full_bound_expert_metadata(self):
        from indicators.public_indicator_ai import review_request
        row = self.ready_row()
        user = self.expert()
        review_request(user, row.pk, content_digest=row.content_digest, decision='approved',
            expert_review={'expertName':'Ahli Sintetis','reviewedOn':'1900-07-16','confirmed':True})
        self.client.force_login(user)
        response = self.client.get(f'/api/admin/indicator-ai/{row.pk}/').json()
        self.assertEqual(response['requestKey'], str(row.request_key))
        self.assertEqual(response['review']['expertReview']['contentDigest'], row.content_digest)
        self.assertEqual(response['review']['expertReview']['recordedAt'], response['review']['reviewedAt'])

    def test_admin_queue_does_not_offer_queued_failed_or_stale_text_as_reviewable(self):
        from indicators.public_indicator_ai import create_request
        create_request(str(uuid.uuid4()), 'pdb', self.binding)
        self.client.force_login(self.expert())
        self.assertEqual(self.client.get('/api/admin/indicator-ai/').json()['items'], [])
