"""Bet tracker CRUD — POST to log a bet, PATCH to settle it, GET to list."""

from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy import select, func, desc
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database import AsyncSessionLocal
from app.models.bet import Bet, BetStatus, BankrollEvent
from app.models import TicketSelection, Match, MatchStatus
from app.api.security import require_authenticated_user

router = APIRouter(
    prefix="/bets",
    tags=["bets"],
)


async def get_db():
    async with AsyncSessionLocal() as db:
        yield db


async def require_betting_operator(user=Depends(require_authenticated_user)):
    """The real-money journal is private to the configured operator account."""
    if user.role != "admin":
        raise HTTPException(403, "Administrator account required for the private bet journal")
    return user


def _currency(value: str) -> str:
    normalized = value.strip().upper()
    if len(normalized) != 3 or not normalized.isascii() or not normalized.isalpha():
        raise ValueError("Currency must be a three-letter ISO 4217 code")
    return normalized


def _clean_bookmaker(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise HTTPException(422, "Bookmaker is required")
    return cleaned


def _money(value: float | Decimal) -> Decimal:
    return Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


async def _append_movement(
    db: AsyncSession,
    *,
    user_id: int,
    bet_id: int | None,
    event_type: str,
    amount: float | Decimal,
    currency: str,
    note: str | None = None,
) -> None:
    db.add(BankrollEvent(
        user_id=user_id,
        bet_id=bet_id,
        event_type=event_type,
        amount=_money(amount),
        currency=currency,
        note=note,
    ))


# ── Schemas ──────────────────────────────────────────────────────────────────

class BetCreate(BaseModel):
    label: str = Field(..., max_length=512)
    odds: float = Field(..., gt=1.0)
    stake: float = Field(..., gt=0)
    ticket_type: str | None = None
    ticket_date: str | None = None
    bookmaker: str = Field(..., min_length=1, max_length=128)
    currency: str
    placed_at: datetime | None = None
    notes: str | None = None

    @field_validator("currency")
    @classmethod
    def validate_currency(cls, value: str) -> str:
        return _currency(value)

class IndividualBetCreate(BaseModel):
    selection_id: int
    stake: float = Field(..., gt=0)
    odds: float | None = Field(None, gt=1.0)
    bookmaker: str = Field(..., min_length=1, max_length=128)
    currency: str
    placed_at: datetime | None = None
    notes: str | None = None

    @field_validator("currency")
    @classmethod
    def validate_currency(cls, value: str) -> str:
        return _currency(value)


class BetSettle(BaseModel):
    status: Literal["won", "lost", "void", "cashout"]
    actual_return: float | None = Field(None, ge=0)


class BankrollMovementCreate(BaseModel):
    event_type: Literal["opening_balance", "deposit", "withdrawal"]
    amount: float = Field(..., gt=0)
    currency: str
    occurred_at: datetime | None = None
    note: str | None = Field(None, max_length=512)

    @field_validator("currency")
    @classmethod
    def validate_currency(cls, value: str) -> str:
        return _currency(value)


class BankrollMovementOut(BaseModel):
    id: int
    event_type: str
    amount: float
    currency: str
    occurred_at: datetime
    note: str | None


class BankrollSummaryOut(BaseModel):
    currency: str
    app_tracked_balance: float
    pending_stake: float
    pending_bets: int
    opening_balance_recorded: bool
    note: str


class BetPeriodOut(BaseModel):
    label: str
    bets: int
    settled: int
    wins: int
    losses: int
    staked: float
    returned: float
    profit_loss: float
    roi: float | None
    hit_rate: float | None


class BetSummaryOut(BaseModel):
    total_bets: int
    unclassified_bets: int = 0
    pending_bets: int
    settled_bets: int
    wins: int
    losses: int
    voids: int
    cashouts: int
    staked: float
    returned: float
    profit_loss: float
    roi: float | None
    hit_rate: float | None
    by_year: list[BetPeriodOut]
    by_month: list[BetPeriodOut]
    by_date: list[BetPeriodOut]


class BetOut(BaseModel):
    id: int
    created_at: datetime
    label: str
    odds: float
    stake: float
    potential_return: float
    ticket_type: str | None
    ticket_date: str | None
    status: str
    actual_return: float | None
    bookmaker: str | None
    currency: str | None
    placed_at: datetime | None
    settled_at: datetime | None
    profit_loss: float | None
    roi: float | None
    notes: str | None
    source_selection_id: int | None
    match_id: int | None
    market: str | None
    selection: str | None

    model_config = {"from_attributes": True}


# ── Routes ───────────────────────────────────────────────────────────────────

@router.post("", response_model=BetOut, status_code=201)
async def create_bet(payload: BetCreate, db: AsyncSession = Depends(get_db), user=Depends(require_betting_operator)):
    bet = Bet(
        label=payload.label,
        odds=payload.odds,
        stake=_money(payload.stake),
        potential_return=_money(payload.odds * payload.stake),
        ticket_type=payload.ticket_type,
        ticket_date=payload.ticket_date,
        bookmaker=_clean_bookmaker(payload.bookmaker),
        currency=payload.currency,
        placed_at=payload.placed_at or datetime.now(timezone.utc),
        notes=payload.notes,
        status=BetStatus.PENDING,
        user_id=user.id,
    )
    db.add(bet)
    await db.flush()
    await _append_movement(
        db, user_id=user.id, bet_id=bet.id, event_type="stake_placed",
        amount=-payload.stake, currency=payload.currency,
        note=f"Stake placed at {_clean_bookmaker(payload.bookmaker)}",
    )
    await db.commit()
    await db.refresh(bet)
    return _to_out(bet)

@router.post("/individual", response_model=BetOut, status_code=201)
async def create_individual_bet(payload: IndividualBetCreate, db: AsyncSession = Depends(get_db), user=Depends(require_betting_operator)):
    selection = (await db.execute(select(TicketSelection).where(TicketSelection.id == payload.selection_id).options(
        selectinload(TicketSelection.match).selectinload(Match.home_team),
        selectinload(TicketSelection.match).selectinload(Match.away_team),
    ))).scalar_one_or_none()
    if not selection:
        raise HTTPException(404, "Selection not found")
    match = await db.get(Match, selection.match_id)
    if not match:
        raise HTTPException(404, "Match not found")
    placed_at = payload.placed_at or datetime.now(timezone.utc)
    if placed_at.tzinfo is None:
        placed_at = placed_at.replace(tzinfo=timezone.utc)
    if placed_at >= match.kickoff_at:
        raise HTTPException(400, "Recorded placed_at must be before kickoff")
    odds = payload.odds or selection.odds_snapshot
    if not odds or odds <= 1:
        raise HTTPException(400, "No valid odds snapshot is available")
    bet = Bet(label=f"{match.home_team.name} vs {match.away_team.name} · {selection.market} · {selection.selection}",
              odds=odds, stake=_money(payload.stake), potential_return=_money(odds * payload.stake),
              ticket_date=match.kickoff_at.date().isoformat(), notes=payload.notes,
              bookmaker=_clean_bookmaker(payload.bookmaker), currency=payload.currency, placed_at=placed_at,
              source_selection_id=selection.id, match_id=match.id, market=selection.market,
              selection=selection.selection, status=BetStatus.PENDING, user_id=user.id)
    db.add(bet)
    await db.flush()
    await _append_movement(
        db, user_id=user.id, bet_id=bet.id, event_type="stake_placed",
        amount=-payload.stake, currency=payload.currency,
        note=f"Stake placed at {_clean_bookmaker(payload.bookmaker)}",
    )
    await db.commit(); await db.refresh(bet)
    return _to_out(bet)


@router.get("", response_model=list[BetOut])
async def list_bets(
    status: str | None = Query(None),
    ticket_date: str | None = Query(None),
    currency: str | None = Query(None, pattern=r"^[A-Za-z]{3}$"),
    limit: int = Query(50, le=200),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    user=Depends(require_betting_operator),
):
    q = select(Bet).where(Bet.user_id == user.id).order_by(desc(Bet.created_at)).limit(limit).offset(offset)
    if status:
        q = q.where(Bet.status == status)
    if ticket_date:
        q = q.where(Bet.ticket_date == ticket_date)
    if currency:
        q = q.where(Bet.currency == currency.upper())
    rows = (await db.execute(q)).scalars().all()
    return [_to_out(b) for b in rows]


@router.get("/summary", response_model=BetSummaryOut)
async def bet_summary(
    currency: str = Query(..., pattern=r"^[A-Za-z]{3}$"),
    db: AsyncSession = Depends(get_db),
    user=Depends(require_betting_operator),
):
    """Return exact journal totals and daily/monthly/yearly performance."""
    query = select(Bet).where(Bet.user_id == user.id, Bet.currency == currency.upper()).order_by(Bet.created_at)
    rows = (await db.execute(query)).scalars().all()
    summary = _summarize_bets(rows)
    summary.unclassified_bets = int(await db.scalar(select(func.count(Bet.id)).where(
        Bet.user_id == user.id,
        Bet.currency.is_(None),
    )) or 0)
    return summary


@router.get("/{bet_id}", response_model=BetOut)
async def get_bet(bet_id: int, db: AsyncSession = Depends(get_db), user=Depends(require_betting_operator)):
    bet = await _get_owned_bet(db, bet_id, user)
    if not bet:
        raise HTTPException(404, "Bet not found")
    return _to_out(bet)


@router.patch("/{bet_id}/settle", response_model=BetOut)
async def settle_bet(bet_id: int, payload: BetSettle, db: AsyncSession = Depends(get_db), user=Depends(require_betting_operator)):
    bet = await _get_owned_bet(db, bet_id, user)
    if not bet:
        raise HTTPException(404, "Bet not found")
    if payload.actual_return is None:
        raise HTTPException(422, "Actual return is required for every manual settlement")
    if bet.status != BetStatus.PENDING:
        raise HTTPException(409, "This bet is already settled; corrections are not yet supported")
    actual_return = _money(payload.actual_return)
    stake = _money(bet.stake)
    if payload.status == "lost" and actual_return != Decimal("0.00"):
        raise HTTPException(422, "A losing bet must have zero return")
    if payload.status == "void" and actual_return != stake:
        raise HTTPException(422, "A full void must return the original stake")
    if payload.status == "won" and actual_return < stake:
        raise HTTPException(422, "A winning bet return cannot be less than its stake")
    bet.status = BetStatus(payload.status)
    bet.actual_return = actual_return
    bet.settled_at = datetime.now(timezone.utc)
    if bet.currency:
        await _append_movement(
            db, user_id=user.id, bet_id=bet.id, event_type="settlement_return",
            amount=actual_return, currency=bet.currency,
            note=f"Operator-recorded {payload.status} settlement",
        )

    await db.commit()
    await db.refresh(bet)
    return _to_out(bet)


@router.delete("/{bet_id}", status_code=204)
async def delete_bet(bet_id: int, db: AsyncSession = Depends(get_db), user=Depends(require_betting_operator)):
    bet = await _get_owned_bet(db, bet_id, user)
    if not bet:
        raise HTTPException(404, "Bet not found")
    raise HTTPException(409, "Bet deletion is disabled to preserve the financial record")


@router.post("/bankroll/events", response_model=BankrollMovementOut, status_code=201)
async def create_bankroll_movement(
    payload: BankrollMovementCreate,
    db: AsyncSession = Depends(get_db),
    user=Depends(require_betting_operator),
):
    if payload.event_type == "opening_balance":
        exists = await db.scalar(select(BankrollEvent.id).where(
            BankrollEvent.user_id == user.id,
            BankrollEvent.currency == payload.currency,
            BankrollEvent.event_type == "opening_balance",
        ).limit(1))
        if exists:
            raise HTTPException(409, "An opening balance is already recorded for this currency")
    signed_amount = -payload.amount if payload.event_type == "withdrawal" else payload.amount
    event = BankrollEvent(
        user_id=user.id,
        event_type=payload.event_type,
        amount=_money(signed_amount),
        currency=payload.currency,
        occurred_at=payload.occurred_at or datetime.now(timezone.utc),
        note=payload.note,
    )
    db.add(event)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if payload.event_type == "opening_balance":
            raise HTTPException(409, "An opening balance is already recorded for this currency")
        raise
    await db.refresh(event)
    return BankrollMovementOut(
        id=event.id, event_type=event.event_type, amount=float(event.amount),
        currency=event.currency, occurred_at=event.occurred_at, note=event.note,
    )


@router.get("/bankroll/events", response_model=list[BankrollMovementOut])
async def list_bankroll_movements(
    currency: str = Query(..., pattern=r"^[A-Za-z]{3}$"),
    db: AsyncSession = Depends(get_db),
    user=Depends(require_betting_operator),
):
    rows = (await db.execute(
        select(BankrollEvent)
        .where(BankrollEvent.user_id == user.id, BankrollEvent.currency == currency.upper())
        .order_by(desc(BankrollEvent.occurred_at), desc(BankrollEvent.id))
        .limit(200)
    )).scalars().all()
    return [BankrollMovementOut(
        id=row.id, event_type=row.event_type, amount=float(row.amount),
        currency=row.currency, occurred_at=row.occurred_at, note=row.note,
    ) for row in rows]


@router.get("/bankroll/summary", response_model=BankrollSummaryOut)
async def bankroll_summary(
    currency: str = Query(..., pattern=r"^[A-Za-z]{3}$"),
    db: AsyncSession = Depends(get_db),
    user=Depends(require_betting_operator),
):
    normalized_currency = currency.upper()
    balance = await db.scalar(select(func.coalesce(func.sum(BankrollEvent.amount), 0)).where(
        BankrollEvent.user_id == user.id,
        BankrollEvent.currency == normalized_currency,
    ))
    pending_rows = (await db.execute(select(Bet.stake).where(
        Bet.user_id == user.id,
        Bet.currency == normalized_currency,
        Bet.status == BetStatus.PENDING,
    ))).scalars().all()
    opening_balance_recorded = bool(await db.scalar(select(BankrollEvent.id).where(
        BankrollEvent.user_id == user.id,
        BankrollEvent.currency == normalized_currency,
        BankrollEvent.event_type == "opening_balance",
    ).limit(1)))
    return BankrollSummaryOut(
        currency=normalized_currency,
        app_tracked_balance=float(balance or 0),
        pending_stake=round(sum(pending_rows), 2),
        pending_bets=len(pending_rows),
        opening_balance_recorded=opening_balance_recorded,
        note="App-tracked movements only; this is not a verified bookmaker balance.",
    )


# ── Helpers ──────────────────────────────────────────────────────────────────

async def _get_owned_bet(db: AsyncSession, bet_id: int, user) -> Bet | None:
    query = select(Bet).where(Bet.id == bet_id, Bet.user_id == user.id).with_for_update()
    return (await db.execute(query)).scalar_one_or_none()

def _to_out(b: Bet) -> BetOut:
    return BetOut(
        id=b.id,
        created_at=b.created_at,
        label=b.label,
        odds=b.odds,
        stake=b.stake,
        potential_return=b.potential_return,
        ticket_type=b.ticket_type,
        ticket_date=b.ticket_date,
        status=b.status.value if hasattr(b.status, "value") else b.status,
        actual_return=b.actual_return,
        bookmaker=b.bookmaker,
        currency=b.currency,
        placed_at=b.placed_at,
        settled_at=b.settled_at,
        profit_loss=b.profit_loss,
        roi=b.roi,
        notes=b.notes,
        source_selection_id=b.source_selection_id,
        match_id=b.match_id,
        market=b.market,
        selection=b.selection,
    )


def _period_key(bet: Bet) -> str:
    if bet.placed_at:
        return bet.placed_at.date().isoformat()
    if bet.ticket_date:
        return bet.ticket_date
    created = bet.created_at
    return created.date().isoformat() if created else "unknown"


def _aggregate_period(label: str, rows: list[Bet]) -> BetPeriodOut:
    financially_settled = [row for row in rows if row.actual_return is not None]
    wins = sum(row.status == BetStatus.WON for row in rows)
    losses = sum(row.status == BetStatus.LOST for row in rows)
    staked = sum(row.stake for row in financially_settled)
    returned = sum(row.actual_return or 0 for row in financially_settled)
    profit_loss = returned - staked
    decided = wins + losses
    return BetPeriodOut(
        label=label,
        bets=len(rows),
        settled=len(financially_settled),
        wins=wins,
        losses=losses,
        staked=round(staked, 2),
        returned=round(returned, 2),
        profit_loss=round(profit_loss, 2),
        roi=round(profit_loss / staked, 4) if staked else None,
        hit_rate=round(wins / decided, 4) if decided else None,
    )


def _summarize_bets(rows: list[Bet]) -> BetSummaryOut:
    by_date: dict[str, list[Bet]] = {}
    by_month: dict[str, list[Bet]] = {}
    by_year: dict[str, list[Bet]] = {}
    for row in rows:
        date_key = _period_key(row)
        by_date.setdefault(date_key, []).append(row)
        by_month.setdefault(date_key[:7], []).append(row)
        by_year.setdefault(date_key[:4], []).append(row)

    overall = _aggregate_period("all", rows)
    return BetSummaryOut(
        total_bets=overall.bets,
        pending_bets=sum(row.status == BetStatus.PENDING for row in rows),
        settled_bets=overall.settled,
        wins=overall.wins,
        losses=overall.losses,
        voids=sum(row.status == BetStatus.VOID for row in rows),
        cashouts=sum(row.status == BetStatus.CASHOUT for row in rows),
        staked=overall.staked,
        returned=overall.returned,
        profit_loss=overall.profit_loss,
        roi=overall.roi,
        hit_rate=overall.hit_rate,
        by_year=[_aggregate_period(key, value) for key, value in sorted(by_year.items(), reverse=True)],
        by_month=[_aggregate_period(key, value) for key, value in sorted(by_month.items(), reverse=True)],
        by_date=[_aggregate_period(key, value) for key, value in sorted(by_date.items(), reverse=True)],
    )
