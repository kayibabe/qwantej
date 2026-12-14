from types import SimpleNamespace

import pytest

from app.models import SelectionResult, TicketType
from app.services.daily_accumulator import (
    aggregated_leg_conflicts,
    aggregated_pricing_metrics,
    daily_accumulator_source_snapshots,
    merged_aggregated_legs,
    merged_source_selection_provenance,
    merged_source_selections,
    published_match_ids,
)


def selection(match_id: int, position: int, picked: str, *, market: str = "1x2", odds: float = 1.50):
    return SimpleNamespace(
        match_id=match_id,
        position=position,
        selection=picked,
        market=market,
        prediction_id=match_id * 10,
        odds_snapshot=odds,
        probability_snapshot=0.55,
        q_score_snapshot=72.0,
        edge_snapshot=0.06,
        result=SelectionResult.PENDING,
        match=SimpleNamespace(
            kickoff_at=SimpleNamespace(isoformat=lambda: "2026-12-13T15:30:00+00:00"),
            home_team=SimpleNamespace(name="Home"),
            away_team=SimpleNamespace(name="Away"),
            competition=SimpleNamespace(name="League"),
        ),
    )


def ledger_row(match_id: int, market: str, picked: str, *, odds=1.40, q_score=60.0, result="pending"):
    return {
        "pick_id": f"2026-12-13|{match_id}|{market}|{picked}",
        "match_id": match_id,
        "market": market,
        "selection": picked,
        "odds": odds,
        "kickoff_at": "2026-12-13T15:30:00+00:00",
        "home_team": "Home",
        "away_team": "Away",
        "competition": "League",
        "prediction_ids": [match_id * 10 + 1],
        "published_ticket_ids": [77],
        "q_score": q_score,
        "edge": 0.05,
        "model_probability": 0.5,
        "result": result,
    }


def ticket(ticket_type, *selections, ticket_id=1, version=1):
    return SimpleNamespace(
        ticket_type=ticket_type,
        selections=list(selections),
        id=ticket_id,
        version=version,
        model_version="0.3.0",
        publication_hash=f"hash-{ticket_id}-{version}",
        published_at=SimpleNamespace(isoformat=lambda: "2026-10-07T06:00:00+00:00"),
    )


def test_merge_is_union_and_conservative_wins_conflicts():
    conservative = ticket(
        TicketType.SAFE,
        selection(10, 1, "home_win"),
        selection(20, 2, "under_3.5"),
    )
    balanced = ticket(
        TicketType.BALANCED,
        selection(10, 1, "away_win"),
        selection(30, 2, "btts_yes"),
    )

    merged = merged_source_selections([balanced, conservative])

    assert [(row.match_id, row.selection) for row in merged] == [
        (10, "home_win"),
        (20, "under_3.5"),
        (30, "btts_yes"),
    ]


def test_merge_preserves_source_order_with_balanced_additions():
    merged = merged_source_selections(
        [
            ticket(TicketType.SAFE, selection(1, 2, "home_win")),
            ticket(
                TicketType.BALANCED,
                selection(2, 2, "draw"),
                selection(3, 1, "away_win"),
            ),
        ]
    )

    assert [row.match_id for row in merged] == [1, 3, 2]


def test_merge_records_source_and_conservative_conflict_priority():
    conservative = ticket(TicketType.SAFE, selection(10, 1, "home_win"), ticket_id=46, version=2)
    balanced = ticket(TicketType.BALANCED, selection(10, 1, "away_win"), ticket_id=47, version=3)

    merged = merged_source_selection_provenance([balanced, conservative])

    assert [(row.match_id, source.id, source.ticket_type, source.version, conflict) for row, source, conflict in merged] == [
        (10, 46, TicketType.SAFE, 2, True),
    ]


def test_source_snapshots_change_when_a_source_ticket_is_republished():
    first = daily_accumulator_source_snapshots(
        {
            TicketType.SAFE: ticket(TicketType.SAFE, ticket_id=46, version=1),
            TicketType.BALANCED: ticket(TicketType.BALANCED, ticket_id=47, version=1),
        }
    )
    current = daily_accumulator_source_snapshots(
        {
            TicketType.SAFE: ticket(TicketType.SAFE, ticket_id=48, version=2),
            TicketType.BALANCED: ticket(TicketType.BALANCED, ticket_id=49, version=2),
        }
    )

    assert first != current
    assert first["safe"]["version"] == 1
    assert current["safe"]["version"] == 2


def test_aggregated_union_dedupes_and_conservative_wins():
    conservative = ticket(TicketType.SAFE, selection(10, 1, "home_win"), ticket_id=46)
    balanced = ticket(TicketType.BALANCED, selection(30, 1, "btts_yes"), ticket_id=47)
    ledger_rows = [
        # Match 10 duplicates a Conservative leg and must be dropped.
        ledger_row(10, "1x2", "home_win"),
        # Match 30 duplicates a Balanced leg and must be dropped.
        ledger_row(30, "btts", "btts_yes"),
        # Match 40 is a genuinely new ledger-only pick.
        ledger_row(40, "over_1.5", "over_1.5"),
    ]

    merged = merged_aggregated_legs(
        {TicketType.SAFE: conservative, TicketType.BALANCED: balanced}, ledger_rows
    )

    assert [(leg.match_id, leg.selection) for leg in merged] == [
        (10, "home_win"),
        (30, "btts_yes"),
        (40, "over_1.5"),
    ]
    assert merged[0].source_ticket_type == TicketType.SAFE.value
    assert merged[2].source_ticket_type == "ledger_pick"


def test_aggregated_ledger_rows_without_frozen_odds_are_skipped():
    conservative = ticket(TicketType.SAFE, selection(10, 1, "home_win"), ticket_id=46)

    merged = merged_aggregated_legs(
        {TicketType.SAFE: conservative},
        [ledger_row(20, "over_1.5", "over_1.5", odds=None)],
    )

    assert [leg.match_id for leg in merged] == [10]


def test_aggregated_conflicts_flag_matches_wanted_by_multiple_sources():
    conservative = ticket(TicketType.SAFE, selection(10, 1, "home_win"), ticket_id=46)
    balanced = ticket(TicketType.BALANCED, selection(10, 1, "away_win"), ticket_id=47)
    ledger_rows = [ledger_row(40, "over_1.5", "over_1.5")]

    conflicts = aggregated_leg_conflicts(
        {TicketType.SAFE: conservative, TicketType.BALANCED: balanced}, ledger_rows
    )

    assert conflicts == {10}


def test_aggregated_pricing_metrics_market_math():
    # Fair leg probabilities of 0.8 and 0.7 price a 6.97x-style market ticket:
    # joint chance is the product of the fair probabilities, no correlation
    # haircut, and EV = joint chance * combined odds - 1.
    legs = [
        SimpleNamespace(probability_snapshot=0.8, odds_snapshot=1.30),
        SimpleNamespace(probability_snapshot=0.7, odds_snapshot=1.50),
    ]

    metrics = aggregated_pricing_metrics(legs)

    assert metrics["combined_probability"] == pytest.approx(0.56)
    assert metrics["adjusted_probability"] == pytest.approx(0.56)
    assert metrics["correlation_penalty"] == 0.0
    assert metrics["expected_value"] == pytest.approx(0.56 * 1.95 - 1.0)


def test_aggregated_pricing_metrics_unavailable_without_leg_probabilities():
    legs = [
        SimpleNamespace(probability_snapshot=0.8, odds_snapshot=1.30),
        SimpleNamespace(probability_snapshot=None, odds_snapshot=1.50),
    ]

    metrics = aggregated_pricing_metrics(legs)

    assert metrics["adjusted_probability"] is None
    assert metrics["expected_value"] is None


def test_published_match_ids_recovers_matches_from_the_stored_identity():
    details = {
        "published_simulation": {
            "qualifies": True,
            "qualifying_combinations": ["double_chance_1x|0.3.0"],
            "pick_ids": [
                "2026-12-14|33791|double_chance_1x|double_chance_1x",
                "2026-12-14|34230|over_1.5|over_1.5",
            ],
        }
    }

    assert published_match_ids(details) == {33791, 34230}
    assert published_match_ids({}) == set()
    assert published_match_ids(None) == set()
    # A malformed stored entry must not break reading an existing row.
    assert published_match_ids({"published_simulation": {"pick_ids": ["", "nope"]}}) == set()
