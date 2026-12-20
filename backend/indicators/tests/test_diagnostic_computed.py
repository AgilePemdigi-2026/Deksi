"""Evaluator terhitung: volatilitas FX, spread harian, deviasi 30 hari."""
from datetime import date, timedelta
from decimal import Decimal

from indicators.diagnostic_engine import (
    compute_deviation_30d,
    compute_fx_spread,
    compute_fx_volatility,
    evaluate_param,
)
from indicators.models import Indicator, Observation
from indicators.tests.support import IndicatorCase
from indicators.threshold_model import DiagnosticThreshold


class ComputedDiagnosticTests(IndicatorCase):
    def setUp(self):
        super().setUp()
        self.jisdor = Indicator.objects.create(
            code="jisdor", name="Kurs Referensi (JISDOR)",
            category="Kebijakan Moneter", unit="Rp/USD",
        )
        self.today = date.today()

    def fx(self, days_ago: int, value: str):
        return self.observation(
            indicator=self.jisdor,
            observation_date=self.today - timedelta(days=days_ago),
            period_label=f"H-{days_ago}",
            frequency="daily", data_type="level",
            value=Decimal(value), unit="Rp/USD",
        )

    def test_fx_volatility_computed_from_two_latest_days(self):
        self.fx(1, "15000")
        self.fx(0, "15450")
        result = compute_fx_volatility()
        self.assertEqual(result["status"], "ok")
        self.assertEqual(Decimal(result["observed"]), Decimal("3"))
        self.assertEqual(result["unit"], "%")
        self.assertEqual(result["sampleSize"], 2)
        evaluation = evaluate_param("jisdor", "batas_volatilitas_harian")
        self.assertTrue(evaluation["exceeded"])
        self.assertEqual(evaluation["status"], "melebihi")

    def test_fx_spread_computed_and_threshold_used(self):
        self.fx(1, "15000")
        self.fx(0, "15450")
        result = compute_fx_spread()
        self.assertEqual(result["status"], "ok")
        self.assertEqual(Decimal(result["observed"]), Decimal("450"))
        self.assertEqual(result["unit"], "Rp/USD")
        self.assertFalse(evaluate_param("jisdor", "batas_spread_harian")["exceeded"])
        DiagnosticThreshold.objects.create(
            indicator_code="jisdor", param_key="batas_spread_harian",
            value=Decimal("400"), unit="Rp/USD", min_allowed=Decimal("0"),
            max_allowed=Decimal("100000"), updated_by=self.reviewer,
        )
        evaluation = evaluate_param("jisdor", "batas_spread_harian")
        self.assertTrue(evaluation["exceeded"])

    def test_fx_without_two_days_is_unavailable(self):
        self.fx(0, "15450")
        result = compute_fx_volatility()
        self.assertEqual(result["status"], "tidak-tersedia")
        self.assertEqual(evaluate_param("jisdor", "batas_volatilitas_harian")["status"], "tidak-tersedia")

    def test_fx_zero_previous_is_invalid(self):
        self.fx(1, "0")
        self.fx(0, "15450")
        result = compute_fx_volatility()
        self.assertEqual(result["status"], "tidak-valid")

    def test_deviation_30_days_relative_percent(self):
        self.observation(observation_date=self.today - timedelta(days=20),
                         period_label="H-20", value=Decimal("100"))
        self.observation(observation_date=self.today - timedelta(days=10),
                         period_label="H-10", value=Decimal("100"))
        self.observation(observation_date=self.today - timedelta(days=0),
                         period_label="H-0", value=Decimal("130"))
        result = compute_deviation_30d("inflasi")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["sampleSize"], 3)
        self.assertAlmostEqual(float(result["observed"]), 18.181818, places=4)
        evaluation = evaluate_param("inflasi", "batas_deviasi_30d")
        self.assertTrue(evaluation["exceeded"])
        self.assertEqual(evaluation["status"], "melebihi")

    def test_deviation_needs_minimum_samples(self):
        self.observation(observation_date=self.today, period_label="H-0", value=Decimal("100"))
        result = compute_deviation_30d("inflasi")
        self.assertEqual(result["status"], "tidak-cukup-data")
        self.assertEqual(evaluate_param("inflasi", "batas_deviasi_30d")["status"], "tidak-cukup-data")

    def test_deviation_zero_mean_is_invalid(self):
        self.observation(observation_date=self.today - timedelta(days=2),
                         period_label="H-2", value=Decimal("0"))
        self.observation(observation_date=self.today, period_label="H-0", value=Decimal("0"))
        result = compute_deviation_30d("inflasi")
        self.assertEqual(result["status"], "tidak-valid")

    def test_unpublished_or_unreviewed_ignored(self):
        self.observation(observation_date=self.today - timedelta(days=2),
                         period_label="DRAFT", value=Decimal("999999"),
                         validation_status=Observation.Status.PENDING)
        self.observation(observation_date=self.today - timedelta(days=1),
                         period_label="UNREVIEWED", value=Decimal("888888"),
                         reviewed_by=None, reviewed_at=None)
        self.observation(observation_date=self.today, period_label="H-0", value=Decimal("100"))
        result = compute_deviation_30d("inflasi")
        self.assertEqual(result["status"], "tidak-cukup-data")
        self.assertEqual(result["sampleSize"], 1)
