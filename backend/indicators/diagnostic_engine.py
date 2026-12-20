"""Feature 24: Diagnostic Engine minimal yang membaca konfigurasi aktif.

Kontrak:
- Tidak mengubah rumus inti Economic Engine (indicators/views.py).
- Tidak menulis ulang Observation, nilai resmi, normalisasi CLEAN, atau data RAW.
- Hanya membandingkan nilai observasi terbaru yang sudah dipublikasi
  terhadap threshold aktif untuk menghasilkan status diagnostik.
"""
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from indicators.threshold_model import DiagnosticThreshold
from indicators.threshold_registry import get_supported


def _quantize(value: Decimal) -> str:
    return str(value.quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP))


def _published_rows(indicator_code: str):
    from indicators.models import Indicator, Observation

    indicator = Indicator.objects.filter(code=indicator_code).first()
    if indicator is None:
        return []
    return list(
        Observation.objects.filter(
            indicator=indicator,
            validation_status=Observation.Status.PUBLISHED,
            reviewed_by__isnull=False,
            reviewed_at__isnull=False,
        ).order_by("observation_date", "id")
    )


def active_threshold_value(indicator_code: str, param_key: str) -> Decimal:
    row = DiagnosticThreshold.objects.filter(
        indicator_code=indicator_code, param_key=param_key, status="active",
    ).first()
    if row is not None:
        return row.value
    spec = get_supported(indicator_code, param_key)
    if spec is None:
        raise ValueError(f"Parameter '{param_key}' untuk indikator '{indicator_code}' tidak didukung.")
    return spec["default_value"]


def evaluate_observation(indicator_code: str, param_key: str, observed: Decimal | float | str | None) -> dict:
    """Bandingkan satu nilai observasi terhadap threshold aktif.

    Batas atas: status 'melebihi' bila observed > threshold. Batas bawah:
    status 'di-bawah-batas' bila observed < threshold. Selain itu 'normal'.
    Tidak pernah mengubah nilai ekonomi; hanya status diagnostik.
    """
    threshold = active_threshold_value(indicator_code, param_key)
    spec = get_supported(indicator_code, param_key)
    direction = spec.get("direction", "upper") if spec else "upper"
    evaluator = spec.get("evaluator", "level") if spec else "level"
    if observed is None or (isinstance(observed, str) and not observed.strip()):
        return {
            "indicatorCode": indicator_code, "paramKey": param_key,
            "threshold": str(threshold), "unit": spec["unit"] if spec else "",
            "observed": None, "exceeded": False, "status": "tidak-tersedia",
            "direction": direction, "evaluator": evaluator,
            "impact": "Data observasi belum tersedia; threshold tidak dievaluasi.",
        }
    try:
        value = Decimal(str(observed))
    except Exception:
        return {
            "indicatorCode": indicator_code, "paramKey": param_key,
            "threshold": str(threshold), "unit": spec["unit"] if spec else "",
            "observed": str(observed), "exceeded": False, "status": "tidak-valid",
            "direction": direction, "evaluator": evaluator,
            "impact": "Nilai observasi tidak dapat dibandingkan terhadap threshold.",
        }
    lower = direction == "lower"
    exceeded = value < threshold if lower else value > threshold
    if exceeded:
        status = "di-bawah-batas" if lower else "melebihi"
    else:
        status = "normal"
    if spec:
        if exceeded and lower:
            impact = f"Nilai terbaru {value} di bawah batas {threshold} {spec['unit']}."
        elif exceeded:
            impact = f"Nilai terbaru {value} melebihi batas {threshold} {spec['unit']}."
        else:
            impact = f"Nilai terbaru {value} berada dalam batas {threshold} {spec['unit']}."
    else:
        impact = "Evaluasi selesai."
    return {
        "indicatorCode": indicator_code, "paramKey": param_key,
        "threshold": str(threshold), "unit": spec["unit"] if spec else "",
        "observed": str(value), "exceeded": exceeded,
        "status": status,
        "direction": direction, "evaluator": evaluator,
        "impact": impact,
    }


def latest_published_value(indicator_code: str):
    """Ambil nilai observasi terbaru yang sudah dipublikasi + direview.

    Mengembalikan (value, unit, period_label) atau (None, None, None).
    Fungsi ini read-only terhadap Economic Engine.
    """
    from indicators.models import Indicator, Observation

    indicator = Indicator.objects.filter(code=indicator_code).first()
    if indicator is None:
        return None, None, None
    latest = (
        Observation.objects.filter(
            indicator=indicator,
            validation_status=Observation.Status.PUBLISHED,
            reviewed_by__isnull=False,
            reviewed_at__isnull=False,
        )
        .order_by("observation_date", "id")
        .last()
    )
    if latest is None:
        return None, indicator.unit, None
    return latest.value, latest.unit or indicator.unit, latest.period_label


def _result(status: str, observed: str | None, unit: str, sample_size: int, message: str) -> dict:
    return {
        "observed": observed, "unit": unit, "status": status,
        "sampleSize": sample_size, "message": message,
    }


def compute_fx_volatility() -> dict:
    """Perubahan persentase absolut JISDOR terhadap hari sebelumnya."""
    rows = _published_rows("jisdor")
    if len(rows) < 2:
        return _result("tidak-tersedia", None, "%", len(rows),
                       "Data JISDOR harian belum tersedia minimal dua observasi.")
    previous, latest = rows[-2], rows[-1]
    try:
        prev_value = Decimal(str(previous.value))
        latest_value = Decimal(str(latest.value))
    except (InvalidOperation, ValueError, TypeError):
        return _result("tidak-valid", None, "%", 2, "Nilai JISDOR tidak dapat dihitung.")
    if not prev_value.is_finite() or not latest_value.is_finite() or prev_value == 0:
        return _result("tidak-valid", None, "%", 2,
                       "Nilai JISDOR sebelumnya nol atau tidak valid.")
    pct = abs((latest_value - prev_value) / prev_value * Decimal("100"))
    return _result("ok", _quantize(pct), "%", 2,
                   f"Volatilitas harian JISDOR {_quantize(pct)}%.")


def compute_fx_spread() -> dict:
    """Selisih absolut JISDOR harian terhadap hari sebelumnya (Rp/USD)."""
    rows = _published_rows("jisdor")
    if len(rows) < 2:
        return _result("tidak-tersedia", None, "Rp/USD", len(rows),
                       "Data JISDOR harian belum tersedia minimal dua observasi.")
    previous, latest = rows[-2], rows[-1]
    try:
        prev_value = Decimal(str(previous.value))
        latest_value = Decimal(str(latest.value))
    except (InvalidOperation, ValueError, TypeError):
        return _result("tidak-valid", None, "Rp/USD", 2, "Nilai JISDOR tidak dapat dihitung.")
    if not prev_value.is_finite() or not latest_value.is_finite():
        return _result("tidak-valid", None, "Rp/USD", 2, "Nilai JISDOR tidak valid.")
    spread = abs(latest_value - prev_value)
    return _result("ok", _quantize(spread), "Rp/USD", 2,
                   f"Spread harian JISDOR {_quantize(spread)} Rp/USD.")


def compute_deviation_30d(indicator_code: str) -> dict:
    """Penyimpangan relatif nilai terbaru terhadap rata-rata 30 hari."""
    spec = get_supported(indicator_code, "batas_deviasi_30d")
    min_samples = int(spec.get("min_samples", 2)) if spec else 2
    rows = _published_rows(indicator_code)
    if not rows:
        return _result("tidak-tersedia", None, "%", 0,
                       "Data observasi belum tersedia.")
    latest = rows[-1]
    window_start = latest.observation_date - timedelta(days=30)
    window = [row for row in rows if window_start <= row.observation_date <= latest.observation_date]
    if len(window) < min_samples:
        return _result("tidak-cukup-data", None, "%", len(window),
                       f"Observasi dalam 30 hari kurang dari {min_samples}.")
    try:
        values = [Decimal(str(row.value)) for row in window]
    except (InvalidOperation, ValueError, TypeError):
        return _result("tidak-valid", None, "%", len(window), "Nilai observasi tidak valid.")
    if any(not value.is_finite() for value in values):
        return _result("tidak-valid", None, "%", len(window), "Nilai observasi tidak valid.")
    mean = sum(values) / Decimal(len(values))
    if mean == 0:
        return _result("tidak-valid", None, "%", len(window),
                       "Rata-rata 30 hari nol sehingga deviasi tidak dapat dihitung.")
    deviation = abs((values[-1] - mean) / mean * Decimal("100"))
    return _result("ok", _quantize(deviation), "%", len(window),
                   f"Deviasi terhadap rata-rata 30 hari {_quantize(deviation)}%.")


def _compare_computed(indicator_code: str, param_key: str, spec: dict, computed: dict) -> dict:
    threshold = active_threshold_value(indicator_code, param_key)
    direction = spec.get("direction", "upper")
    evaluator = spec.get("evaluator", "level")
    base = {
        "indicatorCode": indicator_code, "paramKey": param_key,
        "threshold": str(threshold), "unit": spec["unit"],
        "direction": direction, "evaluator": evaluator,
        "observed": computed["observed"], "exceeded": False,
        "status": computed["status"], "sampleSize": computed.get("sampleSize"),
        "latestPeriod": None,
    }
    if computed["status"] != "ok":
        base["impact"] = computed["message"]
        return base
    value = Decimal(str(computed["observed"]))
    lower = direction == "lower"
    exceeded = value < threshold if lower else value > threshold
    if exceeded:
        status = "di-bawah-batas" if lower else "melebihi"
    else:
        status = "normal"
    if exceeded and lower:
        impact = f"Nilai terbaru {value} di bawah batas {threshold} {spec['unit']}."
    elif exceeded:
        impact = f"Nilai terbaru {value} melebihi batas {threshold} {spec['unit']}."
    else:
        impact = f"Nilai terbaru {value} berada dalam batas {threshold} {spec['unit']}."
    base.update({"observed": str(value), "exceeded": exceeded, "status": status, "impact": impact})
    return base


def evaluate_param(indicator_code: str, param_key: str) -> dict:
    """Evaluasi satu parameter threshold, termasuk evaluator terhitung."""
    spec = get_supported(indicator_code, param_key)
    if spec is None:
        raise ValueError(f"Parameter '{param_key}' untuk indikator '{indicator_code}' tidak didukung.")
    evaluator = spec.get("evaluator", "level")
    if evaluator == "level":
        latest, _unit, period = latest_published_value(indicator_code)
        result = evaluate_observation(indicator_code, param_key, latest)
        result["latestPeriod"] = period
        result["sampleSize"] = None if latest is None else 1
        return result
    if evaluator == "fx_volatility":
        computed = compute_fx_volatility()
    elif evaluator == "fx_spread":
        computed = compute_fx_spread()
    elif evaluator == "deviation_30d":
        computed = compute_deviation_30d(indicator_code)
    else:
        raise ValueError(f"Evaluator '{evaluator}' tidak didukung.")
    result = _compare_computed(indicator_code, param_key, spec, computed)
    if evaluator in ("fx_volatility", "fx_spread"):
        rows = _published_rows("jisdor")
        result["latestPeriod"] = rows[-1].period_label if rows else None
    else:
        rows = _published_rows(indicator_code)
        result["latestPeriod"] = rows[-1].period_label if rows else None
    return result
