"""Automatic economic trend interpretation for Economic Trend panel.

Rule-based interpretation that produces structured facts from published,
reviewed observations. Does not calculate new economic figures; only
describes what the data already shows.
"""

from decimal import Decimal

from indicators.models import Indicator, Observation


def _published_observations(indicator):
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


def _previous_published(latest):
    return (
        Observation.objects.filter(
            indicator=latest.indicator,
            validation_status=Observation.Status.PUBLISHED,
            reviewed_by__isnull=False,
            reviewed_at__isnull=False,
            source_id=latest.source_id,
            unit=latest.unit,
            frequency=latest.frequency,
            data_type=latest.data_type,
            observation_date__lt=latest.observation_date,
        )
        .order_by("-observation_date", "-id")
        .first()
    )

# Thresholds per indicator used for classification. Kept separate from
# DiagnosticThreshold (admin-configurable diagnostic thresholds) so this
# module remains a pure read-only rule engine.
INDICATOR_RULES = {
    "pdb": {
        "name": "PDB",
        "unit": "%",
        "positive_min": Decimal("0"),
        "caution_max": Decimal("2"),
        "frequency": "quarterly",
        "compare_offset_months": 12,  # YoY = 4 quarters back
    },
    "inflasi": {
        "name": "Inflasi",
        "unit": "%",
        "target_min": Decimal("2"),
        "target_max": Decimal("4"),
        "caution_max": Decimal("6"),
        "frequency": "monthly",
        "compare_offset_months": 12,
    },
    "birate": {
        "name": "BI-Rate",
        "unit": "%",
        "caution_max": Decimal("6"),
        "frequency": "monthly",
        "compare_offset_months": 12,
    },
    "tpt": {
        "name": "TPT",
        "unit": "%",
        "positive_max": Decimal("5"),
        "caution_max": Decimal("6"),
        "frequency": "semiannual",
        "compare_offset_months": 6,
    },
    "fiskal": {
        "name": "Fiskal",
        "unit": "Rp triliun",
        "caution_max": Decimal("-50"),
        "frequency": "annual",
        "compare_offset_months": 12,
    },
    "investasi": {
        "name": "Investasi",
        "unit": "Rp triliun",
        "frequency": "quarterly",
        "compare_offset_months": 12,
    },
}

MIN_DATA_POINTS = 2


def _decimal_or_none(value):
    if value is None:
        return None
    try:
        return Decimal(str(value))
    except Exception:
        return None


def _find_observation_by_date(observations, target_date):
    for obs in observations:
        if obs.observation_date == target_date:
            return obs
    return None


def _trend_direction(recent_values):
    """Determine trend direction from a list of Decimal values (oldest first).

    Returns one of: 'increasing', 'decreasing', 'stable', 'fluctuating',
    'insufficient'.
    """
    values = [v for v in recent_values if v is not None]
    if len(values) < 2:
        return "insufficient"

    changes = []
    for i in range(1, len(values)):
        diff = values[i] - values[i - 1]
        changes.append(diff)

    positive = sum(1 for c in changes if c > 0)
    negative = sum(1 for c in changes if c < 0)
    zero = sum(1 for c in changes if c == 0)

    total = len(changes)
    if zero == total:
        return "stable"
    if positive == total:
        return "increasing"
    if negative == total:
        return "decreasing"
    if positive > 0 and negative > 0:
        return "fluctuating"
    return "fluctuating"


def _classify_pdb(value, trend):
    if value is None:
        return "data-belum-cukup", "Data historis PDB belum mencukupi untuk menentukan kondisi."
    if value < 0:
        return "negative", "Pertumbuhan PDB negatif, menunjukkan kontraksi aktivitas ekonomi."
    if value == 0:
        return "neutral", "Pertumbuhan PDB nol, aktivitas ekonomi stagnan."
    if value < Decimal("2"):
        return "caution", "Pertumbuhan PDB positif tetapi rendah, perlu perhatian konsistensi berikutnya."
    return "positive", "Pertumbuhan PDB positif, aktivitas ekonomi dalam fase ekspansi."


def _classify_inflasi(value, trend):
    if value is None:
        return "data-belum-cukup", "Data inflasi belum mencukupi untuk menentukan kondisi."
    if value > Decimal("6"):
        return "negative", "Inflasi di atas ambang waspada, tekanan harga tinggi."
    if value > Decimal("4"):
        return "caution", "Inflasi di atas target Bank Indonesia, perlu diwaspadai."
    if Decimal("2") <= value <= Decimal("4"):
        return "positive", "Inflasi berada dalam target Bank Indonesia, kondisi harga relatif stabil."
    return "negative", "Inflasi di bawah target, risiko deflasi."


def _classify_birate(value, trend):
    if value is None:
        return "data-belum-cukup", "Data BI-Rate belum mencukupi untuk menentukan kondisi."
    if value > Decimal("6"):
        return "caution", "BI-Rate relatif tinggi, kebijakan moneter berkontraksi."
    return "neutral", "BI-Rate dalam batas normal, kebijakan moneter netral."


def _classify_tpt(value, trend):
    if value is None:
        return "data-belum-cukup", "Data TPT belum mencukupi untuk menentukan kondisi."
    if value > Decimal("6"):
        return "negative", "Tingkat pengangguran tinggi, pelemahan pasar tenaga kerja."
    if value > Decimal("5"):
        return "caution", "TPT di atas angka ideal, perlu perhatian absorpsi tenaga kerja."
    return "positive", "TPT rendah, pasar tenaga kerja relatif sehat."


def _classify_fiskal(value, trend):
    if value is None:
        return "data-belum-cukup", "Data fiskal belum mencukupi untuk menentukan kondisi."
    if value > 0:
        return "positive", "Pendapatan negara melebihi belanja, posisi fiskal surplus."
    if value >= Decimal("-50"):
        return "caution", "Defisit fiskal dalam batas terkelola."
    return "negative", "Defisit fiskal besar, tekanan pada keuangan negara."


def _classify_investasi(value, trend):
    if value is None:
        return "data-belum-cukup", "Data investasi belum mencukupi untuk menentukan kondisi."
    if trend == "increasing":
        return "positive", "Realisasi investasi meningkat, indikator aktivitas investasi positif."
    if trend == "decreasing":
        return "negative", "Realisasi investasi menurun, potensi pelambatan aktivitas investasi."
    return "neutral", "Realisasi investasi relatif stabil."


CLASSIFIERS = {
    "pdb": _classify_pdb,
    "inflasi": _classify_inflasi,
    "birate": _classify_birate,
    "tpt": _classify_tpt,
    "fiskal": _classify_fiskal,
    "investasi": _classify_investasi,
}


def _format_value(value, unit):
    if value is None:
        return "Belum tersedia"
    return f"{value} {unit or ''}".strip()


def _format_period(period_label):
    return period_label if period_label else "Belum tersedia"


def build_interpretation(code: str, year: int | None = None) -> dict:
    """Build interpretation facts for an indicator.

    Returns a dict with structured facts: latest value, previous value,
    QoQ change, YoY change, trend direction, classification, and narrative
    fragments. All figures come from published, reviewed observations only.
    """
    indicator = Indicator.objects.filter(code=code).first()
    if indicator is None:
        return {
            "code": code,
            "available": False,
            "classification": "data-belum-cukup",
            "classificationLabel": "Data Belum Cukup",
            "message": "Indikator tidak ditemukan.",
        }

    observations = list(_published_observations(indicator))
    if year is not None:
        observations = [o for o in observations if o.observation_date.year == year]

    if len(observations) < MIN_DATA_POINTS:
        return {
            "code": code,
            "available": False,
            "indicatorName": indicator.name,
            "unit": indicator.unit,
            "classification": "data-belum-cukup",
            "classificationLabel": "Data Belum Cukup",
            "message": f"Data {indicator.name} belum mencukupi untuk interpretasi. Butuh minimal 2 titik observasi.",
            "latestValue": None,
            "latestPeriod": None,
        }

    latest = observations[-1]
    latest_value = _decimal_or_none(latest.value)
    latest_period = latest.period_label
    latest_date = latest.observation_date
    latest_unit = latest.unit or indicator.unit

    # Previous observation (QoQ / period sebelumnya yang kompatibel)
    previous = _previous_published(latest)
    previous_value = _decimal_or_none(previous.value) if previous else None
    previous_period = previous.period_label if previous else None

    qoq_change = None
    if latest_value is not None and previous_value is not None:
        qoq_change = latest_value - previous_value

    # YoY: same period last year
    from datetime import date
    yoy_target = None
    if latest_date.month == 12:
        yoy_target = date(latest_date.year - 1, 12, 31)
    elif latest_date.month == 9:
        yoy_target = date(latest_date.year - 1, 9, 30)
    elif latest_date.month == 6:
        yoy_target = date(latest_date.year - 1, 6, 30)
    elif latest_date.month == 3:
        yoy_target = date(latest_date.year - 1, 3, 31)
    yoy_observation = _find_observation_by_date(observations, yoy_target) if yoy_target else None
    yoy_value = _decimal_or_none(yoy_observation.value) if yoy_observation else None
    yoy_period = yoy_observation.period_label if yoy_observation else None

    yoy_change = None
    if latest_value is not None and yoy_value is not None:
        yoy_change = latest_value - yoy_value

    # Trend direction from last 4 points
    recent = observations[-4:]
    recent_values = [_decimal_or_none(o.value) for o in recent]
    trend = _trend_direction(recent_values)

    # Classification
    classifier = CLASSIFIERS.get(code)
    if classifier:
        classification, classification_label = classifier(latest_value, trend)
    else:
        classification, classification_label = "neutral", "Kondisi netral."

    narrative = _build_narrative(
        indicator.name, latest_value, latest_period, latest_unit,
        qoq_change, previous_period,
        yoy_change, yoy_period,
        trend, classification, classification_label,
    )

    return {
        "code": code,
        "available": True,
        "indicatorName": indicator.name,
        "unit": latest_unit,
        "latestValue": str(latest_value) if latest_value is not None else None,
        "latestPeriod": latest_period,
        "latestObservationDate": latest_date.isoformat(),
        "previousValue": str(previous_value) if previous_value is not None else None,
        "previousPeriod": previous_period,
        "qoqChange": str(qoq_change) if qoq_change is not None else None,
        "yoyValue": str(yoy_value) if yoy_value is not None else None,
        "yoyPeriod": yoy_period,
        "yoyChange": str(yoy_change) if yoy_change is not None else None,
        "trend": trend,
        "trendLabel": _trend_label(trend),
        "classification": classification,
        "classificationLabel": classification_label,
        "narrative": narrative,
        "observationCount": len(observations),
    }


def _trend_label(trend: str) -> str:
    labels = {
        "increasing": "Meningkat",
        "decreasing": "Menurun",
        "stable": "Stabil",
        "fluctuating": "Fluktuatif",
        "insufficient": "Data tidak cukup",
    }
    return labels.get(trend, "Tidak diketahui")


def _build_narrative(name, latest_value, latest_period, unit,
                     qoq_change, previous_period,
                     yoy_change, yoy_period,
                     trend, classification, classification_label):
    """Build Indonesian narrative from structured facts."""
    parts = []

    if latest_value is None:
        parts.append(f"Data {name} terbaru belum tersedia untuk diinterpretasi.")
        return " ".join(parts)

    parts.append(f"{name} tercatat {_format_value(latest_value, unit)} pada {_format_period(latest_period)}.")

    # QoQ
    if qoq_change is not None:
        if qoq_change > 0:
            parts.append(f"Dibandingkan periode sebelumnya ({previous_period}), nilai naik {qoq_change} {unit}.")
        elif qoq_change < 0:
            parts.append(f"Dibandingkan periode sebelumnya ({previous_period}), nilai turun {abs(qoq_change)} {unit}.")
        else:
            parts.append(f"Dibandingkan periode sebelumnya ({previous_period}), nilai stabil.")

    # YoY
    if yoy_change is not None:
        if yoy_change > 0:
            parts.append(f"Dibandingkan periode yang sama tahun lalu ({yoy_period}), nilai naik {yoy_change} {unit}.")
        elif yoy_change < 0:
            parts.append(
                f"Dibandingkan periode yang sama tahun lalu ({yoy_period}), "
                f"nilai turun {abs(yoy_change)} {unit}."
            )
        else:
            parts.append(f"Dibandingkan periode yang sama tahun lalu ({yoy_period}), nilai stabil.")

    # Trend
    trend_label = _trend_label(trend)
    parts.append(f"Arah tren: {trend_label}.")

    # Classification context
    parts.append(f"Klasifikasi kondisi: {classification_label}.")

    return " ".join(parts)
