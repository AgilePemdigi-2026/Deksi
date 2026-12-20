"""Endpoint read-only konfigurasi sistem: guardrail AI dan formula inti."""
from django.conf import settings
from django.views.decorators.http import require_GET

from indicators import ai_narrative_policy, economic_engine
from indicators.source_admin_views import _require_staff
from indicators.views import json_success

GUARDRAILS = [
    {
        "key": "structured_facts",
        "label": "Fakta Terstruktur",
        "description": (
            "AI memakai fakta dan indikator yang telah divalidasi; "
            "tidak mengarang nilai atau kondisi ekonomi."
        ),
        "enforced": True,
        "source": "ai_narrative_policy",
    },
    {
        "key": "official_engine_reference",
        "label": "Rujukan Engine Resmi",
        "description": (
            "Interpretasi mengacu pada hasil Economic Engine dan Diagnostic Engine, "
            "bukan sumber tidak terverifikasi."
        ),
        "enforced": True,
        "source": "ai_narrative_policy",
    },
    {
        "key": "indicator_integrity",
        "label": "Integritas Nilai Indikator",
        "description": "AI tidak boleh menghasilkan atau mengubah nilai indikator ekonomi.",
        "enforced": True,
        "source": "ai_narrative_policy",
    },
    {
        "key": "source_corpus_boundary",
        "label": "Batas Korpus Sumber",
        "description": "Referensi dibatasi pada sumber data yang telah ditentukan.",
        "enforced": True,
        "source": "ai_narrative_policy",
    },
    {
        "key": "source_trace",
        "label": "Keterlacakan Analisis",
        "description": "Penjelasan AI dapat ditelusuri ke sumber data atau indikator yang digunakan.",
        "enforced": True,
        "source": "ai_narrative_policy",
    },
]


@require_GET
def guardrails(request):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    return json_success({
        "guardrails": [dict(item) for item in GUARDRAILS],
        "promptVersion": ai_narrative_policy.PROMPT_VERSION,
        "validatorVersion": ai_narrative_policy.VALIDATOR_VERSION,
        "aiEnabled": bool(getattr(settings, "DEKSI_AI_NARRATIVES_ENABLED", False)),
    })


@require_GET
def economic_engine_info(request):
    denied = _require_staff(request)
    if denied is not None:
        return denied
    metrics = []
    for metric_id, (numerator, name) in economic_engine.METRICS.items():
        metrics.append({
            "id": metric_id,
            "name": name,
            "formula": f"{numerator} / pdb_nominal * 100",
            "formulaVersion": "2",
            "unit": "%",
        })
    return json_success({
        "schemaVersion": economic_engine.SCHEMA_VERSION,
        "methodVersion": economic_engine.METHOD_VERSION,
        "locked": True,
        "metrics": metrics,
        "note": (
            "Formula inti Economic Engine dikelola sebagai bagian sistem dan "
            "tidak dapat diubah dari konfigurasi operasional."
        ),
    })
