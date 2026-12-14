"""Qualification tiers for the Daily Match Picks market gate (policy v2).

The v1 formula qualified a market on hit rate and ROI alone. Two of the three
markets it qualified on 2026-12-14 rested on fewer than 30 settled picks, and
every market's day-cluster 95% lower bound was below zero. These tests pin the
tier boundaries and the fail-closed rule that keeps an unmeasured market from
wearing an established badge.

Run inside the backend container:
    python -m pytest tests/test_market_roi_daily.py -q
"""

from app.services.market_roi_daily import (
    HIT_RATE_THRESHOLD,
    MAX_DECIMAL_ODDS,
    MIN_BOOTSTRAP_LOWER_BOUND,
    MIN_DECIMAL_ODDS,
    MIN_ESTABLISHED_SAMPLE,
    MIN_EXPLORATORY_SAMPLE,
    MIN_Q_SCORE,
    POLICY_VERSION,
    ROI_THRESHOLD,
    incumbent_policy_label,
    market_status,
    method_description,
)


def test_policy_is_frozen():
    assert POLICY_VERSION == "qwant-market-roi-h45-r10-n150-boot-v1"
    assert HIT_RATE_THRESHOLD == 0.45
    assert ROI_THRESHOLD == 0.10
    assert MIN_Q_SCORE == 70
    assert MIN_DECIMAL_ODDS == 2.0
    assert MAX_DECIMAL_ODDS == 3.0
    assert MIN_ESTABLISHED_SAMPLE == 150
    assert MIN_EXPLORATORY_SAMPLE == 30
    assert MIN_BOOTSTRAP_LOWER_BOUND == 0.0


def test_a_large_sample_with_a_positive_lower_bound_is_established():
    assert market_status(200, 0.55, 0.18, 0.02) == "established"


def test_the_near_miss_market_is_exploratory_not_established():
    # over_2.5 on 2026-12-14: n=73, hit 56.16%, ROI +20.64%, lower bound -3.47%.
    # Strong on both headline gates, but short of the sample floor.
    assert market_status(73, 0.5616, 0.2064, -0.0347) == "exploratory"


def test_a_small_sample_never_qualifies_however_good_it_looks():
    # btts_yes on 2026-12-14: n=18, hit 61.11%, ROI +30.00%.
    assert market_status(18, 0.6111, 0.30, None) == "below"
    assert market_status(18, 0.6111, 0.30, 0.05) == "below"
    # Just under the exploratory floor, even with a clearly positive bound.
    assert market_status(29, 0.70, 0.40, 0.10) == "below"
    # Exactly on the floor is enough to be watched.
    assert market_status(30, 0.70, 0.40, None) == "exploratory"


def test_a_large_sample_that_misses_the_rate_gates_is_below():
    # btts_no on 2026-12-14: n=466, hit 42.49%, ROI -4.03%.
    assert market_status(466, 0.4249, -0.0403, -0.1343) == "below"
    # A positive lower bound cannot rescue a market failing hit rate or ROI.
    assert market_status(400, 0.44, 0.30, 0.05) == "below"
    assert market_status(400, 0.60, 0.10, 0.05) == "below"


def test_the_rate_gates_are_strict():
    assert market_status(200, HIT_RATE_THRESHOLD, 0.50, 0.10) == "below"
    assert market_status(200, 0.50, ROI_THRESHOLD, 0.10) == "below"
    assert market_status(200, HIT_RATE_THRESHOLD + 0.0001, ROI_THRESHOLD + 0.0001, 0.10) == "established"


def test_a_missing_lower_bound_fails_closed():
    # n=300 clears the sample floor and both rate gates; without a measurement
    # the market can be watched, never established.
    assert market_status(300, 0.60, 0.25, None) == "exploratory"
    # A bound sitting exactly on zero is not above zero.
    assert market_status(300, 0.60, 0.25, 0.0) == "exploratory"
    assert market_status(300, 0.60, 0.25, -0.0001) == "exploratory"


def test_method_text_matches_the_thresholds_it_describes():
    text = method_description()
    # v1's prose claimed hit rate above 50% and ROI above 30% while the code
    # used 45% and 10%; the text must be generated from the constants.
    assert "50%" not in text
    assert "30%" not in text
    assert "hit rate above 45%" in text
    assert "ROI above 10%" in text
    assert "at least 150 settled selections" in text
    assert "day-cluster 95% lower bound on ROI above 0%" in text
    assert "labelled exploratory" in text
    # The candidates rule is stated, not left to inference.
    assert "candidates come from established markets only" in text


def test_incumbent_label_names_the_gates_it_reports():
    label = incumbent_policy_label()
    assert label == "Incumbent formula: hit > 45%, ROI > 10%, no sample floor"
