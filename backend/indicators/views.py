import re
from decimal import Decimal, localcontext
from io import BytesIO
from pathlib import Path

from django.db.models import Case, IntegerField, Value, When
from django.http import FileResponse, Http404, JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_GET

from indicators import bps
from indicators.interpretation import build_interpretation
from indicators.models import Indicator, Observation, Source
from indicators.provenance import matching_raw, public_source_url, source_trace_parameters
from indicators.storage import verified_raw_bytes
from indicators.updates import latest_attempt, latest_successful_update, serialize_update_log

FRONTEND_INDICATOR_CODES = ["pdb", "inflasi", "fiskal", "investasi", "birate", "tpt"]


def json_success(payload):
    response = JsonResponse(payload, safe=False)
    response["Cache-Control"] = "no-store"
    return response


def json_error(message, status=404):
    response = JsonResponse({"error": message}, status=status)
    response["Cache-Control"] = "no-store"
    return response


def get_indicator(code: str) -> Indicator | None:
    return Indicator.objects.filter(code=code).first()


def published_observations(indicator: Indicator):
    return (
        Observation.objects.filter(
            indicator=indicator,
            validation_status=Observation.Status.PUBLISHED,
            reviewed_by__isnull=False,
            reviewed_at__isnull=False,
        )
        .order_by("observation_date", "id")
        .select_related("indicator", "source", "raw_file")
    )


def latest_published(indicator: Indicator, *, year: int | None = None) -> Observation | None:
    observations = published_observations(indicator)
    if year is not None:
        observations = observations.filter(observation_date__year=year)
    if indicator.code == 'birate':
        observations = observations.order_by('observation_date', Case(
            When(source__source_id='BI', then=Value(1)), default=Value(0), output_field=IntegerField()), 'id')
    return observations.last()


def previous_published(latest: Observation) -> Observation | None:
    return (
        comparable_observations(latest)
        .filter(observation_date__lt=latest.observation_date)
        .order_by("-observation_date")
        .first()
    )


def comparable_observations(observation: Observation):
    return published_observations(observation.indicator).filter(
        source_id=observation.source_id, unit=observation.unit,
        frequency=observation.frequency, data_type=observation.data_type,
    )


def format_decimal(value) -> str:
    if value is None:
        return ""
    if isinstance(value, Decimal):
        text = format(value, "f")
        return text.rstrip("0").rstrip(".") if "." in text else text
    return str(value)


def delta_summary(latest: Observation, previous: Observation | None) -> dict:
    result = {"delta": None, "deltaDirection": None, "deltaPositive": False,
              "previousPeriod": previous.period_label if previous else None,
              "changePercentage": None, "changeValue": None, "changeUnit": None}
    if previous is None:
        return result
    rate = latest.unit.strip().casefold() in {"%", "persen", "percent"}
    if not rate and previous.value == 0:
        return result
    with localcontext() as context:
        context.prec = 60
        difference = latest.value - previous.value
        change = difference if rate else difference / abs(previous.value) * Decimal("100")
        change = change.quantize(Decimal("0.01"))
    direction = "up" if change > 0 else "down" if change < 0 else "flat"
    value = format_decimal(change)
    label = " poin persentase" if rate else "%"
    result.update(delta=f"{'+' if change > 0 else ''}{value}{label} vs {previous.period_label}",
                  deltaDirection=direction, deltaPositive=change > 0,
                  changePercentage=None if rate else float(change), changeValue=value,
                  changeUnit="percentage_point" if rate else "percent")
    return result


def serialize_summary_card(indicator: Indicator, *, year: int | None = None) -> dict:
    latest = latest_published(indicator, year=year)
    current_year = timezone.localdate().year
    if latest is None:
        return {
            "id": indicator.code,
            "available": False,
            "name": indicator.name,
            "category": indicator.category,
            "value": None,
            "unit": indicator.unit,
            "period": None,
            "latestPeriod": None,
            "latestYear": None,
            "hasCurrentYearData": False,
            "note": "Data belum tersedia dari sumber resmi yang terintegrasi. DEKSI tidak menampilkan angka pengganti.",
            "dataAvailabilityNote": (
                "Data terbaru belum tersedia." if year is None
                else f"Tidak ada data dipublikasi yang direview untuk tahun {year}."
            ),
        }
    sparkline_rows = list(
        comparable_observations(latest)
        .filter(observation_date__lte=latest.observation_date)
        .order_by("-observation_date", "-id")
        .values_list("value", flat=True)[:7]
    )
    sparkline = [float(value) for value in reversed(sparkline_rows)]
    delta = delta_summary(latest, previous_published(latest))
    source = latest.source
    raw = matching_raw(latest)
    has_current = latest.observation_date.year >= current_year
    return {
        "id": indicator.code,
        "available": True,
        "name": indicator.name,
        "category": indicator.category,
        "value": format_decimal(latest.value),
        "unit": latest.unit or indicator.unit,
        "period": latest.period_label,
        "latestPeriod": latest.period_label,
        "latestYear": latest.observation_date.year,
        "latestObservationDate": latest.observation_date.isoformat(),
        "hasCurrentYearData": has_current,
        "observationDate": latest.observation_date.isoformat(),
        "frequency": latest.frequency,
        "dataType": latest.data_type,
        "publicationDate": latest.publication_date.isoformat() if latest.publication_date else None,
        "source": source.institution,
        "sourceId": source.source_id,
        "retrievedAt": raw.retrieved_at.isoformat() if raw and raw.retrieved_at else None,
        "delta": delta["delta"],
        "deltaDirection": delta["deltaDirection"],
        "deltaPositive": delta["deltaPositive"],
        "changePercentage": delta.get("changePercentage"),
        "changeValue": delta["changeValue"],
        "changeUnit": delta["changeUnit"],
        "previousPeriod": delta.get("previousPeriod"),
        "sparkline": sparkline,
        "note": "Nilai dipublikasi dengan metadata sumber; publikasi bukan verifikasi independen angka.",
        "dataAvailabilityNote": (
            "Data terbaru tersedia sampai " + latest.period_label
            if not has_current
            else "Data tahun berjalan tersedia sampai " + latest.period_label
        ),
    }


@require_GET
def indicator_summary(request):
    indicators = []
    codes = request.GET.getlist("code") or FRONTEND_INDICATOR_CODES
    for code in codes:
        indicator = Indicator.objects.filter(code=code).first()
        if indicator is None:
            indicators.append({
                "id": code,
                "available": False,
                "name": code,
                "category": "",
                "value": None,
                "unit": "",
                "period": None,
                "note": "Indikator belum terdefinisi di database.",
            })
            continue
        indicators.append(serialize_summary_card(indicator))
    update = serialize_update_log(latest_successful_update())
    return json_success(
        {
            "updatedAt": update["updatedAt"] if update else None,
            "updatedAtFormatted": update["formatted"] if update else None,
            "lastUpdate": update,
            "indicators": indicators,
        }
    )


@require_GET
def latest_periods(request):
    rows = []
    for code in FRONTEND_INDICATOR_CODES:
        indicator = Indicator.objects.filter(code=code).first()
        if indicator is None:
            rows.append({"id": code, "available": False, "latestPeriod": None, "latestYear": None})
            continue
        latest = latest_published(indicator)
        rows.append(
            {
                "id": code,
                "available": latest is not None,
                "latestPeriod": latest.period_label if latest else None,
                "latestYear": latest.observation_date.year if latest else None,
                "latestObservationDate": latest.observation_date.isoformat() if latest else None,
                "hasCurrentYearData": bool(latest and latest.observation_date.year >= timezone.localdate().year),
            }
        )
    return json_success({"indicators": rows})


@require_GET
def update_status(request):
    return json_success(
        {
            "lastSuccessful": serialize_update_log(latest_successful_update()),
            "lastAttempt": serialize_update_log(latest_attempt()),
        }
    )


@require_GET
def bps_status(request):
    return json_success(bps.test_connection())


@require_GET
def system_status(request):
    return json_success(
        {
            "lastSuccessful": serialize_update_log(latest_successful_update()),
            "lastAttempt": serialize_update_log(latest_attempt()),
            "bps": bps.test_connection(),
        }
    )


GRANULARITY_LABELS = {
    "daily": "Harian",
    "monthly": "Bulanan",
    "quarterly": "Kuartalan",
    "semiannual": "Semesteran",
    "adhoc": "Peristiwa",
    "annual": "Tahunan",
}

NATIVE_NOTE = {
    "daily": "Ket: Data harian mengikuti JISDOR resmi; grafik menampilkan frekuensi sumber.",
    "monthly": "Ket: Data bulanan mengikuti publikasi resmi tanpa perubahan frekuensi.",
    "quarterly": "Ket: Data triwulanan sesuai frekuensi sumber asli BI/BKPM/BPS, tidak dipaksa menjadi bulanan.",
    "semiannual": "Ket: Data semesteran BPS (Februari/Agustus) dipertahankan sesuai publikasi sumber.",
    "adhoc": "Ket: BI-7Day-RR diumum di Rapat Diskusi Kebijakan BI; grafik menampilkan hari pengumuman.",
    "annual": "Ket: Data tahunan sesuai publikasi sumber.",
}


def year_aggregation_note(indicator: Indicator) -> str:
    if indicator.code in bps.BPS_ECONOMIC_SERIES:
        return "Ket: Agregasi tahunan menjumlahkan data sumber; tahun dengan periode tidak lengkap tidak ditampilkan."
    if indicator.aggregation_kind == "sum":
        return "Ket: Agregasi tahunan dihitung sebagai jumlah nilai asal sejak sumber mentah (deterministik)."
    if indicator.aggregation_kind == "end":
        return "Ket: Agregasi tahunan menggunakan nilai terakhir pada tahun tersebut."
    return "Ket: Agregasi tahunan dihitung sebagai rata-rata nilai dengan frekuensi asal."


def trend_points(observs) -> list[dict]:
    return [
        {
            "label": observation.period_label,
            "value": float(observation.value),
            "exactValue": format_decimal(observation.value),
            "unit": observation.unit,
            "year": observation.observation_date.year,
            "observationDate": observation.observation_date.isoformat(),
            "frequency": observation.frequency,
            "dataType": observation.data_type,
            "sourceId": observation.source.source_id,
        }
        for observation in observs
    ]


def aggregate_trend(observations, term: str, indicator: Indicator) -> list[dict]:
    if term not in ("Tahunan", "Bulanan"):
        return trend_points(observations)
    signatures = {(o.source_id, o.unit, o.frequency, o.data_type) for o in observations}
    if len(signatures) != 1:
        raise ValueError("Agregasi ditolak: sumber, satuan, frekuensi atau jenis data tidak sebanding.")
    kind = indicator.aggregation_kind if term == "Tahunan" else "avg"
    if kind not in {"sum", "avg", "end"} or (kind == "sum" and observations[0].data_type == "cumulative_ytd"):
        raise ValueError("Metode agregasi tidak sesuai dengan jenis data.")
    buckets = {}
    for observation in observations:
        day = observation.observation_date
        key = (day.year,) if term == "Tahunan" else (day.year, day.month)
        buckets.setdefault(key, []).append(observation)
    result = []
    for key, rows in sorted(buckets.items()):
        if term == "Tahunan" and indicator.code in bps.BPS_ECONOMIC_SERIES:
            expected = bps.BPS_ECONOMIC_SERIES[indicator.code]
            expected_frequency = expected["frequency"]
            if (rows[0].frequency != expected_frequency or rows[0].source.source_id != "BPS"
                    or rows[0].unit != expected["unit"] or rows[0].data_type != "level" or kind != "sum"):
                raise ValueError("Agregasi ditolak: metadata tidak cocok untuk indikator.")
            required = {3, 6, 9, 12} if expected_frequency == "quarterly" else set(range(1, 13))
            if len(rows) != len(required) or {row.observation_date.month for row in rows} != required:
                continue
        with localcontext() as context:
            context.prec = 60
            total = sum((row.value for row in rows), Decimal(0))
            value = rows[-1].value if kind == "end" else total if kind == "sum" else total / len(rows)
            value = value.quantize(Decimal("0.01"))
        result.append({"label": str(key[0]) if len(key) == 1 else f"{key[0]}-{key[1]:02d}",
                       "value": float(value), "exactValue": format_decimal(value),
                       "year": key[0], "unit": rows[0].unit, "sourceId": rows[0].source.source_id,
                       "frequency": "annual" if term == "Tahunan" else "monthly",
                       "dataType": rows[0].data_type, "aggregationKind": kind})
    return result


@require_GET
def indicator_trend(request, code: str):
    indicator = get_indicator(code)
    if indicator is None:
        return json_error(f"Indikator '{code}' tidak ditemukan", status=404)
    raw_year = request.GET.get('year', '').strip()
    if raw_year and (not re.fullmatch(r'[0-9]{4}', raw_year) or int(raw_year) < 1):
        return json_error('Tahun tidak valid.', status=400)
    year = int(raw_year) if raw_year else None
    observations = list(published_observations(indicator))
    if indicator.code == 'birate':
        selected = latest_published(indicator, year=year)
        observations = list(comparable_observations(selected)) if selected else []
        if year is not None:
            observations = [row for row in observations if row.observation_date.year == year]
    if not observations:
        return json_success(
            {
                "id": indicator.code,
                "available": False,
                "granularities": [],
                "points": [],
                "latestAvailable": None,
                "dataAvailableUntil": None,
                "hasCurrentYearData": False,
                "note": "Data historis yang tervalidasi dan dipublikasi belum tersedia untuk indikator ini.",
            }
        )
    native_frequency = observations[-1].frequency
    requested = request.GET.get("granularity")
    options = [GRANULARITY_LABELS.get(native_frequency, native_frequency), "Tahunan"]
    if native_frequency == "daily":
        options.insert(1, "Bulanan")
    if requested is None:
        term = GRANULARITY_LABELS.get(native_frequency, native_frequency)
    elif requested not in options:
        return json_error(
            f"Granularitas '{requested}' tidak didukung indikator ini; pilih salah satu dari {options}",
            status=400,
        )
    else:
        term = requested
    if term == GRANULARITY_LABELS.get(native_frequency):
        points = trend_points(observations)
        note = (f"Sumber: {observations[-1].source.source_name}; tanggal adalah tanggal observasi."
                if indicator.code == 'birate' else NATIVE_NOTE.get(native_frequency, ""))
    else:
        try:
            points = aggregate_trend(observations, term, indicator)
        except ValueError as exc:
            return json_error(str(exc), status=400)
        note = year_aggregation_note(indicator) if term == "Tahunan" else "Agregasi bulanan: rata-rata nilai harian."
    first = observations[0]
    latest = observations[-1]
    has_current = latest.observation_date.year >= timezone.localdate().year
    compatible = len({(o.source_id, o.unit, o.frequency, o.data_type) for o in observations}) == 1
    historical_average = None
    if compatible:
        with localcontext() as context:
            context.prec = 60
            total = sum((o.value for o in observations), Decimal(0))
            historical_average = (total / len(observations)).quantize(Decimal("0.01"))
    availability_note = (
        f"Data terbaru tersedia sampai {latest.period_label}."
        if not has_current
        else f"Data tahun berjalan tersedia sampai {latest.period_label}."
    )
    return json_success(
        {
            "id": indicator.code,
            "available": True,
            "granularities": options,
            "granularity": term,
            "unit": latest.unit or indicator.unit,
            "frequency": native_frequency,
            "dataType": latest.data_type,
            "points": points,
            "periodStart": first.observation_date.isoformat(),
            "periodEnd": latest.observation_date.isoformat(),
            "latestAvailable": latest.period_label,
            "latestYear": latest.observation_date.year,
            "hasCurrentYearData": has_current,
            "dataAvailableUntil": latest.period_label,
            "dataAvailabilityNote": availability_note,
            "historicalAverage": float(historical_average) if historical_average is not None else None,
            "historicalAverageExact": format_decimal(historical_average) if historical_average is not None else None,
            "observationCount": len(observations),
            "note": note,
        }
    )


@require_GET
def indicator_interpretation(request, code: str):
    """
    GET /api/indicators/<code>/interpretation/

    Query params:
      year (int) - optional filter tahun pengamatan

    Mengembalikan fakta terstruktur untuk interpretasi tren indikator:
    nilai terbaru, perubahan QoQ/YoY, arah tren, dan klasifikasi kondisi.
    Semua angka berasal dari observasi published yang sudah direview.
    Tidak menghitung angka baru.
    """
    raw_year = request.GET.get("year", "").strip()
    if raw_year and (not raw_year.isdigit() or int(raw_year) < 1):
        return json_error("Parameter 'year' harus berupa angka bulat positif.", status=400)
    year = int(raw_year) if raw_year else None
    result = build_interpretation(code, year=year)
    return json_success(result)


# ---------------------------------------------------------------------------
# Fitur 9: Daftar Sumber Data / Source Trace (UC-04)
# Klasifikasi nilai mengikuti data_type observasi yang tersimpan di DB.
# Hanya data_type "derived_sum" yang diperlakukan sebagai DEKSI-Derived Metric;
# sisanya (level, yoy, cumulative_ytd, event) adalah Official Source Value.
# Tidak ada formula buatan: formula hanya diisi untuk indikator derived yang
# mekanismenya terdokumentasi di pipeline ingest (BKPM realisasi investasi).
# ---------------------------------------------------------------------------

DERIVED_DATA_TYPES = {"derived_sum"}

DERIVED_FORMULAS = {
    "investasi": (
        "Total = SUM(investasi_rp_juta per baris sumber BKPM) / 1.000.000 "
        "→ Rp Triliun (agregat nasional PMA + PMDN per triwulan)"
    ),
}

SOURCE_ORDER = ["BPS", "BI", "KEMENKEU", "BKPM"]


def value_type_for(observation: Observation) -> str:
    if observation.data_type in DERIVED_DATA_TYPES:
        return "DEKSI-Derived Metric"
    return "Official Source Value"


def serialize_derived(observation: Observation) -> dict | None:
    if observation.data_type not in DERIVED_DATA_TYPES:
        return None
    previous = (
        Observation.objects.filter(
            indicator=observation.indicator,
            validation_status=Observation.Status.PUBLISHED,
            observation_date__lt=observation.observation_date,
        )
        .order_by("-observation_date")
        .select_related("raw_file")
        .first()
    )
    return {
        "formula": DERIVED_FORMULAS.get(
            observation.indicator.code,
            "Agregat deterministik dari berkas RAW sumber (lihat checksum).",
        ),
        "comparisonPeriod": previous.period_label if previous else None,
        "comparisonObservationDate": previous.observation_date.isoformat() if previous else None,
        "inputValue": format_decimal(previous.value) if previous else None,
        "inputUnit": (previous.unit or previous.indicator.unit) if previous else None,
        "inputSource": previous.source.institution if previous else None,
    }


def serialize_trace(observation: Observation) -> dict:
    raw_file = matching_raw(observation)
    value_type = value_type_for(observation)
    publication_url = None
    if raw_file is not None and (raw_file.source_url or "").startswith("http"):
        publication_url = public_source_url(raw_file.source_url)
    if not publication_url:
        publication_url = public_source_url(observation.source.primary_url)
    trace = {
        "observationId": observation.pk,
        "available": True,
        "definition": observation.indicator.description or None,
        "revisionId": None,
        "immutableSnapshot": False,
        "officialVerification": "unassessed",
        "valueKind": "derived" if observation.data_type == Observation.DataType.DERIVED_SUM else "unclassified",
        "calculation": {"available": False, "formula": None, "inputs": None,
                        "reason": "Formula berversi dan input terikat tidak tersimpan pada observasi ini."},
        "indicatorCode": observation.indicator.code,
        "indicatorName": observation.indicator.name,
        "valueType": value_type,
        "value": format_decimal(observation.value),
        "unit": observation.unit or observation.indicator.unit,
        "period": observation.period_label,
        "periodLabel": observation.period_label,
        "observationDate": observation.observation_date.isoformat(),
        "frequency": observation.frequency,
        "dataType": observation.data_type,
        "institution": observation.source.institution,
        "publicationName": observation.source.source_name,
        "publicationDate": observation.publication_date.isoformat() if observation.publication_date else None,
        "publicationUrl": publication_url,
        "retrievedAt": raw_file.retrieved_at.isoformat() if raw_file and raw_file.retrieved_at else None,
        "version": raw_file.checksum_sha256[:12] if raw_file else None,
        "validationStatus": observation.validation_status,
        "reviewedAt": observation.reviewed_at.isoformat() if observation.reviewed_at else None,
        "source": {
            "sourceId": observation.source.source_id,
            "sourceName": observation.source.source_name,
            "institution": observation.source.institution,
            "primaryUrl": public_source_url(observation.source.primary_url),
        },
    }
    if raw_file is not None:
        trace["rawFile"] = {
            "documentName": raw_file.document_name,
            "sourceUrl": public_source_url(raw_file.source_url),
            "checksumSha256": raw_file.checksum_sha256,
            "retrievedAt": raw_file.retrieved_at.isoformat() if raw_file.retrieved_at else None,
            "periodLabel": raw_file.period_label,
            "fileSizeBytes": raw_file.file_size_bytes,
            "downloadUrl": f"/api/indicators/{observation.indicator.code}/raw-file/{raw_file.id}/",
        }
    else:
        trace["rawFile"] = None
    trace["derived"] = serialize_derived(observation)
    return trace


def serialize_trace_history(indicator: Indicator, limit=100, offset=0) -> list[dict]:
    observations = (
        published_observations(indicator)
        .order_by("-observation_date", "-id")
        .select_related("source", "raw_file")
    )
    return [serialize_trace(row) for row in observations[offset:offset + limit]]


@require_GET
def indicator_source_trace(request, code: str):
    indicator = get_indicator(code)
    if indicator is None:
        return json_error(f"Indikator '{code}' tidak ditemukan", status=404)
    try:
        selector, limit, offset = source_trace_parameters(request.GET)
    except ValueError as exc:
        return json_error(str(exc), status=400)
    rows = published_observations(indicator)
    if selector:
        matches = list(rows.filter(**selector)[:2])
        if not matches:
            return json_error("Konteks observasi tidak ditemukan; tidak dialihkan ke nilai terbaru.", status=404)
        if len(matches) != 1:
            return json_error("Konteks observasi ambigu.", status=409)
        latest = matches[0]
    else:
        latest = latest_published(indicator)
    if latest is None:
        return json_success(
            {
                "indicatorCode": code,
                "available": False,
                "note": "Observasi tervalidasi dan dipublikasi belum tersedia untuk Source Trace.",
            }
        )
    trace = serialize_trace(latest)
    trace["note"] = "Metadata publikasi bukan verifikasi kebenaran angka; checksum memeriksa integritas berkas saja."
    trace["history"] = serialize_trace_history(indicator, limit, offset)
    total = rows.count()
    trace["pagination"] = {"offset": offset, "limit": limit, "total": total, "hasMore": offset + limit < total}
    return json_success(trace)


@require_GET
def raw_file_download(request, code: str, raw_file_id: int):
    indicator = get_indicator(code)
    if indicator is None:
        raise Http404("Indikator tidak ditemukan")
    raw_file = (
        published_observations(indicator).filter(
            raw_file_id=raw_file_id,
        )
        .select_related("raw_file")
        .first()
    )
    if raw_file is None:
        raise Http404("RAW file tidak terkait data yang dipublikasi")
    if matching_raw(raw_file) is None:
        raise Http404("RAW file tidak cocok dengan sumber observasi")
    try:
        content = verified_raw_bytes(raw_file.raw_file)
    except OSError:
        raise Http404("Berkas RAW tidak tersedia") from None
    except ValueError:
        return json_error("Integritas berkas RAW tidak cocok dengan checksum SHA-256", status=503)
    name = Path(raw_file.raw_file.document_name.replace("\\", "/")).name
    filename = re.sub(r"[^A-Za-z0-9._-]", "_", name).strip(".")[:150] or "raw"
    # Stream exactly the bounded bytes whose digest was checked, not a reopened mutable path.
    response = FileResponse(BytesIO(content), as_attachment=True, filename=filename,
                            content_type="application/octet-stream")
    response["X-Checksum-SHA256"] = raw_file.raw_file.checksum_sha256
    response["X-Content-Type-Options"] = "nosniff"
    response["Cache-Control"] = "no-store"
    return response


def serialize_source_entry(source: Source) -> dict:
    published = Observation.objects.filter(
        source=source,
        validation_status=Observation.Status.PUBLISHED,
        reviewed_by__isnull=False,
        reviewed_at__isnull=False,
    ).select_related("indicator")
    indicator_ids = sorted({o.indicator.code for o in published.only("indicator__code")})
    # Hitung indikator unik + observasi tanpa memuat semua baris nilai.
    indicator_codes = list(
        published.order_by().values_list("indicator__code", flat=True).distinct()
    )
    latest = published.order_by("-observation_date").first()
    return {
        "sourceId": source.source_id,
        "sourceName": source.source_name,
        "institution": source.institution,
        "primaryUrl": source.primary_url,
        "description": source.description or "",
        "acquisitionMethod": source.acquisition_method or "",
        "dataFormat": source.data_format or "",
        "frequency": source.frequency or "",
        "updateSchedule": source.update_schedule or "",
        "status": source.status or "",
        "indicators": sorted(indicator_codes),
        "indicatorCount": len(indicator_codes),
        "observationCount": published.count(),
        "available": bool(latest),
        "latestPeriod": latest.period_label if latest else None,
        "latestObservationDate": latest.observation_date.isoformat() if latest else None,
        "_legacyIds": indicator_ids,
    }


def ordered_sources():
    sources = list(Source.objects.exclude(status=Source.SourceStatus.ARCHIVED))
    rank = {sid: i for i, sid in enumerate(SOURCE_ORDER)}
    return sorted(sources, key=lambda s: (rank.get(s.source_id, 99), s.source_id))


@require_GET
def source_list(request):
    entries = []
    for source in ordered_sources():
        entry = serialize_source_entry(source)
        entry.pop("_legacyIds", None)
        entries.append(entry)
    return json_success({"sources": entries, "count": len(entries)})


def get_source_or_404(source_id: str) -> Source | None:
    return Source.objects.filter(source_id__iexact=source_id).first()


def serialize_source_indicator(indicator: Indicator, source: Source) -> dict:
    latest = (
        Observation.objects.filter(
            indicator=indicator,
            source=source,
            validation_status=Observation.Status.PUBLISHED,
            reviewed_by__isnull=False,
            reviewed_at__isnull=False,
        )
        .order_by("-observation_date")
        .select_related("raw_file")
        .first()
    )
    count = Observation.objects.filter(
        indicator=indicator,
        source=source,
        validation_status=Observation.Status.PUBLISHED,
        reviewed_by__isnull=False,
        reviewed_at__isnull=False,
    ).count()
    if latest is None:
        return {
            "id": indicator.code,
            "code": indicator.code,
            "name": indicator.name,
            "category": indicator.category,
            "unit": indicator.unit,
            "available": False,
            "value": None,
            "period": None,
            "observationDate": None,
            "dataType": None,
            "valueType": None,
            "observationCount": count,
            "note": "Belum ada observasi terpublikasi dari sumber ini.",
        }
    return {
        "id": indicator.code,
        "code": indicator.code,
        "name": indicator.name,
        "category": indicator.category,
        "unit": latest.unit or indicator.unit,
        "available": True,
        "value": format_decimal(latest.value),
        "period": latest.period_label,
        "observationDate": latest.observation_date.isoformat(),
        "publicationDate": latest.publication_date.isoformat() if latest.publication_date else None,
        "retrievedAt": latest.raw_file.retrieved_at.isoformat()
        if latest.raw_file and latest.raw_file.retrieved_at
        else None,
        "dataType": latest.data_type,
        "valueType": value_type_for(latest),
        "observationCount": count,
    }


@require_GET
def source_detail(request, source_id: str):
    source = get_source_or_404(source_id)
    if source is None:
        return json_error(f"Sumber '{source_id}' tidak ditemukan", status=404)
    entry = serialize_source_entry(source)
    entry.pop("_legacyIds", None)
    indicator_codes = entry["indicators"]
    indicators = []
    for code in indicator_codes:
        indicator = Indicator.objects.filter(code=code).first()
        if indicator is None:
            continue
        indicators.append(serialize_source_indicator(indicator, source))
    entry["indicatorDetails"] = indicators
    return json_success(entry)


@require_GET
def source_indicators(request, source_id: str):
    source = get_source_or_404(source_id)
    if source is None:
        return json_error(f"Sumber '{source_id}' tidak ditemukan", status=404)
    codes = list(
        Observation.objects.filter(
            source=source,
            validation_status=Observation.Status.PUBLISHED,
            reviewed_by__isnull=False,
            reviewed_at__isnull=False,
        )
        .order_by()
        .values_list("indicator__code", flat=True)
        .distinct()
    )
    rows = []
    for code in sorted(codes):
        indicator = Indicator.objects.filter(code=code).first()
        if indicator is None:
            continue
        rows.append(serialize_source_indicator(indicator, source))
    return json_success(
        {
            "sourceId": source.source_id,
            "institution": source.institution,
            "indicators": rows,
            "count": len(rows),
        }
    )


# ---------------------------------------------------------------------------
# Fitur 5: Filter Dashboard Ekonomi
# ---------------------------------------------------------------------------

VALID_CATEGORIES = list({ind.category for ind in Indicator.objects.all()} if False else [])

INDICATOR_CATEGORY_MAP = {
    "pdb": "PDB",
    "inflasi": "Inflasi",
    "fiskal": "Fiskal",
    "investasi": "Investasi",
    "birate": "Moneter",
    "tpt": "Tenaga Kerja",
}


@require_GET
def indicator_categories(request):
    """
    GET /api/indicators/categories/

    Mengembalikan daftar kategori beserta daftar kode indikator yang tersedia
    di tiap kategori.  Digunakan front-end untuk mengisi kontrol filter.
    """
    categories: dict[str, list[str]] = {}
    for code in FRONTEND_INDICATOR_CODES:
        cat = INDICATOR_CATEGORY_MAP.get(code, "Lainnya")
        categories.setdefault(cat, []).append(code)
    result = [
        {"category": cat, "codes": codes}
        for cat, codes in categories.items()
    ]
    return json_success({"categories": result})


@require_GET
def indicator_dashboard_filter(request):
    """
    GET /api/indicators/dashboard/

    Query params:
      category (str)  – nama kategori, mis. "PDB" atau "Inflasi"
      year     (int)  – tahun pengamatan, mis. 2024

    Mengembalikan payload yang sama dengan indicator_summary, namun disaring
    berdasarkan parameter yang diberikan.  Jika tidak ada parameter, perilaku
    identik dengan indicator_summary tanpa filter.
    """
    raw_category = request.GET.get("category", "").strip()
    raw_year = request.GET.get("year", "").strip()

    # Validasi tahun
    if raw_year:
        if not raw_year.isdigit():
            return json_error("Parameter 'year' harus berupa angka bulat positif.", status=400)
        filter_year = int(raw_year)
    else:
        filter_year = None

    # Tentukan kode yang akan dikembalikan
    if raw_category:
        codes = [
            code
            for code, cat in INDICATOR_CATEGORY_MAP.items()
            if cat.lower() == raw_category.lower()
        ]
        if not codes:
            return json_error(
                f"Kategori '{raw_category}' tidak dikenal. "
                f"Pilihan yang tersedia: {sorted(set(INDICATOR_CATEGORY_MAP.values()))}",
                status=400,
            )
    else:
        codes = list(request.GET.getlist("code") or FRONTEND_INDICATOR_CODES)

    indicators = []
    for code in codes:
        indicator = Indicator.objects.filter(code=code).first()
        if indicator is None:
            indicators.append({
                "id": code,
                "available": False,
                "name": code,
                "category": INDICATOR_CATEGORY_MAP.get(code, ""),
                "value": None,
                "unit": "",
                "period": None,
                "note": "Indikator belum terdefinisi di database.",
            })
            continue

        card = serialize_summary_card(indicator)

        # Terapkan filter tahun jika diminta
        if filter_year is not None and card.get("latestYear") != filter_year:
            # Cari observasi terakhir pada tahun yang diminta
            obs_in_year = (
                Observation.objects.filter(
                    indicator=indicator,
                    validation_status=Observation.Status.PUBLISHED,
                    observation_date__year=filter_year,
                )
                .order_by("-observation_date")
                .select_related("source", "raw_file")
                .first()
            )
            if obs_in_year is None:
                card = {
                    "id": indicator.code,
                    "available": False,
                    "name": indicator.name,
                    "category": indicator.category,
                    "value": None,
                    "unit": indicator.unit,
                    "period": None,
                    "latestPeriod": None,
                    "latestYear": None,
                    "hasCurrentYearData": False,
                    "note": f"Data tahun {filter_year} belum tersedia dari sumber resmi.",
                    "dataAvailabilityNote": f"Tidak ada data dipublikasi untuk tahun {filter_year}.",
                }
            else:
                prev = (
                    Observation.objects.filter(
                        indicator=indicator,
                        validation_status=Observation.Status.PUBLISHED,
                        observation_date__lt=obs_in_year.observation_date,
                    )
                    .order_by("-observation_date")
                    .first()
                )
                delta = delta_summary(obs_in_year, prev)
                card.update({
                    "value": format_decimal(obs_in_year.value),
                    "period": obs_in_year.period_label,
                    "latestPeriod": obs_in_year.period_label,
                    "latestYear": obs_in_year.observation_date.year,
                    "observationDate": obs_in_year.observation_date.isoformat(),
                    "delta": delta["delta"],
                    "deltaDirection": delta["deltaDirection"],
                    "deltaPositive": delta["deltaPositive"],
                })

        indicators.append(card)

    # Metadata filter aktif yang diteruskan ke front-end
    active_filters: dict = {}
    if raw_category:
        active_filters["category"] = raw_category
    if filter_year is not None:
        active_filters["year"] = filter_year

    update = serialize_update_log(latest_successful_update())
    return json_success({
        "updatedAt": update["updatedAt"] if update else None,
        "updatedAtFormatted": update["formatted"] if update else None,
        "lastUpdate": update,
        "activeFilters": active_filters,
        "indicators": indicators,
    })
