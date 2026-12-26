"""Disposable six-indicator HTTP integration; loopback and fake model ONLY."""
import argparse
import hashlib
import importlib
import json
import os
import sys
import tempfile
from datetime import date
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from wsgiref.simple_server import WSGIRequestHandler, WSGIServer, make_server


class QuietHandler(WSGIRequestHandler):
    def log_message(self, format, *args):
        pass


class FixtureServer(WSGIServer):
    request_queue_size = 64


CASES = (
    ('pdb', 'Pertumbuhan PDB', 'quarterly', 'yoy', '%', 'BPS', '2025-03-31', 'Q1 2025', '5.00'),
    ('inflasi', 'Inflasi IHK', 'monthly', 'yoy', '%', 'BPS', '2025-03-31', 'Maret 2025', '2.00'),
    ('fiskal', 'Defisit APBN', 'monthly', 'cumulative_ytd', '% PDB', 'KEMENKEU', '2025-03-31', 'Kumulatif s.d. Maret 2025', '1.00'),
    ('investasi', 'Realisasi Investasi', 'quarterly', 'derived_sum', 'Rp Triliun', 'BKPM', '2025-03-31', 'Q1 2025', '100.00'),
    ('birate', 'BI-Rate', 'adhoc', 'event', '%', 'BI', '2025-03-19', '19 Maret 2025', '6.00'),
    ('tpt', 'Tingkat Pengangguran Terbuka', 'semiannual', 'level', '%', 'BPS', '2025-02-28', 'Februari 2025', '5.00'),
)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--scratch', required=True, type=Path)
    parser.add_argument('--state-dir', required=True, type=Path)
    parser.add_argument('--overview-test', action='store_true', help='Add qualified synthetic GDP components for overview tests only')
    args = parser.parse_args()
    scratch, state = args.scratch.resolve(), args.state_dir.resolve()
    if state == scratch or not state.is_relative_to(scratch):
        parser.error('State must be task-owned below the permitted scratch')
    state.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    os.chdir(Path(__file__).resolve().parents[2])
    previous_temp = tempfile.tempdir
    with tempfile.TemporaryDirectory(prefix='deksi-six-http-', dir=scratch) as directory:
        owned = Path(directory)
        try:
            for key in ('TMPDIR', 'TMP', 'TEMP', 'HERMES_TEST_SCRATCH'):
                os.environ[key] = directory
            tempfile.tempdir = directory
            os.environ.pop('DJANGO_SETTINGS_MODULE', None)
            os.environ['DEKSI_TEST_DATABASE'] = ':memory:'
            os.environ['DEKSI_TEST_RAW_ROOT'] = str(owned / 'raw')
            baseline = importlib.import_module('backend.test_settings_indicators')
            options = {key: getattr(baseline, key) for key in dir(baseline) if key.isupper()}
            options.update(INSTALLED_APPS=[*baseline.INSTALLED_APPS, 'admin_auth'], DEKSI_RAW_DIR=owned / 'raw',
                           DEKSI_SCRAPING_DIR=str(owned / 'scraping'), DEKSI_PUBLIC_ENGINE_AI_ENABLED=True,
                           DEKSI_ENGINE_AI_DAILY_LIMIT=12, DEKSI_PUBLIC_ENGINE_AI_MODEL='gemini-synthetic-test')
            from django.conf import settings
            settings.configure(**options)
            with patch('socket.socket.connect', side_effect=AssertionError('Outbound connection prohibited in synthetic fixture')):
                import django
                django.setup()
                import httpx
                from django.contrib.auth import get_user_model
                from django.contrib.auth.models import Permission
                from django.core.management import call_command
                from django.core.wsgi import get_wsgi_application
                from django.db import connections
                from django.utils import timezone
                from indicators.models import Indicator, Observation, Source, PublicIndicatorAIRequest, PublicIndicatorAIReview, PublicEngineAIDailyUsage
                from indicators.public_indicator_ai import run_once
                from indicators.storage import save_raw
                call_command('migrate', interactive=False, verbosity=0)
                os.environ['GEMINI_API_KEY'] = 'SYNTHETIC-NOT-A-REAL-KEY'
                user = get_user_model().objects.create_user(username='six-synthetic-reviewer', password=os.environ['DEKSI_INDICATOR_BROWSER_PASSWORD'], is_staff=True)
                user.user_permissions.add(Permission.objects.get(codename='review_publicindicatorairequest'))
                rows, originals = {}, {}
                for code, name, frequency, data_type, unit, source_id, when, period, value in CASES:
                    source, _ = Source.objects.get_or_create(source_id=source_id, defaults={'source_name': 'SYNTHETIC QA ONLY', 'institution': 'SYNTHETIC QA ONLY', 'primary_url': 'https://example.test'})
                    indicator, _ = Indicator.objects.get_or_create(code=code, defaults={'name': name, 'category': 'Synthetic QA', 'unit': unit})
                    for year in (2024, 2025):
                        selected_date = date.fromisoformat(when.replace('2025', str(year)))
                        selected_period = period.replace('2025', str(year))
                        payload = json.dumps({'synthetic': True, 'indicator': code, 'value': value, 'period': selected_period}).encode()
                        raw, _ = save_raw(source, payload, 'synthetic-six.json')
                        row = Observation.objects.create(indicator=indicator, source=source, observation_date=selected_date,
                            period_label=selected_period, frequency=frequency, data_type=data_type, unit=unit, value=Decimal(value),
                            validation_status='published', reviewed_by=user, reviewed_at=timezone.now(), raw_file=raw)
                        rows[(code, year)] = row
                        originals[row.pk] = (row.value, row.raw_file_id)
                def gdp_raw(source, code, value):
                    component = {'pdb_nominal':800, 'pmtb_nominal':400, 'konsumsi_rumah_tangga':100}[code]
                    body = {'kind':'bps_selected_datacontent_excerpt','var_id':1955,'vervar':component,'turvar':0,
                        'th_id':7,'year':2025,'turth_id':31,'datacontent':{f'{component}19550731':str(value)}}
                    return save_raw(source, json.dumps(body).encode(), 'synthetic-gdp-excerpt.json')[0]
                if args.overview_test:
                    source = Source.objects.get(source_id='BPS')
                    for code, value in (('pdb_nominal','1000'),('pmtb_nominal','300'),('konsumsi_rumah_tangga','500')):
                        indicator, _ = Indicator.objects.get_or_create(code=code, defaults={'name':code,'category':'Synthetic QA','unit':'Rp miliar'})
                        raw = gdp_raw(source, code, value)
                        row = Observation.objects.create(indicator=indicator, source=source, raw_file=raw, value=Decimal(value),
                            observation_date=date(2025,3,31), period_label='Q1 2025', frequency='quarterly', data_type='level',
                            unit='Rp miliar', validation_status='published', reviewed_by=user, reviewed_at=timezone.now())
                        rows[(code,2025)] = row
                        originals[row.pk] = (row.value, row.raw_file_id)
                def fingerprint():
                    return json.dumps(list(Observation.objects.order_by('pk').values('pk', 'value', 'source_id', 'raw_file_id', 'observation_date', 'frequency', 'data_type', 'unit', 'period_label', 'reviewed_by_id', 'reviewed_at', 'validation_status')), default=str, sort_keys=True)
                initial_fingerprint = fingerprint()
                raw_hashes = {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in (owned / 'raw').rglob('*') if p.is_file()}
                ai_calls = []
                application = get_wsgi_application()
                def reply(start_response, body, status='200 OK'):
                    payload = json.dumps(body).encode()
                    start_response(status, [('Content-Type', 'application/json'), ('Cache-Control', 'no-store'), ('Content-Length', str(len(payload)))])
                    return [payload]
                def app(environ, start_response):
                    route, method = environ.get('PATH_INFO', ''), environ.get('REQUEST_METHOD', '')
                    if route == '/__indicator_qa/state' and method == 'GET':
                        return reply(start_response, {'synthetic': True, 'realProviderCalls': 0, 'providerPosts': len(ai_calls),
                            'requests': PublicIndicatorAIRequest.objects.count(), 'reviews': PublicIndicatorAIReview.objects.count(),
                            'quotaReservations': sum(PublicEngineAIDailyUsage.objects.values_list('count', flat=True)), 'providerKinds':list(ai_calls),
                            'observationsUnchanged': initial_fingerprint == fingerprint(),
                            'originalRawUnchanged': all(Path(p).exists() and hashlib.sha256(Path(p).read_bytes()).hexdigest() == h for p, h in raw_hashes.items()),
                            'requestStates': list(PublicIndicatorAIRequest.objects.order_by('id').values('id', 'indicator_code', 'status', 'period', 'binding'))})
                    if route == '/__indicator_qa/process' and method == 'POST':
                        def handle(request):
                            body = json.loads(request.content)
                            package = json.loads(body['messages'][1]['content'])
                            code = package.get('indicatorCode') or package['facts']['current']['indicatorCode']
                            ai_calls.append(code)
                            refs = ['facts.current'] + (['facts.comparison'] if package['facts'].get('comparison') is not None else [])
                            narrative = {'summary': 'SYNTHETIC QA: Penjelasan untuk angka dan periode pada kartu ini.',
                                'meaning': 'Makna indikator dibaca sesuai satuan dan jenis pengukurannya.',
                                'impact': 'Dampak bagi kegiatan usaha dan rumah tangga dapat berbeda; angka ini saja belum membuktikan penyebabnya.',
                                'limitations': 'SYNTHETIC QA, bukan analisis nyata. Perlu data lain sebelum menyimpulkan kondisi ekonomi.', 'factRefs': refs}
                            return httpx.Response(200, json={'model': 'gemini-synthetic-test', 'choices': [{'finish_reason': 'stop', 'message': {'role': 'assistant', 'content': json.dumps(narrative)}}]})
                        result = run_once(transport=httpx.MockTransport(handle))
                        return reply(start_response, {'synthetic': True, 'status': result.status if result else None})
                    if route in ('/__indicator_qa/change', '/__indicator_qa/restore') and method == 'POST':
                        row = rows[('pdb', 2025)]
                        row.refresh_from_db()
                        if route.endswith('/change'):
                            row.value = originals[row.pk][0] + Decimal('0.5')
                            raw, _ = save_raw(row.source, json.dumps({'synthetic': True, 'value': str(row.value)}).encode(), 'synthetic-revision.json')
                            row.raw_file = raw
                        else:
                            row.value, row.raw_file_id = originals[row.pk]
                        row.save(update_fields=['value', 'raw_file'])
                        return reply(start_response, {'synthetic': True})
                    if args.overview_test and route in ('/__indicator_qa/change-engine','/__indicator_qa/restore-engine') and method == 'POST':
                        row = rows[('pmtb_nominal',2025)]
                        row.refresh_from_db()
                        if route.endswith('/change-engine'):
                            row.value = originals[row.pk][0] + Decimal('1')
                            row.raw_file = gdp_raw(row.source, 'pmtb_nominal', row.value)
                        else:
                            row.value, row.raw_file_id = originals[row.pk]
                        row.save(update_fields=['value','raw_file'])
                        return reply(start_response, {'synthetic':True})
                    if args.overview_test and route in ('/__indicator_qa/pending-fiskal','/__indicator_qa/pending-all','/__indicator_qa/restore-all') and method == 'POST':
                        selected = Observation.objects.filter(pk__in=originals)
                        if route.endswith('/pending-fiskal'):
                            selected = selected.filter(indicator__code='fiskal')
                        selected.update(validation_status='published' if route.endswith('/restore-all') else 'pending')
                        return reply(start_response, {'synthetic':True})
                    return application(environ, start_response)
                with make_server('127.0.0.1', 0, app, server_class=FixtureServer, handler_class=QuietHandler) as server:
                    server.timeout = .2
                    (state / 'backend.json').write_text(json.dumps({'port': server.server_port, 'synthetic': True}), encoding='utf8')
                    print(json.dumps({'port': server.server_port, 'synthetic': True}), flush=True)
                    while not (state / 'stop').exists():
                        server.handle_request()
                connections.close_all()
        finally:
            tempfile.tempdir = previous_temp
            # Leave the fixture directory before removing its temporary tree on Windows.
            os.chdir(scratch)
    (state / 'backend-cleanup.json').write_text(json.dumps({'ownedDirectoryRemoved': not owned.exists(), 'database': 'disposable in-memory SQLite', 'realProviderCalls': 0}), encoding='utf8')


if __name__ == '__main__':
    main()
