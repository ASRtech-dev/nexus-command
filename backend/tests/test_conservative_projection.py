"""Conservative savings projection shared by Studio, reports and the executive briefing."""

from app.services.roi_engine import (
    PROJECTION_CAPTURE_RATE,
    compute_npv_3yr,
    conservative_projection_from,
)


def test_projection_halves_modeled_savings_and_keeps_full_costs():
    p = conservative_projection_from(100_000.0, 2_000.0, 20_000.0)
    assert PROJECTION_CAPTURE_RATE == 0.5
    assert p["capture_rate"] == 0.5
    assert p["annual_hard_savings"] == 50_000.0
    assert p["net_annual_savings"] == 48_000.0  # OPEX is not discounted
    assert p["implementation_cost"] == 20_000.0  # build cost is not discounted
    assert p["payback_months"] == 5.0  # 20,000 / (48,000 / 12)
    assert p["npv_3yr"] == compute_npv_3yr(48_000.0, 20_000.0)


def test_projection_without_positive_net_savings_has_no_payback():
    p = conservative_projection_from(3_000.0, 2_000.0, 10_000.0)
    assert p["net_annual_savings"] == -500.0
    assert p["payback_months"] is None
    assert p["npv_3yr"] < 0


def test_projection_clamps_negative_inputs_and_handles_zero_cost():
    p = conservative_projection_from(-5.0, -1.0, -3.0)
    assert p["annual_hard_savings"] == 0.0
    assert p["net_annual_savings"] == 0.0
    assert p["payback_months"] is None
    free = conservative_projection_from(1_000.0, 0.0, 0.0)
    assert free["payback_months"] == 0.0


def test_npv_matches_hand_calculation():
    # 10,000/1.1 + 10,000/1.21 + 10,000/1.331 - 20,000 = 4,868.52
    assert compute_npv_3yr(10_000.0, 20_000.0) == 4868.52


def test_stored_runs_without_projection_get_it_from_their_own_totals():
    from app.services.roi_engine import with_projection

    stored = {
        "summary": {
            "total_annual_hard_savings": 40_000.0,
            "annual_maintenance_opex": 1_000.0,
            "total_implementation_cost": 9_500.0,
        },
        "step_recommendations": [],
    }
    enriched = with_projection(stored)
    assert "projection" not in stored["summary"]  # input is not mutated
    assert enriched["summary"]["projection"] == conservative_projection_from(
        40_000.0, 1_000.0, 9_500.0
    )
    assert with_projection(enriched) is enriched
    assert with_projection({}) == {}
