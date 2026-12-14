"""Frozen policy for the daily QwantEj × market band table."""

from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from app.models import Match, Prediction, SelectionResult
from app.services import band_mix_daily as svc
from app.services.band_mix_daily import (
    MIN_BOOTSTRAP_LOWER_BOUND,
    MIN_HIT_RATE,
    MIN_ROI,
    MIN_SAMPLE,
    POLICY_VERSION,
    REVIEW_CELLS,
    _choose_one_per_match,
    _prospective_metrics,
    evaluate_band_mixes,
    lifecycle_transition,
    summarize_picks,
)
from app.services.performance import day_cluster_roi_lower_bound


def cell(q, m, n, wins, roi, bound=None):
    return {
        "qwantej_band": q,
        "market_band": m,
        "sample_size": n,
        "wins": wins,
        "losses": n - wins,
        "hit_rate": round(wins / n, 4),
        "roi": roi,
        "roi_lower_bound": bound,
    }


def test_policy_is_frozen():
    assert POLICY_VERSION == "qwant-market-h90-r350-n150-boot-v1"
    assert (MIN_HIT_RATE, MIN_ROI, MIN_SAMPLE) == (0.90, 0.035, 150)
    assert MIN_BOOTSTRAP_LOWER_BOUND == 0.0
    assert REVIEW_CELLS == frozenset({("<50", "90-95")})


def test_lifecycle_transitions_are_explicit_and_directional():
    assert lifecycle_transition(None, "active") == "promoted"
    assert lifecycle_transition(None, "inactive") == "initial_inactive"
    assert lifecycle_transition(None, "review") == "flagged_review"
    assert lifecycle_transition("active", "active") == "unchanged"
    assert lifecycle_transition("active", "inactive") == "demoted"
    assert lifecycle_transition("inactive", "active") == "promoted"
    assert lifecycle_transition("active", "review") == "flagged_review"
    assert lifecycle_transition("review", "active") == "promoted"


def test_thresholds_gate_all_four_dimensions():
    matrix = [
        cell("85-90", "95-100", 470, 451, 0.0385, 0.004),  # active
        cell("80-85", "95-100", 270, 257, 0.0585, 0.011),  # active
        cell("85-90", "90-95", 220, 188, -0.0481, None),   # hit rate fail
        cell("95-100", "70-75", 3, 3, 0.4267, None),       # sample fail
        cell("60-65", "70-75", 200, 182, 0.02, None),      # roi fail
        cell("75-80", "85-90", 300, 276, 0.04, -0.005),    # bootstrap fail
        cell("<50", "90-95", 200, 190, 0.0430, 0.005),     # qualifies, held in review
    ]
    result = evaluate_band_mixes(matrix, matrix)
    by_key = {
        (row["qwantej_band"], row["market_band"]): row
        for row in result["monitored"]
    }
    assert {row["qwantej_band"] for row in result["watchlist"]} == {"85-90", "80-85"}
    assert by_key[("85-90", "90-95")]["reason"] == "HIT_RATE_BELOW_THRESHOLD"
    assert by_key[("95-100", "70-75")]["reason"] == "INSUFFICIENT_SAMPLE"
    assert by_key[("60-65", "70-75")]["reason"] == "ROI_BELOW_THRESHOLD"
    assert by_key[("75-80", "85-90")]["reason"] == "BOOTSTRAP_LOWER_BOUND_NOT_ABOVE_ZERO"
    assert by_key[("75-80", "85-90")]["active"] is False
    assert by_key[("<50", "90-95")]["status"] == "review"
    assert by_key[("<50", "90-95")]["reason"] == "REVIEW_REQUIRED"
    assert by_key[("<50", "90-95")]["active"] is False
    assert len(result["review_cells"]) == 1


def test_a_cell_without_a_bootstrap_measurement_fails_closed():
    # Scans captured before the bootstrap existed carry no roi_lower_bound key.
    legacy = {
        key: value
        for key, value in cell("85-90", "95-100", 470, 451, 0.0385, 0.004).items()
        if key != "roi_lower_bound"
    }
    row = evaluate_band_mixes([legacy])["monitored"][0]
    assert row["roi_lower_bound"] is None
    assert row["active"] is False
    assert row["reason"] == "BOOTSTRAP_LOWER_BOUND_NOT_ABOVE_ZERO"


def test_review_cell_is_reviewed_even_when_it_fails_a_gate():
    matrix = [cell("<50", "90-95", 200, 160, 0.01)]
    row = evaluate_band_mixes(matrix)["monitored"][0]
    assert row["status"] == "review"
    assert row["reason"] == "HIT_RATE_BELOW_THRESHOLD"
    assert row["active"] is False


def test_recent_window_is_diagnostic_only():
    matrix = [cell("85-90", "95-100", 470, 446, 0.0385, 0.004)]
    recent = [cell("85-90", "95-100", 9, 8, -0.20)]
    row = evaluate_band_mixes(matrix, recent)["monitored"][0]
    assert row["active"] is True
    assert row["recent_sample_size"] == 9
    assert row["recent_roi"] == -0.20


def _prediction(odds: float, kickoff: datetime) -> Prediction:
    prediction = Prediction(source_decimal_odds=odds)
    prediction.match = Match(kickoff_at=kickoff)
    return prediction


def _matchday(odds: float, day: int, outcomes: list[SelectionResult]):
    return [
        (_prediction(odds, datetime(2026, 11, day, 12, tzinfo=timezone.utc)), outcome)
        for outcome in outcomes
    ]


def test_day_cluster_bootstrap_needs_two_matchdays():
    assert day_cluster_roi_lower_bound([]) is None
    assert day_cluster_roi_lower_bound(
        _matchday(1.5, 1, [SelectionResult.WON, SelectionResult.LOST])
    ) is None


def test_day_cluster_bootstrap_is_deterministic():
    items = _matchday(1.5, 1, [SelectionResult.WON, SelectionResult.LOST]) + _matchday(
        1.5, 8, [SelectionResult.WON, SelectionResult.LOST]
    )
    assert day_cluster_roi_lower_bound(items) == day_cluster_roi_lower_bound(items)


def test_day_cluster_bootstrap_resamples_matchdays_not_picks():
    # Ten winning picks on one matchday, one losing pick on another. The cell
    # ROI is positive and a pick-level bootstrap would clear zero (only about
    # 1% of its resamples land at or below zero), but resampling whole
    # matchdays can draw the losing day twice. Clustering is what removes that
    # false confidence, so the lower bound must not clear zero.
    point_estimate = (10 * (1.5 - 1.0) - 1.0) / 11
    items = _matchday(1.5, 1, [SelectionResult.WON] * 10) + _matchday(
        1.5, 8, [SelectionResult.LOST]
    )
    assert point_estimate > 0.0
    assert day_cluster_roi_lower_bound(items) <= 0.0


def test_day_cluster_bootstrap_is_positive_when_every_matchday_wins():
    items = _matchday(1.5, 1, [SelectionResult.WON] * 3) + _matchday(
        1.5, 8, [SelectionResult.WON] * 3
    )
    assert day_cluster_roi_lower_bound(items) > 0.0


def test_one_selection_per_match_prefers_established_larger_sample():
    base = {"prediction_id": 1, "match_id": 10}
    candidates = [
        (
            {**base, "prediction_id": 2},
            {"status": "review", "sample_size": 100, "roi": 0.5},
        ),
        (
            {**base, "prediction_id": 3},
            {"status": "active", "sample_size": 27, "roi": 0.05},
        ),
    ]
    assert _choose_one_per_match(candidates)[0]["prediction_id"] == 3


def test_summarize_picks_uses_flat_one_unit_stakes():
    rows = [
        {"odds": 1.06, "result": "won", "match_id": 1},
        {"odds": 1.05, "result": "lost", "match_id": 2},
        {"odds": 1.04, "result": None, "match_id": 3},
        {"odds": 1.04, "result": "void", "match_id": 4},
    ]
    summary = summarize_picks(rows)
    assert summary["settled"] == 2
    assert summary["wins"] == 1
    assert summary["pending"] == 1
    assert summary["voids"] == 1
    assert summary["profit_loss"] == -0.94
    assert summary["roi"] == -0.47


def test_prospective_metrics_tracks_drawdown_and_streaks():
    rows = [
        {"odds": 1.05, "result": "won"},
        {"odds": 1.05, "result": "lost"},
        {"odds": 1.05, "result": "lost"},
        {"odds": 1.05, "result": "won"},
    ]
    metrics = _prospective_metrics(rows)
    assert metrics["settled"] == 4
    assert metrics["net_pnl_units"] == pytest.approx(-1.9)
    assert metrics["longest_losing_streak"] == 2
    assert metrics["max_drawdown_units"] == pytest.approx(2.0)


def monitored_cell(q, m, n, wins, roi, status="active", reason=None):
    return {
        **cell(q, m, n, wins, roi),
        "status": status,
        "active": status == "active",
        "reason": reason,
    }


@pytest.mark.asyncio
async def test_missing_lifecycle_keys_compares_band_pairs_not_string_keys():
    class Result:
        def all(self):
            return [("85-90", "95-100")]

    class Db:
        async def execute(self, query):
            return Result()

    monitored = [
        monitored_cell("85-90", "95-100", 47, 46, 0.04),
        monitored_cell("80-85", "95-100", 27, 27, 0.05),
    ]
    missing = await svc._missing_lifecycle_keys(
        Db(), date(2026, 11, 26), monitored
    )
    assert missing == {"80-85|95-100"}


@pytest.mark.asyncio
async def test_partial_day_repair_does_not_invent_missing_history_events():
    target = date(2026, 11, 26)
    observed = monitored_cell("85-90", "95-100", 47, 46, 0.04)
    state_a = SimpleNamespace(
        qwantej_band="85-90", market_band="95-100", status="inactive",
        first_promoted_at=None, last_evaluated_at=None, last_evidence_through=None,
        last_sample_size=0, last_roi=None, last_reason=None,
    )
    state_b = SimpleNamespace(
        qwantej_band="<50", market_band="90-95", status="active",
        first_promoted_at=None, last_evaluated_at=None, last_evidence_through=None,
        last_sample_size=10, last_roi=0.04, last_reason=None,
    )

    class ScalarResult:
        def scalars(self):
            return self

        def all(self):
            return [state_a, state_b]

    class Db:
        def __init__(self):
            self.added = []

        async def execute(self, query):
            return ScalarResult()

        def add(self, value):
            self.added.append(value)

    db = Db()
    events = await svc.record_band_mix_lifecycle(
        db,
        target,
        target - timedelta(days=1),
        [observed],
        include_missing_states=False,
    )
    assert [(event["qwantej_band"], event["transition"]) for event in events] == [
        ("85-90", "promoted")
    ]
    assert not any(getattr(value, "reason", None) == "NO_HISTORY" for value in db.added)
    assert state_b.status == "active"


@pytest.mark.asyncio
async def test_existing_scan_repair_replays_frozen_manifest_once(monkeypatch):
    target = date(2026, 11, 26)
    monitored = monitored_cell("85-90", "95-100", 47, 46, 0.04)
    pick = {
        "prediction_id": 1,
        "match_id": 10,
        "qwantej_band": "85-90",
        "market_band": "95-100",
        "mix_roi": 0.04,
        "mix_sample_size": 47,
        "result": None,
    }
    payload = {"monitored": [monitored], "candidate_manifest": [pick]}
    scan = SimpleNamespace(
        target_date=target,
        evidence_through=target - timedelta(days=1),
        captured_at=datetime(2026, 11, 26, 4, 30, tzinfo=timezone.utc),
        capture_source="scheduled",
        payload=payload,
    )

    class ScanResult:
        def scalar_one_or_none(self):
            return scan

    class Db:
        def __init__(self):
            self.commits = 0

        async def execute(self, query):
            return ScanResult()

        async def commit(self):
            self.commits += 1

        async def rollback(self):
            raise AssertionError("a frozen repair should not conflict")

    inserted = set()
    ledger_calls = []
    record_calls = []
    missing_calls = 0

    async def fake_candidates(*args, **kwargs):
        raise AssertionError("repair must replay the manifest, not recompute picks")

    async def fake_ledger(db, day, rows):
        ledger_calls.append(list(rows))
        for row in rows:
            inserted.add(row["prediction_id"])
        return 0

    async def fake_missing(db, day, rows):
        nonlocal missing_calls
        missing_calls += 1
        return {"85-90|95-100"} if missing_calls == 1 else set()

    async def fake_record(db, day, evidence, rows, *, include_missing_states=True):
        record_calls.append((list(rows), include_missing_states))
        return []

    monkeypatch.setattr(svc, "cat_today", lambda: target)
    monkeypatch.setattr(svc, "band_mix_candidates", fake_candidates)
    monkeypatch.setattr(svc, "ensure_band_mix_daily_ledger", fake_ledger)
    monkeypatch.setattr(svc, "_missing_lifecycle_keys", fake_missing)
    monkeypatch.setattr(svc, "record_band_mix_lifecycle", fake_record)

    db = Db()
    first = await svc.get_or_capture_scan(db, target)
    second = await svc.get_or_capture_scan(db, target)

    assert first["capture_source"] == "scheduled"
    assert second["capture_source"] == "scheduled"
    assert ledger_calls == [[pick], [pick]]
    assert record_calls == [([monitored], False)]
    assert db.commits == 2
    assert inserted == {1}


@pytest.mark.asyncio
async def test_initial_capture_attaches_manifest_before_scan_is_pending(monkeypatch):
    target = date(2026, 11, 26)
    evidence = target - timedelta(days=1)
    monitored = monitored_cell("85-90", "95-100", 47, 46, 0.04)
    candidate = {
        "prediction_id": 1,
        "match_id": 10,
        "home_team": "Home",
        "away_team": "Away",
        "competition": "League",
        "kickoff_at": "2026-11-26T12:00:00+00:00",
        "market": "over_2.5",
        "selection": "over 2.5",
        "model_probability": 0.9,
        "market_probability": 0.91,
        "odds": 1.06,
        "edge": 0.01,
        "q_score": 80,
        "q_grade": "A",
        "qwantej_band": "85-90",
        "market_band": "95-100",
        "mix_rank": 1,
        "mix_sample_size": 47,
        "mix_hit_rate": 0.98,
        "mix_roi": 0.04,
        "pre_kickoff_quote": True,
    }

    async def fake_compute(db, day):
        return evidence, {"monitored": [monitored], "watchlist": [monitored]}

    async def fake_candidates(*args, **kwargs):
        return [candidate]

    async def fake_events(*args, **kwargs):
        return []

    async def fake_ledger(*args, **kwargs):
        return 1

    class Db:
        def __init__(self):
            self.added = []
            self.commits = 0

        async def execute(self, query):
            return SimpleNamespace(scalar_one_or_none=lambda: None)

        def add(self, value):
            self.added.append(value)
            if isinstance(value, svc.BandMixScan):
                assert value.payload["candidate_manifest_version"] == 1
                assert [row["prediction_id"] for row in value.payload["candidate_manifest"]] == [1]

        async def commit(self):
            self.commits += 1

        async def rollback(self):
            raise AssertionError("fresh capture should not conflict")

    monkeypatch.setattr(svc, "cat_today", lambda: target)
    monkeypatch.setattr(svc, "_compute_scan_payload", fake_compute)
    monkeypatch.setattr(svc, "band_mix_candidates", fake_candidates)
    monkeypatch.setattr(svc, "record_band_mix_lifecycle", fake_events)
    monkeypatch.setattr(svc, "ensure_band_mix_daily_ledger", fake_ledger)

    db = Db()
    result = await svc.get_or_capture_scan(db, target)
    assert db.commits == 1
    assert result["candidate_manifest"][0]["prediction_id"] == 1


def test_lifecycle_route_advertises_the_bootstrap_gate(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api.security import require_research_access
    from app.api.v1 import performance as performance_api
    from app.api.v1.performance import router
    from app.database import get_db

    async def fake_history(db, date_from=None, date_to=None):
        return []

    async def fake_states(db):
        return []

    monkeypatch.setattr(
        performance_api.band_mix_daily_service, "band_mix_lifecycle_history", fake_history
    )
    monkeypatch.setattr(
        performance_api.band_mix_daily_service, "current_band_mix_states", fake_states
    )

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[require_research_access] = lambda: None
    app.dependency_overrides[get_db] = lambda: object()
    response = TestClient(app).get("/performance/band-mix-daily/lifecycle")

    assert response.status_code == 200
    body = response.json()
    assert body["policy_version"] == POLICY_VERSION
    thresholds = body["thresholds"]
    assert thresholds["min_sample"] == MIN_SAMPLE
    assert thresholds["min_bootstrap_roi_lower_bound"] == MIN_BOOTSTRAP_LOWER_BOUND
    assert thresholds["bootstrap_cluster"] == "cat_calendar_day"


def test_band_mix_daily_route_uses_the_service_module(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api.security import require_research_access
    from app.api.v1 import performance as performance_api
    from app.api.v1.performance import router
    from app.database import get_db

    monitored = monitored_cell("85-90", "95-100", 47, 46, 0.04)
    scan = {
        "target_date": "2026-11-26",
        "evidence_through": "2026-11-25",
        "captured_at": "2026-11-26T04:30:00+00:00",
        "capture_source": "scheduled",
        "policy_version": POLICY_VERSION,
        "provisional": False,
        "reconstructed": False,
        "all_cells": 1,
        "monitored": [monitored],
        "watchlist": [monitored],
        "review_cells": [],
        "lifecycle_events": [],
    }

    async def fake_scan(db, target):
        return scan

    async def fake_rows(db, target):
        return [{"prediction_id": 1, "match_id": 10, "odds": 1.06, "result": "won"}]

    monkeypatch.setattr(
        performance_api.band_mix_daily_service, "get_or_capture_scan", fake_scan
    )
    monkeypatch.setattr(
        performance_api.band_mix_daily_service, "band_mix_ledger_rows", fake_rows
    )

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[require_research_access] = lambda: None
    app.dependency_overrides[get_db] = lambda: object()
    response = TestClient(app).get("/performance/band-mix-daily?date=2026-11-26")

    assert response.status_code == 200
    body = response.json()
    assert body["scan"]["policy_version"] == POLICY_VERSION
    assert body["active_cells"][0]["qwantej_band"] == "85-90"
    assert body["summary"]["picks"] == 1
    assert body["summary"]["wins"] == 1
