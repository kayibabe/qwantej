"""Balanced tier policy: fully public and counted by default, observation-only
while ``settings.balanced_tier_admin_only`` is on (the pre-2026-12-13 state).

The flag remains the single switch for the policy, so both states stay covered.
"""

from datetime import date, datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.api.v1 import tickets as tickets_api
from app.config import settings
from app.models import RunStatus, SelectionResult, TicketType
from app.services import performance
from app.models.custom_accumulator import CustomAccumulatorStatus
from app.services.ticket_visibility import (
    admin_only_ticket_types,
    is_admin_only,
    reader_ticket_types,
)


class _Scalars:
    def __init__(self, rows):
        self._rows = rows

    def scalars(self):
        return self

    def all(self):
        return self._rows


@pytest.fixture
def observation_policy(monkeypatch):
    """Re-enable the observation-only policy for one test."""
    monkeypatch.setattr(settings, "balanced_tier_admin_only", True)


def _ticket(ticket_type, *, result=SelectionResult.WON, version=1):
    return SimpleNamespace(
        id=1,
        target_date=date(2026, 11, 20),
        ticket_type=ticket_type,
        version=version,
        results=[SimpleNamespace(
            version=version, result=result, stake=1.0,
            return_amount=2.0, profit_loss=1.0,
        )],
        selections=[],
        model_version="0.3.0",
        pricing="market",
    )


def test_balanced_is_public_and_counted_by_default():
    assert settings.balanced_tier_admin_only is False
    assert admin_only_ticket_types() == frozenset()
    assert is_admin_only(TicketType.BALANCED) is False
    assert is_admin_only(TicketType.SAFE) is False
    assert reader_ticket_types(False, admin=False) == [TicketType.SAFE, TicketType.BALANCED]
    assert reader_ticket_types(False, admin=True) == [TicketType.SAFE, TicketType.BALANCED]


def test_visibility_keeps_balanced_admin_only_while_flag_is_on(observation_policy):
    assert is_admin_only(TicketType.BALANCED) is True
    assert is_admin_only(TicketType.SAFE) is False
    assert reader_ticket_types(False, admin=False) == [TicketType.SAFE]
    assert reader_ticket_types(False, admin=True) == [TicketType.SAFE, TicketType.BALANCED]


@pytest.mark.asyncio
async def test_balanced_ticket_is_missing_for_non_admin(observation_policy, monkeypatch):
    ticket = SimpleNamespace(ticket_type=TicketType.BALANCED)
    monkeypatch.setattr(tickets_api, "get_ticket_by_id", AsyncMock(return_value=ticket))

    with pytest.raises(HTTPException) as error:
        await tickets_api.get_ticket(
            5,
            request=SimpleNamespace(),
            db=SimpleNamespace(),
            user=SimpleNamespace(role="user", plan="pro"),
        )

    assert error.value.status_code == 404


@pytest.mark.asyncio
async def test_non_admin_can_open_balanced_ticket_by_default(monkeypatch):
    ticket = SimpleNamespace(id=5, ticket_type=TicketType.BALANCED)
    monkeypatch.setattr(tickets_api, "get_ticket_by_id", AsyncMock(return_value=ticket))
    monkeypatch.setattr(
        tickets_api,
        "_ticket",
        lambda ticket, reveal: SimpleNamespace(ticket_id=ticket.id),
    )

    response = await tickets_api.get_ticket(
        5,
        request=SimpleNamespace(),
        db=SimpleNamespace(),
        user=SimpleNamespace(role="user", plan="pro"),
    )

    assert response.ticket_id == 5


@pytest.mark.asyncio
async def test_balanced_is_settled_but_excluded_from_portfolio_summary(observation_policy):
    safe = _ticket(TicketType.SAFE, result=SelectionResult.WON)
    balanced = _ticket(TicketType.BALANCED, result=SelectionResult.LOST)
    db = SimpleNamespace(
        execute=AsyncMock(side_effect=[_Scalars([safe, balanced]), _Scalars([])])
    )

    summary = await performance.performance_summary(db)

    assert summary["published_tickets"] == 1
    assert summary["settled_tickets"] == 1
    assert summary["wins"] == 1
    assert summary["losses"] == 0
    assert summary["profit_loss"] == 1.0
    assert summary["observation_only"]["ticket_types"] == ["balanced"]
    assert summary["observation_only"]["totals"]["settled_tickets"] == 1
    assert summary["observation_only"]["totals"]["profit_loss"] == 1.0
    by_type = {row["ticket_type"]: row for row in summary["by_ticket_type"]}
    assert by_type["safe"]["counted_in_portfolio"] is True
    assert by_type["balanced"]["observation_only"] is True
    assert by_type["balanced"]["profit_loss"] == 1.0


@pytest.mark.asyncio
async def test_balanced_counts_in_portfolio_by_default():
    safe = _ticket(TicketType.SAFE, result=SelectionResult.WON)
    balanced = _ticket(TicketType.BALANCED, result=SelectionResult.LOST)
    db = SimpleNamespace(
        execute=AsyncMock(side_effect=[_Scalars([safe, balanced]), _Scalars([])])
    )

    summary = await performance.performance_summary(db)

    assert summary["published_tickets"] == 2
    assert summary["settled_tickets"] == 2
    assert summary["wins"] == 1
    assert summary["losses"] == 1
    assert summary["profit_loss"] == 2.0
    assert summary["observation_only"]["ticket_types"] == []
    by_type = {row["ticket_type"]: row for row in summary["by_ticket_type"]}
    assert by_type["safe"]["counted_in_portfolio"] is True
    assert by_type["balanced"]["counted_in_portfolio"] is True
    assert by_type["balanced"]["observation_only"] is False
    assert by_type["balanced"]["profit_loss"] == 1.0


def _accumulator(target_date, *, source, stake, actual_return, odds):
    return SimpleNamespace(
        target_date=target_date,
        status=CustomAccumulatorStatus.WON,
        stake=stake,
        actual_return=actual_return,
        combined_odds=odds,
        settlement_details={"source": source} if source else {},
    )


@pytest.mark.asyncio
async def test_daily_merge_accumulator_stays_out_of_portfolio_pnl(observation_policy):
    safe = _ticket(TicketType.SAFE)
    merged = _accumulator(
        date(2026, 11, 20), source="daily_ticket_merge",
        stake=10.0, actual_return=25.0, odds=2.5,
    )
    aggregated = _accumulator(
        date(2026, 11, 20), source="aggregated_ticket_merge",
        stake=1.0, actual_return=6.0, odds=6.0,
    )
    manual = _accumulator(
        date(2026, 11, 20), source=None,
        stake=10.0, actual_return=12.0, odds=1.2,
    )
    db = SimpleNamespace(
        execute=AsyncMock(side_effect=[_Scalars([safe]), _Scalars([merged, aggregated, manual])])
    )

    summary = await performance.performance_summary(db)

    assert summary["my_accumulators"]["tickets"] == 1
    assert summary["my_accumulators"]["profit_loss"] == 2.0
    assert summary["observation_only"]["excluded_daily_merges"] == 2


@pytest.mark.asyncio
async def test_automated_merges_count_in_portfolio_by_default():
    safe = _ticket(TicketType.SAFE)
    merged = _accumulator(
        date(2026, 11, 20), source="daily_ticket_merge",
        stake=10.0, actual_return=25.0, odds=2.5,
    )
    aggregated = _accumulator(
        date(2026, 11, 20), source="aggregated_ticket_merge",
        stake=1.0, actual_return=6.0, odds=6.0,
    )
    manual = _accumulator(
        date(2026, 11, 20), source=None,
        stake=10.0, actual_return=12.0, odds=1.2,
    )
    db = SimpleNamespace(
        execute=AsyncMock(side_effect=[_Scalars([safe]), _Scalars([merged, aggregated, manual])])
    )

    summary = await performance.performance_summary(db)

    assert summary["my_accumulators"]["tickets"] == 3
    assert summary["my_accumulators"]["profit_loss"] == 22.0
    assert summary["observation_only"]["excluded_daily_merges"] == 0


class _QueryResult:
    def __init__(self, *, scalar=None, rows=None):
        self._scalar = scalar
        self._rows = rows or []

    def scalar_one_or_none(self):
        return self._scalar

    def scalars(self):
        return self

    def all(self):
        return self._rows


def _daily_generation():
    return SimpleNamespace(
        id=7,
        input_count=50,
        output_count=2,
        status=RunStatus.PARTIAL,
        config_snapshot={
            "publication_summary": {
                "published_ticket_types": ["safe", "balanced"],
                "missing_public_ticket_types": ["balanced"],
                "relaxed_ticket_types": {"safe": 1, "balanced": 2},
                "horizon_ticket_types": {"safe": 1, "balanced": 1},
            }
        },
    )


def _mock_daily_api(monkeypatch, *, safe, balanced):
    db = SimpleNamespace(
        execute=AsyncMock(side_effect=[
            _QueryResult(scalar=_daily_generation()),
            _QueryResult(rows=[]),
            _QueryResult(rows=[]),
        ])
    )
    monkeypatch.setattr(
        tickets_api, "get_latest_published_tickets",
        AsyncMock(return_value=[safe, balanced]),
    )
    monkeypatch.setattr(
        tickets_api, "_ticket",
        lambda ticket, reveal: SimpleNamespace(ticket_id=ticket.id),
    )
    monkeypatch.setattr(
        tickets_api, "DailyTicketsOut",
        lambda **kwargs: SimpleNamespace(**kwargs),
    )
    return db


@pytest.mark.asyncio
async def test_daily_ticket_counts_and_metadata_hide_balanced_from_non_admin(observation_policy, monkeypatch):
    safe = SimpleNamespace(id=1, ticket_type=TicketType.SAFE)
    balanced = SimpleNamespace(id=2, ticket_type=TicketType.BALANCED)
    db = _mock_daily_api(monkeypatch, safe=safe, balanced=balanced)

    response = await tickets_api.get_daily_tickets(
        date(2026, 11, 20),
        db=db,
        user=SimpleNamespace(role="user", plan="free"),
    )

    assert response.conservative.ticket_id == 1
    assert response.balanced is None
    assert response.generated_ticket_count == 1
    assert response.missing_public_ticket_types == []
    assert response.relaxed_ticket_types == {"safe": 1}
    assert response.horizon_ticket_types == {"safe": 1}
    assert response.observation_only_ticket_types == []


@pytest.mark.asyncio
async def test_daily_ticket_exposes_balanced_to_non_admin_by_default(monkeypatch):
    safe = SimpleNamespace(id=1, ticket_type=TicketType.SAFE)
    balanced = SimpleNamespace(id=2, ticket_type=TicketType.BALANCED)
    db = _mock_daily_api(monkeypatch, safe=safe, balanced=balanced)

    response = await tickets_api.get_daily_tickets(
        date(2026, 11, 20),
        db=db,
        user=SimpleNamespace(role="user", plan="free"),
    )

    assert response.conservative.ticket_id == 1
    assert response.balanced.ticket_id == 2
    assert response.generated_ticket_count == 2
    assert response.relaxed_ticket_types == {"safe": 1, "balanced": 2}
    assert response.horizon_ticket_types == {"safe": 1, "balanced": 1}
    assert response.observation_only_ticket_types == []
