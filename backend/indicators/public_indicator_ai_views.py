"""Public request/status and staff-only review endpoints for indicator AI."""
import json
import re

from django.core.exceptions import PermissionDenied, RequestDataTooBig
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_POST

from indicators.models import PublicIndicatorAIRequest
from indicators.ai_narrative_provider import strict_json
from indicators.public_indicator_ai import (PublicIndicatorAIError, admin_item, create_request,
    review_request, serialize_public)
from indicators.indicator_overview import overview_context


def _json(data, status=200):
    response=JsonResponse(data,status=status)
    response.content=response.content.replace(b'<',b'\\u003c').replace(b'>',b'\\u003e').replace(b'&',b'\\u0026')
    response['Cache-Control']='no-store'
    response['X-Content-Type-Options']='nosniff'
    return response


def _body(request, fields):
    try:
        length=request.META.get('CONTENT_LENGTH','')
        if request.content_type!='application/json' or not length.isdigit() or int(length)>4096:
            raise ValueError
        raw=request.body
        if len(raw)>4096:
            raise ValueError
        data=strict_json(raw.decode('utf-8'))
        if type(data) is not dict or set(data)!=fields:
            raise ValueError
        return data
    except (ValueError,TypeError,UnicodeError,RequestDataTooBig):
        raise PublicIndicatorAIError('invalid_request') from None


def _staff(request):
    user=request.user
    return bool(user.is_authenticated and user.is_active and user.is_staff and user.has_perm('indicators.review_publicindicatorairequest'))


@require_POST
def public_request(request):
    try:
        body=_body(request,{'requestKey','indicatorCode','binding'})
        row,created=create_request(body['requestKey'],body['indicatorCode'],body['binding'])
        return _json({'request':serialize_public(row)},202 if created else 200)
    except PublicIndicatorAIError as error:
        return _json({'code':error.code},error.status)


@require_GET
def public_result(request,request_key):
    row=PublicIndicatorAIRequest.objects.filter(request_key=request_key).first()
    if row is None:
        return _json({'code':'not_found'},404)
    return _json({'request':serialize_public(row)})


@require_GET
def public_overview_context(request):
    try:
        return _json(overview_context())
    except PublicIndicatorAIError as error:
        return _json({'code':error.code},error.status)


@require_GET
def admin_queue(request):
    if not _staff(request):
        return _json({'code':'forbidden'},403)
    rows=PublicIndicatorAIRequest.objects.filter(status__in=('ready','approved')).order_by('-id')[:100]
    items=[admin_item(row) for row in rows]
    return _json({'items':[item for item in items if item['current']]})


@require_GET
def admin_detail(request,request_id):
    if not _staff(request):
        return _json({'code':'forbidden'},403)
    row=PublicIndicatorAIRequest.objects.filter(pk=request_id).first()
    if row is None:
        return _json({'code':'not_found'},404)
    latest=row.reviews.order_by('-reviewed_at','-pk').first()
    audit=None if latest is None else {'decision':latest.decision,'contentDigest':latest.content_digest,
        'resultDigest':latest.result_digest,'notes':latest.notes,'reviewedAt':latest.reviewed_at.isoformat(),
        'expertReview':{'expertName':latest.expert_name,'reviewedOn':latest.expert_reviewed_on.isoformat(),
            'recordedAt':latest.reviewed_at.isoformat(),'contentDigest':latest.content_digest,'resultDigest':latest.result_digest} if latest.expert_name else None}
    item=admin_item(row)
    item.update(current=item['status']!='stale',review=audit)
    return _json(item)


@require_POST
def admin_review(request,request_id):
    if not _staff(request):
        return _json({'code':'forbidden'},403)
    try:
        body=_body(request,{'contentDigest','decision','notes','expertReview'})
        row=review_request(request.user,request_id,content_digest=body['contentDigest'],decision=body['decision'],
            notes=body['notes'],expert_review=body['expertReview'])
        return _json({'id':row.pk,'status':row.status,'resultDigest':row.result_digest,'contentDigest':row.content_digest})
    except PermissionDenied:
        return _json({'code':'forbidden'},403)
    except PublicIndicatorAIError as error:
        return _json({'code':error.code},error.status)
