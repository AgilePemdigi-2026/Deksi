"""Preview or explicitly reserve a new attempt; never replays the old request."""
import json

from django.core.management.base import BaseCommand, CommandError

from indicators.public_engine_ai import PublicEngineAIError, retry_request


class Command(BaseCommand):
    help = 'Preview retry eligibility; --confirm reserves a NEW request that the active worker may process.'

    def add_arguments(self, parser):
        parser.allow_abbrev = False
        parser.add_argument('--request-id', type=int, required=True)
        parser.add_argument('--confirm', action='store_true', help='Authorize a new quota reservation and queued attempt')

    def handle(self, *args, **options):
        try:
            row, created = retry_request(options['request_id'], confirm=options['confirm'])
            row.refresh_from_db()
        except PublicEngineAIError as error:
            raise CommandError(f'Permintaan baru tidak dibuat: {error.code}') from None
        self.stdout.write(json.dumps({'requestId': row.pk, 'requestKey': str(row.request_key),
            'attempt': row.attempt, 'status': row.status, 'created': created,
            'providerCalledByCommand': False, 'previousRequestPreserved': True}))
