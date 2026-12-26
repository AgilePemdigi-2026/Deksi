from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion
import django.utils.timezone


class Migration(migrations.Migration):
    dependencies = [
        ('indicators', '0028_public_engine_ai_expert_review'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]
    operations = [
        migrations.CreateModel(
            name='PublicIndicatorAIRequest',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('request_key', models.UUIDField(unique=True)),
                ('indicator_code', models.CharField(max_length=16)),
                ('binding', models.JSONField()),
                ('period', models.CharField(max_length=100)),
                ('input_digest', models.CharField(max_length=64)),
                ('result_digest', models.CharField(max_length=64)),
                ('content_digest', models.CharField(blank=True, default='', max_length=64)),
                ('snapshot', models.JSONField()),
                ('status', models.CharField(choices=[('queued','Queued'),('running','Running'),('ready','Ready'),('failed','Failed'),('unknown','Unknown'),('approved','Approved'),('rejected','Rejected'),('stale','Stale')], default='queued', max_length=12)),
                ('narrative', models.JSONField(null=True)),
                ('error_code', models.CharField(blank=True, default='', max_length=40)),
                ('claimed_at', models.DateTimeField(null=True)),
                ('completed_at', models.DateTimeField(null=True)),
                ('created_at', models.DateTimeField(default=django.utils.timezone.now)),
            ],
            options={'permissions':[('review_publicindicatorairequest','Review public indicator AI explanations')]},
        ),
        migrations.CreateModel(
            name='PublicIndicatorAIReview',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('content_digest', models.CharField(max_length=64)),
                ('result_digest', models.CharField(max_length=64)),
                ('decision', models.CharField(choices=[('approved','approved'),('rejected','rejected')], max_length=10)),
                ('notes', models.CharField(blank=True, default='', max_length=500)),
                ('expert_name', models.CharField(blank=True, default='', max_length=120)),
                ('expert_reviewed_on', models.DateField(blank=True, null=True)),
                ('reviewed_at', models.DateTimeField(default=django.utils.timezone.now)),
                ('request', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='reviews', to='indicators.publicindicatorairequest')),
                ('reviewed_by', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
            ],
        ),
        migrations.AddConstraint(model_name='publicindicatorairequest', constraint=models.UniqueConstraint(fields=('indicator_code','input_digest'), name='indicator_ai_input_once')),
        migrations.AddIndex(model_name='publicindicatorairequest', index=models.Index(fields=['status','id'], name='indicator_ai_status_id')),
    ]
