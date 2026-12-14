"""Auto-placement of the Aggregated ticket: tracked like the published tiers."""

from datetime import date, datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.models import TicketType
from app.models.custom_accumulator import CustomAccumulatorStatus
from app.services import daily_accumulator
from app.services.daily_accumulator import AGGREGATED_STAKE, place_aggregated_row

NOW = datetime(2026, 12, 13, 16, 0, tzinfo=timezone.utc)


def draft_row(*, combined_odds: float = 6.9736) -> SimpleNamespace:
    return SimpleNamespace(
        status=CustomAccumulatorStatus.DRAFT,
        combined_odds=combined_odds,
        stake=None,
        placed_at=None,
        potential_return=None,
    )


def test_draft_aggregated_row_is_placed_with_flat_one_unit_stake():
    row = draft_row()

    assert place_aggregated_row(row, NOW) is True

    assert row.status is CustomAccumulatorStatus.PLACED
    assert row.stake == AGGREGATED_STAKE == 1.0
    assert row.placed_at == NOW
    # Return per unit equals the combined odds at a 1-unit stake.
    assert row.potential_return == 6.9736


def test_placed_aggregated_row_is_never_replaced():
    row = draft_row()
    place_aggregated_row(row, NOW)
    placed_at = row.placed_at
    row.combined_odds = 9.5

    assert place_aggregated_row(row, NOW) is False

    assert row.status is CustomAccumulatorStatus.PLACED
    assert row.placed_at == placed_at
    assert row.stake == 1.0


def test_settled_aggregated_row_is_never_touched():
    for status in (
        CustomAccumulatorStatus.WON,
        CustomAccumulatorStatus.LOST,
        CustomAccumulatorStatus.VOID,
    ):
        row = draft_row()
        row.status = status
        row.stake = 1.0

        assert place_aggregated_row(row, NOW) is False

        assert row.status is status
        assert row.placed_at is None
        assert row.potential_return is None


def test_placement_handles_missing_combined_odds():
    row = draft_row()
    row.combined_odds = None

    assert place_aggregated_row(row, NOW) is True

    assert row.status is CustomAccumulatorStatus.PLACED
    assert row.potential_return == 0.0


@pytest.mark.asyncio
async def test_watchdog_requeues_draft_aggregated_rows_until_placed(monkeypatch):
    """The self-heal path must also upgrade rows built as drafts pre-deploy."""
    sources = [_source_ticket(TicketType.SAFE, 46), _source_ticket(TicketType.BALANCED, 47)]
    monkeypatch.setattr(
        daily_accumulator,
        "get_latest_published_tickets",
        AsyncMock(return_value=sources),
    )
    monkeypatch.setattr(
        daily_accumulator,
        "published_simulation_rows",
        AsyncMock(return_value=([], {})),
    )
    snapshots = daily_accumulator.daily_accumulator_source_snapshots(
        {ticket.ticket_type: ticket for ticket in sources}
    )
    target = date(2026, 12, 14)
    daily_row = object()
    draft = SimpleNamespace(status=CustomAccumulatorStatus.DRAFT)
    current = SimpleNamespace(
        status=CustomAccumulatorStatus.PLACED,
        settlement_details={"source_ticket_snapshots": snapshots},
        legs=[],
    )

    db = SimpleNamespace(scalar=AsyncMock(side_effect=[daily_row, draft]))
    assert await daily_accumulator.daily_accumulator_merge_pending(db, target) is True

    db = SimpleNamespace(scalar=AsyncMock(side_effect=[daily_row, current]))
    assert await daily_accumulator.daily_accumulator_merge_pending(db, target) is False

    db = SimpleNamespace(scalar=AsyncMock(side_effect=[daily_row, None]))
    assert await daily_accumulator.daily_accumulator_merge_pending(db, target) is True


def _source_ticket(ticket_type, ticket_id: int, *, version: int = 1):
    return SimpleNamespace(
        ticket_type=ticket_type,
        id=ticket_id,
        version=version,
        model_version="0.3.0",
        publication_hash=f"hash-{ticket_id}-{version}",
        published_at=SimpleNamespace(isoformat=lambda: "2026-12-14T06:00:00+00:00"),
        selections=[],
    )


def _ledger_row(match_id: int, *, odds: float = 1.40) -> dict:
    return {
        "pick_id": f"2026-12-14|{match_id}|over_1.5|over_1.5",
        "match_id": match_id,
        "market": "over_1.5",
        "selection": "over_1.5",
        "odds": odds,
        "kickoff_at": "2026-12-14T18:00:00+00:00",
        "home_team": "Home",
        "away_team": "Away",
        "competition": "League",
        "prediction_ids": [match_id * 10 + 1],
        "published_ticket_ids": [77],
        "q_score": 60.0,
        "edge": 0.05,
        "model_probability": 0.5,
        "result": "pending",
    }


def _stored_leg(match_id: int, *, odds: float = 1.40):
    return SimpleNamespace(
        match_id=match_id,
        prediction_id=match_id * 10 + 1,
        market="over_1.5",
        selection="over_1.5",
        odds_snapshot=odds,
    )


async def _sources_changed(row, ledger_rows, monkeypatch):
    sources = [_source_ticket(TicketType.SAFE, 46), _source_ticket(TicketType.BALANCED, 47)]
    monkeypatch.setattr(
        daily_accumulator,
        "published_simulation_rows",
        AsyncMock(return_value=(ledger_rows, {})),
    )
    return await daily_accumulator.aggregated_row_sources_changed(
        SimpleNamespace(),
        row,
        date(2026, 12, 14),
        sources,
    )


def _placed_row(legs):
    sources = [_source_ticket(TicketType.SAFE, 46), _source_ticket(TicketType.BALANCED, 47)]
    return SimpleNamespace(
        status=CustomAccumulatorStatus.PLACED,
        settlement_details={
            "source_ticket_snapshots": daily_accumulator.daily_accumulator_source_snapshots(
                {ticket.ticket_type: ticket for ticket in sources}
            )
        },
        legs=legs,
    )


@pytest.mark.asyncio
async def test_placed_row_is_requeued_when_a_published_pick_is_missing(monkeypatch):
    """A published-simulation pick added after placement must reach the union."""
    row = _placed_row(legs=[])

    assert await _sources_changed(row, [_ledger_row(40)], monkeypatch) is True


@pytest.mark.asyncio
async def test_placed_row_is_left_alone_while_its_union_is_current(monkeypatch):
    row = _placed_row(legs=[_stored_leg(40)])

    assert await _sources_changed(row, [_ledger_row(40)], monkeypatch) is False


@pytest.mark.asyncio
async def test_placed_row_is_requeued_when_a_published_pick_is_withdrawn(monkeypatch):
    """A pick that stops qualifying shrinks the union and must be refreshed."""
    row = _placed_row(legs=[_stored_leg(40)])

    assert await _sources_changed(row, [], monkeypatch) is True


@pytest.mark.asyncio
async def test_settled_aggregated_row_is_never_requeued(monkeypatch):
    """Terminal rows are immutable, so the watchdog must not touch them."""
    sources = [_source_ticket(TicketType.SAFE, 46), _source_ticket(TicketType.BALANCED, 47)]
    monkeypatch.setattr(
        daily_accumulator,
        "get_latest_published_tickets",
        AsyncMock(return_value=sources),
    )
    probe = AsyncMock(side_effect=AssertionError("must not inspect a settled row"))
    monkeypatch.setattr(daily_accumulator, "published_simulation_rows", probe)
    target = date(2026, 12, 14)
    daily_row = object()

    for status in (
        CustomAccumulatorStatus.WON,
        CustomAccumulatorStatus.LOST,
        CustomAccumulatorStatus.VOID,
    ):
        settled = SimpleNamespace(status=status)
        db = SimpleNamespace(scalar=AsyncMock(side_effect=[daily_row, settled]))

        assert await daily_accumulator.daily_accumulator_merge_pending(db, target) is False
    probe.assert_not_awaited()


@pytest.mark.asyncio
async def test_draft_aggregated_dates_returns_only_stuck_aggregated_rows():
    """The sweep ignores other automated rows and leaves placement to SQL."""
    stuck = SimpleNamespace(
        target_date=date(2026, 12, 13),
        settlement_details={"source": daily_accumulator.AGGREGATED_SOURCE},
    )
    other_automation = SimpleNamespace(
        target_date=date(2026, 12, 13),
        settlement_details={"source": daily_accumulator.DAILY_ACCUMULATOR_SOURCE},
    )
    result = SimpleNamespace(
        scalars=lambda: SimpleNamespace(all=lambda: [stuck, other_automation])
    )
    db = SimpleNamespace(execute=AsyncMock(return_value=result))

    assert await daily_accumulator.draft_aggregated_dates(db) == [date(2026, 12, 13)]
