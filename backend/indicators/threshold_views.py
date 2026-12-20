"""Feature 24: API konfigurasi threshold diagnostik (staff only)."""
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from indicators.diagnostic_engine import evaluate_param, latest_published_value
from indicators.models import Indicator
from indicators.source_admin_views import _parse_json_body, _require_staff
from indicators.threshold_model import DiagnosticThreshold, DiagnosticThresholdAudit
from indicators.threshold_registry import SUPPORTED_THRESHOLDS, all_supported, get_supported
from indicators.views import json_error, json_success


class _VersionConflictError(Exception):
    pass


def _serialize_row(code: str, spec: dict, row: DiagnosticThreshold | None, latest_value=None) -> dict:
    value = row.value if row else spec["default_value"]
    return {
        "indicatorCode": code,
        "indicatorName": spec.get("indicatorName") or code,
        "category": spec["category"],
        "paramKey": spec["param_key"],
        "label": spec["label"],
        "value": str(value),
        "unit": spec["unit"],
        "minAllowed": str(spec["min_allowed"]),
        "maxAllowed": str(spec["max_allowed"]),
        "description": spec["description"],
        "direction": spec.get("direction", "upper"),
        "evaluator": spec.get("evaluator", "level"),
        "pairedKey": spec.get("paired_key"),
        "minSamples": spec.get("min_samples"),
        "status": row.status if row else "active",
        "configured": row is not None,
        "version": row.version if row else 0,
        "updatedAt": row.updated_at.isoformat() if row and row.updated_at else None,
        "updatedBy": row.updated_by.get_username() if row and row.updated_by else None,
        "latestValue": str(latest_value) if latest_value is not None else None,
    }


def _resolve_indicator_name(code: str) -> str:
    indicator = Indicator.objects.filter(code=code).first()
    if indicator is not None:
        return indicator.name
    names = {"pdb": "PDB", "inflasi": "Inflasi", "fiskal": "Fiskal",
             "investasi": "Investasi", "birate": "BI-Rate", "tpt": "Pengangguran",
             "jisdor": "Kurs Referensi (JISDOR)"}
    return names.get(code, code)


def _validate_payload(code: str, spec: dict, data: dict) -> tuple[Decimal, str | None]:
    if "value" not in data:
        return Decimal("0"), "Field 'value' wajib diisi."
    raw = data["value"]
    try:
        value = Decimal(str(raw).strip())
    except (InvalidOperation, ValueError, AttributeError):
        return Decimal("0"), "Nilai threshold harus berupa angka."
    if not value.is_finite():
        return Decimal("0"), "Nilai threshold harus berupa angka."
    unit = str(data.get("unit", spec["unit"])).strip()
    if unit != spec["unit"]:
        return Decimal("0"), f"Satuan harus '{spec['unit']}' sesuai definisi parameter."
    if value < spec["min_allowed"] or value > spec["max_allowed"]:
        return Decimal("0"), (
            f"Nilai batas tidak valid. Nilai threshold berada di luar rentang yang diperbolehkan "
            f"({spec['min_allowed']}-{spec['max_allowed']} {spec['unit']}). "
            f"Periksa kembali nilai dan satuan yang digunakan."
        )
    _ = code
    return value, None


def _prepare_item(item: dict) -> tuple[dict | None, str | None]:
    if not isinstance(item, dict):
        return None, "Item konfigurasi harus berupa objek."
    code = str(item.get("indicatorCode", "")).strip()
    param = str(item.get("paramKey", "")).strip()
    if not code or not param:
        return None, "indicatorCode dan paramKey wajib diisi."
    spec = get_supported(code, param)
    if spec is None:
        if code not in SUPPORTED_THRESHOLDS:
            return None, f"Indikator '{code}' tidak terdaftar atau tidak mendukung threshold."
        return None, f"Parameter '{param}' tidak didukung untuk indikator '{code}'."
    indicator = Indicator.objects.filter(code=code).first()
    if indicator is None:
        return None, f"Indikator '{code}' tidak terdaftar di database."
    value, problem = _validate_payload(code, spec, item)
    if problem:
        return None, problem
    status = str(item.get("status", "active")).strip() or "active"
    if status not in ("active", "inactive"):
        return None, "Field 'status' harus 'active' atau 'inactive'."
    expected_version = item.get("expectedVersion", 0)
    if expected_version is None:
        expected_version = 0
    if isinstance(expected_version, bool) or not isinstance(expected_version, int) or expected_version < 0:
        return None, "Field 'expectedVersion' harus bilangan bulat >= 0."
    reason = str(item.get("reason", ""))[:500]
    return {
        "code": code, "param": param, "spec": spec, "indicator": indicator,
        "value": value, "status": status, "expectedVersion": expected_version,
        "reason": reason,
    }, None


def _validate_batch(items) -> tuple[list[dict], list[dict], dict]:
    if not isinstance(items, list) or not items:
        raise ValueError("Field 'items' harus list tidak kosong.")
    prepared = []
    results = []
    for item in items:
        prepared_item, error = _prepare_item(item)
        base = {
            "indicatorCode": str(item.get("indicatorCode", "")).strip() if isinstance(item, dict) else "",
            "paramKey": str(item.get("paramKey", "")).strip() if isinstance(item, dict) else "",
        }
        if error:
            results.append({**base, "ok": False, "error": error})
        else:
            prepared.append(prepared_item)
            results.append({**base, "ok": True, "error": None})
    invalid = sum(1 for r in results if not r["ok"])
    summary = {"total": len(results), "validCount": len(results) - invalid, "invalidCount": invalid}
    return prepared, results, summary


def _save_row(prepared_item: dict, user, *, expected_version: int | None = None) -> tuple[DiagnosticThreshold, dict]:
    code, param = prepared_item["code"], prepared_item["param"]
    spec, indicator = prepared_item["spec"], prepared_item["indicator"]
    row = DiagnosticThreshold.objects.select_for_update().filter(
        indicator_code=code, param_key=param).first()
    if expected_version is not None:
        current_version = row.version if row is not None else 0
        if current_version != expected_version:
            raise _VersionConflictError
    serialized_spec = dict(spec, indicatorName=indicator.name)
    old = _serialize_row(code, serialized_spec, row)
    if row is None:
        row = DiagnosticThreshold.objects.create(
            indicator_code=code, param_key=param, value=prepared_item["value"],
            unit=spec["unit"], min_allowed=spec["min_allowed"],
            max_allowed=spec["max_allowed"], status=prepared_item["status"],
            version=1, updated_by=user,
        )
    else:
        row.value = prepared_item["value"]
        row.unit = spec["unit"]
        row.min_allowed = spec["min_allowed"]
        row.max_allowed = spec["max_allowed"]
        row.status = prepared_item["status"]
        row.version += 1
        row.updated_by = user
        row.save()
    new = _serialize_row(code, serialized_spec, row)
    DiagnosticThresholdAudit.objects.create(
        indicator_code=code, param_key=param, old_value=old, new_value=new,
        actor=user, reason=prepared_item["reason"],
    )
    return row, new


@require_GET
def threshold_list(request):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    rows = {(r.indicator_code, r.param_key): r for r in DiagnosticThreshold.objects.all()}
    items = []
    for code in sorted(SUPPORTED_THRESHOLDS):
        for spec in SUPPORTED_THRESHOLDS[code]:
            enriched = dict(spec, indicatorName=_resolve_indicator_name(code))
            latest, _, _ = latest_published_value(code)
            serialized = _serialize_row(code, enriched, rows.get((code, spec["param_key"])), latest)
            serialized["evaluation"] = evaluate_param(code, spec["param_key"])
            items.append(serialized)
    return json_success({"thresholds": items, "count": len(items)})


@require_GET
def threshold_supported(request):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    return json_success({"supported": all_supported()})


@require_GET
def threshold_detail(request, code: str, param: str):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    spec = get_supported(code, param)
    if spec is None:
        if code not in SUPPORTED_THRESHOLDS:
            return json_error(f"Indikator '{code}' tidak terdaftar atau tidak mendukung threshold.", status=404)
        return json_error(f"Parameter '{param}' tidak didukung untuk indikator '{code}'.", status=404)
    indicator = Indicator.objects.filter(code=code).first()
    if indicator is None:
        return json_error(f"Indikator '{code}' tidak terdaftar di database.", status=404)
    enriched = dict(spec, indicatorName=indicator.name)
    row = DiagnosticThreshold.objects.filter(indicator_code=code, param_key=param).first()
    latest, latest_unit, period = latest_published_value(code)
    item = _serialize_row(code, enriched, row, latest)
    evaluation = evaluate_param(code, param)
    return json_success({"threshold": item, "evaluation": evaluation,
                         "latestPeriod": evaluation.get("latestPeriod", period),
                         "latestUnit": latest_unit})


@require_http_methods(["PUT"])
def threshold_update(request, code: str, param: str):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    spec = get_supported(code, param)
    if spec is None:
        if code not in SUPPORTED_THRESHOLDS:
            return json_error(f"Indikator '{code}' tidak terdaftar atau tidak mendukung threshold.", status=404)
        return json_error(f"Parameter '{param}' tidak didukung untuk indikator '{code}'.", status=404)
    indicator = Indicator.objects.filter(code=code).first()
    if indicator is None:
        return json_error(f"Indikator '{code}' tidak terdaftar di database.", status=404)
    data, err = _parse_json_body(request)
    if err:
        return json_error(err, status=400)
    prepared_item, problem = _prepare_item({
        **data, "indicatorCode": code, "paramKey": param,
    })
    if problem:
        return json_error(problem, status=400)
    with transaction.atomic():
        _row, new = _save_row(prepared_item, request.user)
    evaluation = evaluate_param(code, param)
    return json_success({"threshold": new, "evaluation": evaluation,
                         "message": "Konfigurasi tersimpan"})


@require_GET
def threshold_history(request, code: str, param: str):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    if get_supported(code, param) is None:
        return json_error(f"Parameter '{param}' untuk indikator '{code}' tidak didukung.", status=404)
    rows = DiagnosticThresholdAudit.objects.filter(
        indicator_code=code, param_key=param).order_by("-created_at", "-id")[:50]
    return json_success({"history": [{
        "oldValue": r.old_value, "newValue": r.new_value,
        "actor": r.actor.get_username() if r.actor else None,
        "reason": r.reason, "createdAt": r.created_at.isoformat() if r.created_at else None,
    } for r in rows], "count": len(rows)})


@require_GET
def diagnostic_evaluate(request):
    """Bukti integrasi: Diagnostic Engine membaca threshold aktif + observasi terbaru."""
    denied = _require_staff(request)
    if denied is not None:
        return denied
    code = (request.GET.get("indicator") or request.GET.get("code") or "").strip()
    param = (request.GET.get("param") or "").strip()
    if not code:
        return json_error("Parameter 'indicator' wajib diisi.", status=400)
    if code not in SUPPORTED_THRESHOLDS:
        return json_error(f"Indikator '{code}' tidak terdaftar atau tidak mendukung threshold.", status=404)
    if not param:
        param = SUPPORTED_THRESHOLDS[code][0]["param_key"]
    spec = get_supported(code, param)
    if spec is None:
        return json_error(f"Parameter '{param}' tidak didukung untuk indikator '{code}'.", status=404)
    _latest, unit, _ = latest_published_value(code)
    result = evaluate_param(code, param)
    result["latestUnit"] = unit
    result.setdefault("latestPeriod", None)
    return json_success({"diagnostic": result})


@require_POST
def threshold_batch_validate(request):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    data, err = _parse_json_body(request)
    if err:
        return json_error(err, status=400)
    try:
        _, results, summary = _validate_batch(data.get("items"))
    except ValueError as exc:
        return json_error(str(exc), status=400)
    return json_success({
        "valid": summary["invalidCount"] == 0,
        "items": results,
        "summary": summary,
    })


@require_POST
def threshold_batch_commit(request):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    data, err = _parse_json_body(request)
    if err:
        return json_error(err, status=400)
    try:
        prepared, results, summary = _validate_batch(data.get("items"))
    except ValueError as exc:
        return json_error(str(exc), status=400)
    if summary["invalidCount"] > 0:
        response = JsonResponse({
            "error": "Konfigurasi tidak valid. Tidak ada perubahan yang disimpan.",
            "valid": False, "items": results, "summary": summary,
        }, status=400)
        response["Cache-Control"] = "no-store"
        return response
    updated = []
    touched = []
    try:
        with transaction.atomic():
            for item in prepared:
                _, new = _save_row(item, request.user, expected_version=item["expectedVersion"])
                updated.append(new)
                touched.append((item["code"], item["param"]))
    except _VersionConflictError:
        response = JsonResponse({
            "error": "Versi konfigurasi berubah. Muat ulang sebelum menyimpan.",
            "valid": False, "items": results,
        }, status=409)
        response["Cache-Control"] = "no-store"
        return response
    evaluations = [evaluate_param(code, param) for code, param in touched]
    return json_success({
        "valid": True, "items": results, "updated": updated,
        "evaluations": evaluations, "message": "Konfigurasi tersimpan",
    })
