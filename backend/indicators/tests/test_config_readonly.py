"""Endpoint read-only guardrail AI, formula Economic Engine, dan akun admin."""
import json

from django.contrib.auth import get_user_model
from django.test import Client, TestCase

from indicators import ai_narrative_policy, economic_engine


class ConfigReadonlyTests(TestCase):
    def setUp(self):
        um = get_user_model()
        self.admin = um.objects.create_user(
            username="config-admin", email="admin@example.test", password="secret-x", is_staff=True)
        self.non_staff = um.objects.create_user(
            username="plain-user", email="plain@example.test", password="secret-y", is_staff=False)
        self.client = Client()
        self.client.force_login(self.admin)

    def test_guardrails_require_auth_and_staff(self):
        self.assertEqual(Client().get("/api/admin/config/guardrails/").status_code, 401)
        other = Client()
        other.force_login(self.non_staff)
        self.assertEqual(other.get("/api/admin/config/guardrails/").status_code, 403)
        self.assertEqual(other.get("/api/admin/config/economic-engine/").status_code, 403)

    def test_guardrails_lists_five_enforced_rules(self):
        r = self.client.get("/api/admin/config/guardrails/")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        keys = [g["key"] for g in body["guardrails"]]
        self.assertEqual(keys, [
            "structured_facts", "official_engine_reference", "indicator_integrity",
            "source_corpus_boundary", "source_trace",
        ])
        self.assertTrue(all(g["enforced"] is True for g in body["guardrails"]))
        self.assertEqual(body["promptVersion"], ai_narrative_policy.PROMPT_VERSION)
        self.assertEqual(body["validatorVersion"], ai_narrative_policy.VALIDATOR_VERSION)
        self.assertIsInstance(body["aiEnabled"], bool)

    def test_economic_engine_formula_is_readonly(self):
        r = self.client.get("/api/admin/config/economic-engine/")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertTrue(body["locked"])
        self.assertEqual(body["schemaVersion"], economic_engine.SCHEMA_VERSION)
        self.assertEqual(body["methodVersion"], economic_engine.METHOD_VERSION)
        self.assertEqual(len(body["metrics"]), len(economic_engine.METRICS))
        for metric in body["metrics"]:
            self.assertIn("id", metric)
            self.assertIn("formula", metric)
        self.assertNotIn("editable", body)
        self.assertNotIn("update", json.dumps(body).lower())

    def test_admin_session_exposes_safe_account_fields(self):
        r = self.client.get("/api/admin/session/")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertTrue(body["authenticated"])
        self.assertEqual(body["username"], "config-admin")
        self.assertEqual(body["email"], "admin@example.test")
        self.assertTrue(body["isActive"])
        self.assertEqual(body["role"], "staff")
        self.assertIn("lastLogin", body)
        lowered = json.dumps(body).lower()
        for forbidden in ("password", "token", "hash"):
            self.assertNotIn(forbidden, lowered)

    def test_admin_session_superuser_role(self):
        root = get_user_model().objects.create_superuser(
            username="root-admin", email="root@example.test", password="secret-z")
        client = Client()
        client.force_login(root)
        body = client.get("/api/admin/session/").json()
        self.assertEqual(body["role"], "superuser")

    def test_admin_session_non_staff_does_not_leak(self):
        client = Client()
        client.force_login(self.non_staff)
        body = client.get("/api/admin/session/").json()
        self.assertFalse(body["authenticated"])
        self.assertIsNone(body["username"])
        self.assertIsNone(body["email"])
        self.assertFalse(body["isActive"])
        self.assertIsNone(body["role"])

    def test_auth_session_exposes_safe_account_fields(self):
        r = self.client.get("/api/auth/session/")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertTrue(body["authenticated"])
        user = body["user"]
        self.assertEqual(user["email"], "admin@example.test")
        self.assertTrue(user["isActive"])
        self.assertEqual(user["role"], "staff")
        self.assertIn("lastLogin", user)
        lowered = json.dumps(body).lower()
        for forbidden in ("password", "token", "hash"):
            self.assertNotIn(forbidden, lowered)
