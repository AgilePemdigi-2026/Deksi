"""Cross-feature checks on disposable storage, never production configuration."""
from django.db.migrations.loader import MigrationLoader
from django.conf import settings
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase


class EngineAIIntegrationTests(TransactionTestCase):
    def test_model_state_matches_the_migration_graph(self):
        from django.apps import apps
        from django.db.migrations.autodetector import MigrationAutodetector
        from django.db.migrations.state import ProjectState
        loader = MigrationLoader(connection)
        changes = MigrationAutodetector(loader.project_state(), ProjectState.from_apps(apps)).changes(graph=loader.graph)
        self.assertEqual(changes, {})

    def test_main_and_ai_schema_have_one_shared_leaf(self):
        loader = MigrationLoader(None)
        self.assertEqual(loader.detect_conflicts(), {})
        self.assertEqual(loader.graph.leaf_nodes('indicators'), [('indicators', '0029_publicindicatorairequest_publicindicatoraireview')])
        migration = loader.disk_migrations[('indicators', '0027_public_engine_ai')]
        self.assertIn(('indicators', '0026_merge_ai_narrative_main'), migration.dependencies)
        self.assertIn(('auth', '__first__'), migration.dependencies)
        self.assertTrue(migration.operations)
        upgrade = loader.disk_migrations[('indicators', '0028_public_engine_ai_expert_review')]
        self.assertIn(('indicators', '0027_public_engine_ai'), upgrade.dependencies)
        self.assertTrue(upgrade.operations)

    def test_public_calculations_do_not_enable_admin_generation_or_draft_preview(self):
        public = self.client.get('/api/economic-engine/gdp/')
        self.assertEqual(public.status_code, 200)
        self.assertEqual(public.json()['methodVersion'], 'bps-gdp-shares.v3')
        self.assertIn(self.client.get('/api/admin/ai-narratives/capabilities/').status_code, (401, 403))
        self.assertEqual(self.client.get('/api/preview-engine-narrative/').status_code, 404)

    def test_indicator_ai_migration_is_additive_to_existing_engine_history(self):
        predecessor = ('indicators', '0028_public_engine_ai_expert_review')
        target = ('indicators', '0029_publicindicatorairequest_publicindicatoraireview')
        executor = MigrationExecutor(connection)
        try:
            executor.migrate([predecessor])
            old_apps = MigrationExecutor(connection).loader.project_state([predecessor]).apps
            Legacy = old_apps.get_model('indicators','PublicEngineAIRequest')
            legacy = Legacy.objects.create(period_end='2025-06-30',input_digest='d'*64,result_digest='e'*64,
                snapshot={'period':'Q2 2025','identity':'legacy-fixture'},status='ready',narrative={'summary':'existing'})
            MigrationExecutor(connection).migrate([target])
            new_apps = MigrationExecutor(connection).loader.project_state([target]).apps
            preserved = new_apps.get_model('indicators','PublicEngineAIRequest').objects.get(pk=legacy.pk)
            self.assertEqual(preserved.input_digest,'d'*64)
            self.assertEqual(preserved.snapshot,{'period':'Q2 2025','identity':'legacy-fixture'})
            self.assertEqual(preserved.narrative,{'summary':'existing'})
            self.assertEqual(new_apps.get_model('indicators','PublicIndicatorAIRequest').objects.count(),0)
        finally:
            MigrationExecutor(connection).migrate(MigrationExecutor(connection).loader.graph.leaf_nodes())

    def test_review_migration_preserves_legacy_audit_and_allows_append(self):
        predecessor = ('indicators', '0027_public_engine_ai')
        target = ('indicators', '0028_public_engine_ai_expert_review')
        executor = MigrationExecutor(connection)
        try:
            executor.migrate([predecessor])
            old_apps = executor.loader.project_state([predecessor]).apps
            Request = old_apps.get_model('indicators', 'PublicEngineAIRequest')
            Review = old_apps.get_model('indicators', 'PublicEngineAIReview')
            User = old_apps.get_model(*settings.AUTH_USER_MODEL.split('.'))
            user = User.objects.create(username='legacy-engine-reviewer')
            row = Request.objects.create(period_end='2025-03-31', input_digest='b' * 64,
                result_digest='a' * 64, status='approved', snapshot={'period': 'Q1 2025'},
                narrative={'summary': 'legacy'}, approved_result_digest='a' * 64,
                approved_content_digest='c' * 64)
            audit = Review.objects.create(request=row, result_digest='a' * 64,
                content_digest='c' * 64, decision='approved', notes='legacy audit', reviewed_by=user)
            MigrationExecutor(connection).migrate([target])
            new_apps = MigrationExecutor(connection).loader.project_state([target]).apps
            NewRequest = new_apps.get_model('indicators', 'PublicEngineAIRequest')
            NewReview = new_apps.get_model('indicators', 'PublicEngineAIReview')
            preserved = NewReview.objects.get(pk=audit.pk)
            self.assertEqual(NewRequest.objects.get(pk=row.pk).attempt, 1)
            self.assertEqual(preserved.request_id, row.pk)
            self.assertEqual(preserved.notes, 'legacy audit')
            self.assertEqual(preserved.expert_name, '')
            self.assertIsNone(preserved.expert_reviewed_on)
            second = NewReview.objects.create(request=NewRequest.objects.get(pk=row.pk),
                result_digest='a' * 64, content_digest='c' * 64, decision='rejected',
                notes='withdrawal', reviewed_by_id=user.pk)
            self.assertEqual(NewReview.objects.filter(request_id=row.pk).count(), 2)
            self.assertEqual(second.decision, 'rejected')
        finally:
            MigrationExecutor(connection).migrate(MigrationExecutor(connection).loader.graph.leaf_nodes())
