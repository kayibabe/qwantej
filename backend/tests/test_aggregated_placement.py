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
    monkeypatch.setattr(
        daily_accumulator,
        "get_latest_published_tickets",
        AsyncMock(return_value=[
            SimpleNamespace(ticket_type=TicketType.SAFE),
            SimpleNamespace(ticket_type=TicketType.BALANCED),
        ]),
    )
    target = date(2026, 12, 14)
    daily_row = object()
    draft = SimpleNamespace(status=CustomAccumulatorStatus.DRAFT)
    placed = SimpleNamespace(status=CustomAccumulatorStatus.PLACED)

    db = SimpleNamespace(scalar=AsyncMock(side_effect=[daily_row, draft]))
    assert await daily_accumulator.daily_accumulator_merge_pending(db, target) is True

    db = SimpleNamespace(scalar=AsyncMock(side_effect=[daily_row, placed]))
    assert await daily_accumulator.daily_accumulator_merge_pending(db, target) is False

    db = SimpleNamespace(scalar=AsyncMock(side_effect=[daily_row, None]))
    assert await daily_accumulator.daily_accumulator_merge_pending(db, target) is True
