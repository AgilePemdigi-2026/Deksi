"""Batch validate/commit threshold: validasi, versi, atomik, audit."""
import json
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import Client

from indicators.models import Indicator
from indicators.tests.support import IndicatorCase
from indicators.threshold_model import DiagnosticThreshold, DiagnosticThresholdAudit


class ThresholdBatchTests(IndicatorCase):
    def setUp(self):
        super().setUp()
        self.admin = get_user_model().objects.create_user(
            username="batch-admin", password="x", is_staff=True)
        self.client = Client()
        self.client.force_login(self.admin)
        Indicator.objects.get_or_create(
            code="pdb", defaults={"name": "PDB", "category": "PDB", "unit": "%"})

    def items(self):
        return [
            {"indicatorCode": "inflasi", "paramKey": "batas_inflasi_yoy", "value": "6",
             "unit": "%", "status": "active", "expectedVersion": 0},
            {"indicatorCode": "inflasi", "paramKey": "batas_inflasi_bawah", "value": "1",
             "unit": "%", "status": "active", "expectedVersion": 0},
        ]

    def post(self, path, items):
        return self.client.post(
            f"/api/admin/thresholds/batch/{path}/",
            data=json.dumps({"items": items}), content_type="application/json")

    def test_requires_auth(self):
        r = Client().post("/api/admin/thresholds/batch/validate/",
                          data="{}", content_type="application/json")
        self.assertEqual(r.status_code, 401)

    def test_validate_reports_invalid_without_writing(self):
        items = [
            {"indicatorCode": "inflasi", "paramKey": "batas_inflasi_yoy", "value": "-10",
             "unit": "%", "status": "active", "expectedVersion": 0},
        ]
        r = self.post("validate", items)
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertFalse(body["valid"])
        self.assertFalse(body["items"][0]["ok"])
        self.assertEqual(body["summary"]["invalidCount"], 1)
        self.assertEqual(DiagnosticThreshold.objects.count(), 0)

    def test_validate_valid_does_not_write(self):
        r = self.post("validate", self.items())
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["valid"])
        self.assertEqual(DiagnosticThreshold.objects.count(), 0)

    def test_commit_valid_persists_versions_and_audits(self):
        r = self.post("commit", self.items())
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertTrue(body["valid"])
        self.assertEqual(body["message"], "Konfigurasi tersimpan")
        self.assertEqual(DiagnosticThreshold.objects.count(), 2)
        self.assertEqual(DiagnosticThresholdAudit.objects.count(), 2)
        self.assertEqual(len(body["updated"]), 2)
        self.assertEqual(len(body["evaluations"]), 2)

    def test_commit_invalid_item_is_atomic(self):
        items = self.items()
        items[1]["value"] = "-999"
        r = self.post("commit", items)
        self.assertEqual(r.status_code, 400)
        self.assertFalse(r.json()["valid"])
        self.assertEqual(DiagnosticThreshold.objects.count(), 0)
        self.assertEqual(DiagnosticThresholdAudit.objects.count(), 0)

    def test_commit_version_conflict_rejected(self):
        self.assertEqual(self.post("commit", self.items()).status_code, 200)
        stale = [
            {"indicatorCode": "inflasi", "paramKey": "batas_inflasi_yoy", "value": "7",
             "unit": "%", "status": "active", "expectedVersion": 0},
        ]
        r = self.post("commit", stale)
        self.assertEqual(r.status_code, 409)
        row = DiagnosticThreshold.objects.get(
            indicator_code="inflasi", param_key="batas_inflasi_yoy")
        self.assertEqual(row.value, Decimal("6"))
        self.assertEqual(row.version, 1)
        self.assertEqual(DiagnosticThresholdAudit.objects.count(), 2)

    def test_commit_version_match_increments(self):
        self.assertEqual(self.post("commit", self.items()).status_code, 200)
        fresh = [
            {"indicatorCode": "inflasi", "paramKey": "batas_inflasi_yoy", "value": "7",
             "unit": "%", "status": "active", "expectedVersion": 1},
        ]
        r = self.post("commit", fresh)
        self.assertEqual(r.status_code, 200)
        row = DiagnosticThreshold.objects.get(
            indicator_code="inflasi", param_key="batas_inflasi_yoy")
        self.assertEqual(row.value, Decimal("7"))
        self.assertEqual(row.version, 2)

    def test_invalid_status_rejected(self):
        items = self.items()
        items[0]["status"] = "unknown"
        r = self.post("validate", items)
        self.assertFalse(r.json()["valid"])
        self.assertIn("status", r.json()["items"][0]["error"])

    def test_list_exposes_direction_and_evaluation(self):
        r = self.client.get("/api/admin/thresholds/")
        self.assertEqual(r.status_code, 200)
        items = {(t["indicatorCode"], t["paramKey"]): t for t in r.json()["thresholds"]}
        lower = items[("inflasi", "batas_inflasi_bawah")]
        self.assertEqual(lower["direction"], "lower")
        self.assertEqual(lower["pairedKey"], "batas_inflasi_yoy")
        self.assertEqual(lower["evaluator"], "level")
        self.assertIn("evaluation", lower)
        self.assertIn(("jisdor", "batas_volatilitas_harian"), items)
        self.assertIn(("inflasi", "batas_deviasi_30d"), items)
