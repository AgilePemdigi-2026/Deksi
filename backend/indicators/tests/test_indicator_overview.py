"""Offline tests for the combined overview snapshot and shared AI lifecycle."""
import json
import os
import uuid
from datetime import date
from unittest.mock import patch

import httpx
from django.contrib.auth import get_user_model
from django.test import TransactionTestCase, override_settings
from django.utils import timezone

from indicators.models import Indicator, Observation, PublicEngineAIDailyUsage, Source
from indicators.storage import save_raw


@override_settings(DEKSI_PUBLIC_ENGINE_AI_ENABLED=True, DEKSI_ENGINE_AI_DAILY_LIMIT=10)
class IndicatorOverviewTests(TransactionTestCase):
    def setUp(self):
        self.reviewer = get_user_model().objects.create_user(username="overview-source-reviewer")
        self.sources = {}
        self.indicators = {}

    def source(self, code):
        if code not in self.sources:
            self.sources[code] = Source.objects.create(source_id=code, source_name=f"{code} Source",
                institution=code, primary_url="https://example.test/", frequency="varied")
        return self.sources[code]

    def row(self, code, value, *, source_id, period, day, frequency, data_type, unit,
            reviewed=True, raw=True, name=None):
        source = self.source(source_id)
        indicator, _ = Indicator.objects.get_or_create(code=code, defaults={
            "name": name or code.upper(), "category": "test", "unit": unit})
        raw_file = None
        if raw:
            if code in {"pdb_nominal", "pmtb_nominal", "konsumsi_rumah_tangga"}:
                component = {"pdb_nominal": 800, "pmtb_nominal": 400,
                             "konsumsi_rumah_tangga": 100}[code]
                subperiod = {3: 31, 6: 32, 9: 33, 12: 34}[day.month]
                key = f"{component}195507{subperiod}"
                payload = {"kind": "bps_selected_datacontent_excerpt", "var_id": 1955,
                    "vervar": component, "turvar": 0, "th_id": 7, "year": day.year,
                    "turth_id": subperiod, "datacontent": {key: str(value)}}
                content = json.dumps(payload).encode()
            else:
                content = f"synthetic raw {code} {value} {period}".encode()
            raw_file, _ = save_raw(source, content, f"{code}.json")
        return Observation.objects.create(indicator=indicator, source=source, raw_file=raw_file,
            observation_date=day, period_label=period, frequency=frequency, data_type=data_type,
            value=value, unit=unit, publication_date=day, validation_status=Observation.Status.PUBLISHED,
            reviewed_by=self.reviewer if reviewed else None,
            reviewed_at=timezone.now() if reviewed else None)

    def populate(self):
        specs = [
            ("pdb", "5", "BPS", "Q4 2025", date(2025, 12, 31), "quarterly", "yoy", "%"),
            ("inflasi", "2.1", "BPS", "Januari 2026", date(2026, 1, 31), "monthly", "yoy", "%"),
            ("fiskal", "-2.3", "KEMENKEU", "Januari 2026", date(2026, 1, 31), "monthly", "cumulative_ytd", "% PDB"),
            ("investasi", "150", "BKPM", "Q4 2025", date(2025, 12, 31), "quarterly", "derived_sum", "Rp Triliun"),
            ("birate", "5.75", "BI", "Februari 2026", date(2026, 2, 19), "adhoc", "event", "%"),
            ("tpt", "4.8", "BPS", "Agustus 2025", date(2025, 8, 31), "semiannual", "level", "%"),
        ]
        for code, value, source, period, day, frequency, data_type, unit in specs:
            self.row(code, value, source_id=source, period=period, day=day, frequency=frequency,
                     data_type=data_type, unit=unit)
        self.row("pdb_nominal", "1000", source_id="BPS", period="Q1 2025", day=date(2025, 3, 31),
                 frequency="quarterly", data_type="level", unit="Rp miliar")
        self.row("pmtb_nominal", "300", source_id="BPS", period="Q1 2025", day=date(2025, 3, 31),
                 frequency="quarterly", data_type="level", unit="Rp miliar")
        self.row("konsumsi_rumah_tangga", "500", source_id="BPS", period="Q1 2025", day=date(2025, 3, 31),
                 frequency="quarterly", data_type="level", unit="Rp miliar")
        self.row("ekspor_barang", "120", source_id="BPS", period="Januari 2026", day=date(2026, 1, 31),
                 frequency="monthly", data_type="level", unit="US$ juta")
        self.row("impor_barang", "100", source_id="BPS", period="Januari 2026", day=date(2026, 1, 31),
                 frequency="monthly", data_type="level", unit="US$ juta")

    def test_context_has_six_cards_four_metrics_qualified_shares_and_no_trade_numbers(self):
        self.populate()
        from indicators.indicator_overview import overview_context
        context = overview_context()
        self.assertEqual(set(context), {"available", "binding", "entries", "metrics"})
        self.assertTrue(context["available"])
        self.assertEqual([entry["code"] for entry in context["entries"]],
                         ["pdb", "inflasi", "fiskal", "investasi", "birate", "tpt"])
        self.assertEqual([metric["id"] for metric in context["metrics"]],
                         ["pmtb_share", "household_consumption_share", "goods_trade_balance",
                          "goods_export_import_ratio"])
        self.assertEqual(context["metrics"][0]["value"], "30.00")
        self.assertEqual(context["metrics"][1]["value"], "50.00")
        for metric in context["metrics"][2:]:
            self.assertFalse(metric["available"])
            self.assertIsNone(metric["value"])
            self.assertIn("provisional", metric["reason"])
        previous_digest = context["binding"]["selectionDigest"]
        trade = Observation.objects.get(indicator__code="ekspor_barang")
        trade.value = "121"
        trade.save(update_fields=["value"])
        updated = overview_context()
        self.assertNotEqual(previous_digest, updated["binding"]["selectionDigest"])
        self.assertEqual(updated["metrics"][2], context["metrics"][2])
        self.assertEqual(context["binding"]["period"], "Data publik terbaru (periode beragam)")
        self.assertRegex(context["binding"]["selectionDigest"], r"^[0-9a-f]{64}$")

    def test_unsupported_measurement_does_not_become_a_fact_merely_because_raw_is_intact(self):
        self.row('pdb','999',source_id='BPS',period='Januari 2026',day=date(2026,1,31),
            frequency='monthly',data_type='level',unit='%')
        from indicators.indicator_overview import overview_context
        context = overview_context()
        self.assertFalse(context['entries'][0]['available'])
        self.assertIsNone(context['entries'][0]['value'])

    def test_invalid_quarter_candidate_does_not_break_qualified_context(self):
        self.populate()
        self.row('pdb_nominal','2000',source_id='BPS',period='Q2 2025',day=date(2025,6,15),
            frequency='quarterly',data_type='level',unit='Rp miliar')
        from indicators.indicator_overview import overview_context
        context = overview_context()
        self.assertTrue(context['available'])
        self.assertEqual(context['metrics'][0]['period'], 'Q1 2025')
        self.assertEqual(context['metrics'][0]['value'], '30.00')

    def test_provider_facts_minimize_engine_input_metadata_and_do_not_include_trace_urls(self):
        self.populate()
        self.sources['BPS'].primary_url = 'https://example.test/?credential=SYNTHETIC-PRIVATE-SOURCE-MARKER'
        self.sources['BPS'].save(update_fields=['primary_url'])
        from indicators.indicator_overview import overview_context, calculate_overview_snapshot
        snapshot = calculate_overview_snapshot(overview_context()['binding'])
        encoded = json.dumps(snapshot['facts'])
        self.assertNotIn('SYNTHETIC-PRIVATE-SOURCE-MARKER', encoded)
        metrics = [entry['metric'] for entry in snapshot['facts']['current']['entries'] if 'metric' in entry]
        self.assertEqual(len(metrics), 2)
        for metric in metrics:
            for value in metric['inputs'].values():
                self.assertNotIn('trace', value)
                self.assertIn('value', value)
                self.assertIn('evidenceChecksumSha256', value)

    def test_empty_partial_zero_and_mixed_periods_remain_honest_and_deterministic(self):
        from indicators.indicator_overview import overview_context
        empty = overview_context()
        self.assertFalse(empty["available"])
        self.assertEqual(len(empty["entries"]), 6)
        self.assertTrue(all(entry["value"] is None for entry in empty["entries"]))
        self.assertEqual(empty["binding"], overview_context()["binding"])
        self.row("pdb", "0", source_id="BPS", period="Q1 2025", day=date(2025, 3, 31),
                 frequency="quarterly", data_type="yoy", unit="%")
        partial = overview_context()
        self.assertTrue(partial["available"])
        self.assertEqual(partial["entries"][0]["value"], "0")
        self.assertIsNone(partial["entries"][1]["value"])
        self.row("inflasi", "2", source_id="BPS", period="Januari 2026", day=date(2026, 1, 31),
                 frequency="monthly", data_type="yoy", unit="%", raw=False)
        unavailable = overview_context()
        self.assertFalse(unavailable["entries"][1]["available"])
        self.assertIsNone(unavailable["entries"][1]["value"])
        self.assertNotEqual(partial["binding"]["selectionDigest"], unavailable["binding"]["selectionDigest"])

    def test_context_and_snapshot_digest_change_with_source_metadata_or_raw_binding(self):
        self.populate()
        from indicators.indicator_overview import overview_context
        from indicators.public_indicator_ai import calculate_snapshot, PublicIndicatorAIError
        context = overview_context()
        snapshot = calculate_snapshot("overview", context["binding"])
        self.assertEqual(snapshot["overviewContext"], context)
        self.assertIsNone(snapshot["facts"]["comparison"])
        self.assertEqual(snapshot["comparison"], None)
        self.assertEqual(snapshot["facts"]["current"]["entries"][0]["current"]["period"], "Q4 2025")
        old_digest = snapshot["inputDigest"]
        self.sources["BPS"].source_name = "BPS revised metadata"
        self.sources["BPS"].save(update_fields=["source_name"])
        newer = overview_context()
        self.assertNotEqual(context["binding"]["selectionDigest"], newer["binding"]["selectionDigest"])
        with self.assertRaises(PublicIndicatorAIError):
            calculate_snapshot("overview", context["binding"])
        self.assertNotEqual(old_digest, calculate_snapshot("overview", newer["binding"])["inputDigest"])

    def test_raw_integrity_and_review_state_are_bound_and_unqualified_values_are_hidden(self):
        self.populate()
        from indicators.indicator_overview import overview_context
        from indicators.models import RawFile
        row = Observation.objects.get(indicator__code="pdb")
        first = overview_context()
        replacement, _ = save_raw(row.source, b"changed but still synthetic raw", "replacement.raw")
        row.raw_file = replacement
        row.save(update_fields=["raw_file"])
        raw_changed = overview_context()
        self.assertNotEqual(first["binding"]["selectionDigest"], raw_changed["binding"]["selectionDigest"])
        replacement.checksum_sha256 = "0" * 64
        replacement.save(update_fields=["checksum_sha256"])
        raw_invalid = overview_context()
        self.assertFalse(raw_invalid["entries"][0]["available"])
        self.assertIsNone(raw_invalid["entries"][0]["value"])
        self.assertNotEqual(raw_changed["binding"]["selectionDigest"], raw_invalid["binding"]["selectionDigest"])
        replacement.refresh_from_db()
        replacement.checksum_sha256 = "f" * 64
        replacement.save(update_fields=["checksum_sha256"])
        row.reviewed_by = None
        row.save(update_fields=["reviewed_by"])
        unreviewed = overview_context()
        self.assertFalse(unreviewed["entries"][0]["available"])
        self.assertIsNone(unreviewed["entries"][0]["value"])
        self.assertNotEqual(raw_invalid["binding"]["selectionDigest"], unreviewed["binding"]["selectionDigest"])
        self.assertIsNotNone(RawFile.objects.get(pk=replacement.pk))

    def test_empty_overview_is_refused_by_backend_before_any_quota_or_request(self):
        from indicators.indicator_overview import overview_context
        from indicators.models import PublicIndicatorAIRequest
        context = overview_context()
        self.assertFalse(context['available'])
        response = self.client.post('/api/public-indicator-ai/requests/', json.dumps({
            'requestKey':str(uuid.uuid4()),'indicatorCode':'overview','binding':context['binding']}),
            content_type='application/json')
        self.assertEqual(response.status_code,409)
        self.assertEqual(PublicEngineAIDailyUsage.objects.count(),0)
        self.assertEqual(PublicIndicatorAIRequest.objects.count(),0)

    def test_get_is_read_only_and_post_uses_shared_quota_and_rejects_stale_context(self):
        self.populate()
        from indicators.indicator_overview import overview_context
        context = overview_context()
        before = PublicEngineAIDailyUsage.objects.count()
        response = self.client.get("/api/public-indicator-ai/overview/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), context)
        self.assertEqual(PublicEngineAIDailyUsage.objects.count(), before)
        changed_row = Observation.objects.get(indicator__code="pdb", period_label="Q4 2025")
        changed_row.value = "6"
        changed_row.save(update_fields=["value"])
        rejected = self.client.post("/api/public-indicator-ai/requests/", json.dumps({
            "requestKey": str(uuid.uuid4()), "indicatorCode": "overview", "binding": context["binding"]}),
            content_type="application/json")
        self.assertEqual(rejected.status_code, 409)
        self.assertEqual(PublicEngineAIDailyUsage.objects.count(), before)
        fresh = overview_context()
        accepted = self.client.post("/api/public-indicator-ai/requests/", json.dumps({
            "requestKey": str(uuid.uuid4()), "indicatorCode": "overview", "binding": fresh["binding"]}),
            content_type="application/json")
        self.assertEqual(accepted.status_code, 202)
        self.assertEqual(accepted.json()["request"]["binding"], fresh["binding"])
        self.assertEqual(PublicEngineAIDailyUsage.objects.get().count, 1)

    def test_fake_provider_runs_once_and_admin_readback_keeps_historical_context(self):
        self.populate()
        from indicators.indicator_overview import overview_context
        from indicators.public_indicator_ai import create_request, run_once
        context = overview_context()
        row, created = create_request(str(uuid.uuid4()), "overview", context["binding"])
        self.assertTrue(created)
        self.assertEqual(row.snapshot["overviewContext"], context)
        output = {"summary": "Data menunjukkan beberapa sisi ekonomi.",
            "meaning": "Setiap ukuran memakai arti dan waktu pengamatan yang berbeda.",
            "impact": "Perubahan dapat berkaitan bila kondisi lain mendukung.",
            "limitations": "Data terbatas dan tidak membuktikan penyebab.", "factRefs": ["facts.current"]}
        calls = []
        def handler(request):
            calls.append(request)
            return httpx.Response(200, json={"model": "gemini-synthetic-test", "choices": [{
                "finish_reason": "stop", "message": {"role": "assistant", "content": json.dumps(output)}}]})
        with patch.dict(os.environ, {"GEMINI_API_KEY": "synthetic-only"}), \
             override_settings(DEKSI_PUBLIC_ENGINE_AI_MODEL="gemini-synthetic-test"):
            result = run_once(transport=httpx.MockTransport(handler))
        self.assertEqual(result.status, "ready")
        self.assertEqual(len(calls), 1)
        self.assertEqual(result.indicator_code, "overview")
        self.assertEqual(result.snapshot["overviewContext"], context)
        changed_row = Observation.objects.get(indicator__code="pdb", period_label="Q4 2025")
        changed_row.value = "6"
        changed_row.save(update_fields=["value"])
        admin = get_user_model().objects.create_user(username="overview-admin", is_staff=True)
        from django.contrib.auth.models import Permission
        admin.user_permissions.add(Permission.objects.get(codename="review_publicindicatorairequest"))
        self.client.force_login(admin)
        response = self.client.get(f"/api/admin/indicator-ai/{row.pk}/")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["current"])
        self.assertEqual(response.json()["snapshot"]["overviewContext"], context)
