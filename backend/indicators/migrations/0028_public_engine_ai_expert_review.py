from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        ('indicators', '0027_public_engine_ai'),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name='publicengineairequest', name='engine_ai_input_once',
        ),
        migrations.AddField(
            model_name='publicengineairequest', name='attempt',
            field=models.PositiveIntegerField(default=1),
        ),
        migrations.AddConstraint(
            model_name='publicengineairequest',
            constraint=models.UniqueConstraint(fields=('period_end', 'input_digest', 'attempt'), name='engine_ai_input_once'),
        ),
        migrations.AlterField(
            model_name='publicengineaireview',
            name='request',
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.PROTECT,
                related_name='reviews',
                to='indicators.publicengineairequest',
            ),
        ),
        migrations.AddField(
            model_name='publicengineaireview',
            name='expert_name',
            field=models.CharField(blank=True, default='', max_length=120),
        ),
        migrations.AddField(
            model_name='publicengineaireview',
            name='expert_reviewed_on',
            field=models.DateField(blank=True, null=True),
        ),
    ]
