"""Separate durable records for the six public indicator explanations."""
import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class PublicIndicatorAIRequest(models.Model):
    class Status(models.TextChoices):
        QUEUED = 'queued'
        RUNNING = 'running'
        READY = 'ready'
        FAILED = 'failed'
        UNKNOWN = 'unknown'
        APPROVED = 'approved'
        REJECTED = 'rejected'
        STALE = 'stale'

    request_key = models.UUIDField(unique=True)
    indicator_code = models.CharField(max_length=16)
    binding = models.JSONField()
    period = models.CharField(max_length=100)
    input_digest = models.CharField(max_length=64)
    result_digest = models.CharField(max_length=64)
    content_digest = models.CharField(max_length=64, blank=True, default='')
    snapshot = models.JSONField()
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.QUEUED)
    narrative = models.JSONField(null=True)
    error_code = models.CharField(max_length=40, blank=True, default='')
    claimed_at = models.DateTimeField(null=True)
    completed_at = models.DateTimeField(null=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        permissions = [('review_publicindicatorairequest', 'Review public indicator AI explanations')]
        constraints = [models.UniqueConstraint(fields=('indicator_code', 'input_digest'), name='indicator_ai_input_once')]
        indexes = [models.Index(fields=('status', 'id'), name='indicator_ai_status_id')]


class PublicIndicatorAIReview(models.Model):
    request = models.ForeignKey(PublicIndicatorAIRequest, on_delete=models.PROTECT, related_name='reviews')
    content_digest = models.CharField(max_length=64)
    result_digest = models.CharField(max_length=64)
    decision = models.CharField(max_length=10, choices=(('approved', 'approved'), ('rejected', 'rejected')))
    notes = models.CharField(max_length=500, blank=True, default='')
    reviewed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    expert_name = models.CharField(max_length=120, blank=True, default='')
    expert_reviewed_on = models.DateField(null=True, blank=True)
    reviewed_at = models.DateTimeField(default=timezone.now)
