"""Regression coverage for Tracker evidence and journal accounting."""

from datetime import datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.api.v1 import bets as bets_api
from app.api.v1 import tickets as tickets_api
from app.models.bet import BankrollEvent, Bet, BetStatus


def _bet(*, status: BetStatus, actual_return: float | None, ticket_date: str) -> Bet:
    return Bet(
        id=1,
        created_at=datetime(2026, 8, 30, tzinfo=timezone.utc),
        label="Tracked bet",
        odds=2.0,
        stake=Decimal("10.00"),
        potential_return=Decimal("20.00"),
        ticket_date=ticket_date,
        status=status,
        actual_return=Decimal(str(actual_return)) if actual_return is not None else None,
    )


def test_journal_summary_uses_actual_returns_and_exact_periods():
    rows = [
        _bet(status=BetStatus.WON, actual_return=20.0, ticket_date="2026-08-30"),
        _bet(status=BetStatus.LOST, actual_return=0.0, ticket_date="2026-08-29"),
        _bet(status=BetStatus.PENDING, actual_return=None, ticket_date="2026-08-29"),
    ]
    summary = bets_api._summarize_bets(rows)
    assert summary.total_bets == 3
    assert summary.settled_bets == 2
    assert summary.staked == 20
    assert summary.returned == 20
    assert summary.profit_loss == 0
    assert summary.hit_rate == .5
    assert summary.roi == 0
    assert summary.by_year[0].label == "2026"
    assert len(summary.by_date) == 2


@pytest.mark.asyncio
async def test_real_bet_journal_rejects_non_operator_accounts():
    with pytest.raises(HTTPException) as exc:
        await bets_api.require_betting_operator(user=SimpleNamespace(role="user"))
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_manual_settlement_uses_operator_return_not_model_potential_return():
    bet = _bet(status=BetStatus.PENDING, actual_return=None, ticket_date="2026-08-30")
    bet.user_id = 4
    bet.currency = "MWK"
    bet.potential_return = 20.0

    class _Result:
        def scalar_one_or_none(self):
            return bet

    db = SimpleNamespace(
        execute=AsyncMock(return_value=_Result()),
        add=Mock(),
        commit=AsyncMock(),
        refresh=AsyncMock(),
    )
    updated = await bets_api.settle_bet(
        1,
        bets_api.BetSettle(status="won", actual_return=18.5),
        db,
        user=SimpleNamespace(id=4, role="admin"),
    )
    assert updated.actual_return == 18.5
    assert updated.profit_loss == 8.5
    event = db.add.call_args.args[0]
    assert isinstance(event, BankrollEvent)
    assert event.event_type == "settlement_return"
    assert float(event.amount) == 18.5


@pytest.mark.asyncio
async def test_settlement_cannot_overwrite_a_previously_settled_bet():
    bet = _bet(status=BetStatus.WON, actual_return=20.0, ticket_date="2026-08-30")
    class _Result:
        def scalar_one_or_none(self):
            return bet
    db = SimpleNamespace(execute=AsyncMock(return_value=_Result()), add=Mock())
    with pytest.raises(HTTPException) as exc:
        await bets_api.settle_bet(
            1,
            bets_api.BetSettle(status="lost", actual_return=0),
            db,
            user=SimpleNamespace(id=1, role="admin"),
        )
    assert exc.value.status_code == 409
    db.add.assert_not_called()


@pytest.mark.asyncio
async def test_cashout_requires_an_actual_return():
    class _Result:
        def scalar_one_or_none(self):
            return _bet(status=BetStatus.PENDING, actual_return=None, ticket_date="2026-08-30")

    db = SimpleNamespace(execute=AsyncMock(return_value=_Result()))
    user = SimpleNamespace(id=1, role="admin", plan="pro")
    with pytest.raises(HTTPException, match="Actual return is required"):
        await bets_api.settle_bet(
            1, bets_api.BetSettle(status="cashout"), db, user=user
        )


class _Result:
    def __init__(self, rows): self.rows = rows
    def scalars(self): return self
    def all(self): return self.rows


@pytest.mark.asyncio
async def test_ticket_history_can_return_superseded_versions(monkeypatch):
    versions = [SimpleNamespace(id=2), SimpleNamespace(id=1)]
    db = SimpleNamespace(execute=AsyncMock(return_value=_Result(versions)))
    monkeypatch.setattr(tickets_api, "_history_ticket", lambda ticket: ticket.id)
    result = await tickets_api.get_ticket_history(limit=200, include_internal=True, include_superseded=True, db=db)
    assert result == [2, 1]


@pytest.mark.asyncio
async def test_pro_user_can_open_an_internal_best_value_ticket_without_a_research_key(monkeypatch):
    ticket = SimpleNamespace(ticket_type=tickets_api.TicketType.BEST_VALUE)
    monkeypatch.setattr(tickets_api, "get_ticket_by_id", AsyncMock(return_value=ticket))
    monkeypatch.setattr(tickets_api, "_ticket", lambda value, reveal: {"ticket": value, "reveal": reveal})

    result = await tickets_api.get_ticket(
        80,
        request=SimpleNamespace(),
        db=SimpleNamespace(),
        user=SimpleNamespace(role="user", plan="pro"),
    )

    assert result["ticket"] is ticket
    assert result["reveal"] is True
