from django.core.management.base import BaseCommand, CommandError

from indicators.public_engine_ai import run_once as run_legacy_once
from indicators.public_indicator_ai import run_once as run_indicator_once

run_once = run_legacy_once


class Command(BaseCommand):
    help = 'Process one queued request, preserving the legacy engine queue priority.'

    def add_arguments(self, parser):
        parser.add_argument('--once', action='store_true', required=True)

    def handle(self, *args, **options):
        if not options['once']:
            raise CommandError('Only one-shot processing is supported; do not automatically retry unknown outcomes.')
        row = run_once()
        if row is None:
            row = run_indicator_once()
        if row is None:
            self.stdout.write('No request claimed (worker may be disabled or queue empty).')
        else:
            self.stdout.write(f'Request {row.pk}: {row.status}; result digest {row.result_digest}; '
                              f'error code {row.error_code or "none"}.')
