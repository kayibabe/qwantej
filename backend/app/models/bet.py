"""Bet tracking model — records placed accumulators for P&L / ROI analysis."""

import enum
from datetime import datetime

from sqlalchemy import Column, Integer, String, Float, DateTime, Enum, Text, Boolean, ForeignKey, Numeric, Index, text
from sqlalchemy.sql import func

from app.database import Base


class BetStatus(str, enum.Enum):
    PENDING = "pending"
    WON = "won"
    LOST = "lost"
    VOID = "void"
    CASHOUT = "cashout"


class Bet(Base):
    __tablename__ = "bets"

    id = Column(Integer, primary_key=True, index=True)
    # New personal journal rows are account-owned. Existing rows remain NULL
    # and are available only through the administrator view after migration.
    user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    # Which system ticket this was placed from (optional)
    ticket_type = Column(String(32))   # safe | balanced | best_value | custom
    ticket_date = Column(String(10))   # YYYY-MM-DD of the fixtures

    # Human-readable label, e.g. "Man City / Arsenal / Barcelona - 3-leg acca"
    label = Column(String(512), nullable=False)

    # Bet financials
    odds = Column(Float, nullable=False)
    stake = Column(Numeric(18, 2), nullable=False)
    potential_return = Column(Numeric(18, 2), nullable=False)
    bookmaker = Column(String(128))
    currency = Column(String(3), index=True)
    placed_at = Column(DateTime(timezone=True))

    # Settlement
    status = Column(Enum(BetStatus), default=BetStatus.PENDING, nullable=False)
    actual_return = Column(Numeric(18, 2))   # bookmaker-reported total return
    settled_at = Column(DateTime(timezone=True))

    # Optional free-text notes
    notes = Column(Text)

    # Optional immutable provenance for a confirmed individual selection.
    source_selection_id = Column(Integer, ForeignKey("ticket_selections.id"), index=True)
    match_id = Column(Integer, ForeignKey("matches.id"), index=True)
    market = Column(String(64), index=True)
    selection = Column(String(128))

    @property
    def profit_loss(self) -> float | None:
        if self.actual_return is not None:
            return round(self.actual_return - self.stake, 2)
        return None

    @property
    def roi(self) -> float | None:
        if self.actual_return is not None and self.stake > 0:
            return round((self.actual_return - self.stake) / self.stake * 100, 2)
        return None


class BankrollEvent(Base):
    """Append-only record of operator-entered bookmaker cash movements.

    Positive amounts increase the app-tracked balance; negative amounts reduce it.
    This is not a bookmaker balance and must be reconciled by the operator.
    """

    __tablename__ = "bankroll_events"
    __table_args__ = (
        Index(
            "uq_bankroll_events_opening_balance",
            "user_id",
            "currency",
            unique=True,
            postgresql_where=text("event_type = 'opening_balance'"),
            sqlite_where=text("event_type = 'opening_balance'"),
        ),
    )

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=False, index=True)
    bet_id = Column(Integer, ForeignKey("bets.id", ondelete="SET NULL"), nullable=True, index=True)
    event_type = Column(String(32), nullable=False)
    amount = Column(Numeric(18, 2), nullable=False)
    currency = Column(String(3), nullable=False, index=True)
    occurred_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    note = Column(String(512))
