"""Build the daily accumulator from the persisted public source tickets."""

from __future__ import annotations

import math
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models import (
    AccumulatorTicket,
    AuditEvent,
    CustomAccumulator,
    CustomAccumulatorLeg,
    CustomAccumulatorStatus,
    SelectionResult,
    TicketType,
)
from app.services.ticket_publisher import get_latest_published_tickets


DAILY_ACCUMULATOR_SOURCE = "daily_ticket_merge"


async def daily_accumulator_merge_pending(
    db: AsyncSession, target_date: date
) -> bool:
    """Return whether a merge is missing, stale, or Aggregated needs placement.

    Covers the automated Conservative+Balanced merge and the Aggregated
    ticket, so the watchdog can self-heal either one after a deployment,
    a crashed task, or a source republication. An existing draft Aggregated
    row also triggers the merge task: it auto-places the row with its flat
    model stake, upgrading rows built before tracking was enabled.

    A placed Aggregated row is requeued only when its sources moved on — a
    republished tier, or a published-simulation pick the stored union does
    not have yet. Settled rows are immutable and never requeued.
    """
    source_tickets = await get_latest_published_tickets(
        db, target_date, include_internal=False
    )
    source_types = {ticket.ticket_type for ticket in source_tickets}
    if not {TicketType.SAFE, TicketType.BALANCED}.issubset(source_types):
        return False
    daily_row = await db.scalar(
        select(CustomAccumulator).where(
            CustomAccumulator.automation_key
            == f"daily_accumulator:{target_date.isoformat()}"
        )
    )
    if daily_row is None:
        return True
    aggregated_row = await db.scalar(
        select(CustomAccumulator)
        .where(
            CustomAccumulator.automation_key
            == f"aggregated:{target_date.isoformat()}"
        )
        .options(selectinload(CustomAccumulator.legs))
    )
    if aggregated_row is None:
        return True
    if aggregated_row.status is CustomAccumulatorStatus.DRAFT:
        return True
    if aggregated_row.status is not CustomAccumulatorStatus.PLACED:
        return False
    return await aggregated_row_sources_changed(
        db, aggregated_row, target_date, source_tickets
    )


async def draft_aggregated_dates(
    db: AsyncSession, *, lookback_days: int = 3
) -> list[date]:
    """Return dates whose Aggregated row exists but was never auto-placed.

    The watchdog only inspects the latest due pipeline window, so a row
    created once a later window was already current would stay a draft
    forever. The lookback bounds the work so an unmergeable old row cannot
    requeue itself indefinitely.
    """
    from app.config import cat_today

    cutoff = cat_today() - timedelta(days=lookback_days)
    result = await db.execute(
        select(CustomAccumulator)
        .where(
            CustomAccumulator.automation_key.like("aggregated:%"),
            CustomAccumulator.status == CustomAccumulatorStatus.DRAFT,
            CustomAccumulator.target_date >= cutoff,
        )
        .order_by(CustomAccumulator.target_date)
    )
    return [
        row.target_date
        for row in result.scalars().all()
        if is_aggregated_ticket(row)
    ]


def is_daily_accumulator(row: CustomAccumulator) -> bool:
    return (row.settlement_details or {}).get("source") == DAILY_ACCUMULATOR_SOURCE


def merged_source_selection_provenance(source_tickets: list[AccumulatorTicket]) -> list[tuple[object, AccumulatorTicket, bool]]:
    """Return selected legs with immutable source and conflict provenance."""
    by_type = {ticket.ticket_type: ticket for ticket in source_tickets}
    merged = {}
    # A match is a conflict when both public source tickets contain it. Keep
    # this explicit rather than inferring it later from the merged snapshot.
    match_counts: dict[int, int] = {}
    for ticket in source_tickets:
        for selection in ticket.selections:
            match_counts[selection.match_id] = match_counts.get(selection.match_id, 0) + 1
    conflicts = {match_id for match_id, count in match_counts.items() if count > 1}
    output = []
    for ticket_type in (TicketType.SAFE, TicketType.BALANCED):
        ticket = by_type.get(ticket_type)
        if ticket is None:
            continue
        for selection in sorted(ticket.selections, key=lambda item: item.position):
            if selection.match_id not in merged:
                merged[selection.match_id] = selection
                output.append((selection, ticket, selection.match_id in conflicts))
    return output


def merged_source_selections(source_tickets: list[AccumulatorTicket]) -> list:
    """Return Conservative-first unique selections, resolving conflicts by match."""
    return [selection for selection, _, _ in merged_source_selection_provenance(source_tickets)]


def daily_accumulator_source_snapshots(
    source_by_type: dict[TicketType, AccumulatorTicket],
    required: tuple[TicketType, ...] = (TicketType.SAFE, TicketType.BALANCED),
) -> dict:
    """Return the immutable source identities used by an automatic merge."""
    return {
        ticket_type.value: {
            "ticket_id": source_by_type[ticket_type].id,
            "ticket_type": ticket_type.value,
            "version": source_by_type[ticket_type].version,
            "model_version": source_by_type[ticket_type].model_version,
            "publication_hash": source_by_type[ticket_type].publication_hash,
            "published_at": source_by_type[ticket_type].published_at.isoformat(),
        }
        for ticket_type in required
    }


async def create_daily_accumulator(
    db: AsyncSession, target_date: date
) -> dict:
    """Create or refresh the automatic merge after both source tiers are persisted."""
    source_tickets = await get_latest_published_tickets(
        db, target_date, include_internal=False
    )
    source_by_type = {ticket.ticket_type: ticket for ticket in source_tickets}
    required = (TicketType.SAFE, TicketType.BALANCED)
    if any(ticket_type not in source_by_type for ticket_type in required):
        return {
            "status": "waiting_for_source_tickets",
            "target_date": target_date.isoformat(),
            "source_ticket_ids": {},
        }

    source_ticket_ids = {
        ticket_type.value: source_by_type[ticket_type].id for ticket_type in required
    }
    source_ticket_snapshots = daily_accumulator_source_snapshots(source_by_type, required)
    selections = merged_source_selection_provenance(list(source_by_type.values()))
    if not selections:
        return {
            "status": "no_source_selections",
            "target_date": target_date.isoformat(),
            "source_ticket_ids": source_ticket_ids,
        }

    existing_rows = (
        await db.execute(
            select(CustomAccumulator)
            .where(
                CustomAccumulator.automation_key
                == f"daily_accumulator:{target_date.isoformat()}"
            )
            .options(selectinload(CustomAccumulator.legs))
        )
    ).scalars().all()
    existing = next((row for row in existing_rows if is_daily_accumulator(row)), None)
    if existing is not None:
        current_snapshots = (existing.settlement_details or {}).get("source_ticket_snapshots") or {}
        expected_legs = Counter(
            (
                selection.match_id,
                selection.prediction_id,
                source_ticket.id,
                source_ticket.ticket_type.value,
                source_ticket.version,
                source_conflict,
                selection.market,
                selection.selection,
                selection.odds_snapshot,
            )
            for selection, source_ticket, source_conflict in selections
        )
        saved_legs = Counter(
            (
                leg.match_id,
                leg.prediction_id,
                leg.source_ticket_id,
                leg.source_ticket_type,
                leg.source_ticket_version,
                leg.source_conflict,
                leg.market,
                leg.selection,
                leg.odds_snapshot,
            )
            for leg in existing.legs
        )
        legs_match_sources = saved_legs == expected_legs
        if current_snapshots == source_ticket_snapshots and legs_match_sources:
            return {
                "status": "already_exists",
                "target_date": target_date.isoformat(),
                "accumulator_id": existing.id,
                "leg_count": len(existing.legs),
            }
        if current_snapshots == source_ticket_snapshots and not legs_match_sources:
            if existing.status != CustomAccumulatorStatus.DRAFT:
                return {
                    "status": "source_legs_mismatch_locked",
                    "target_date": target_date.isoformat(),
                    "accumulator_id": existing.id,
                    "source_ticket_ids": source_ticket_ids,
                    "existing_leg_count": len(existing.legs),
                    "source_leg_count": len(selections),
                }
            db.add(
                AuditEvent(
                    entity_type="custom_accumulator",
                    entity_id=str(existing.id),
                    event_type="source_legs_reconciled",
                    actor="daily_accumulator",
                    reason="Saved draft legs did not match its immutable source ticket selections.",
                    payload={
                        "source_ticket_ids": source_ticket_ids,
                        "previous_leg_count": len(existing.legs),
                        "source_leg_count": len(selections),
                    },
                )
            )
        if existing.status not in {
            CustomAccumulatorStatus.DRAFT,
            CustomAccumulatorStatus.PLACED,
        }:
            return {
                "status": "source_changed_but_locked",
                "target_date": target_date.isoformat(),
                "accumulator_id": existing.id,
                "source_ticket_ids": source_ticket_ids,
            }
        # A source ticket was republished after this automatic row was built.
        # Refresh the open row in place so its identity, stake, and placement
        # status survive while its legs become the current source union.
        row = existing
        row.legs.clear()
        row.settlement_details = {
            **(row.settlement_details or {}),
            "source": DAILY_ACCUMULATOR_SOURCE,
            "source_ticket_ids": source_ticket_ids,
            "source_ticket_snapshots": source_ticket_snapshots,
            "conflict_policy": "conservative_priority",
        }
        row.actual_return = None
        row.settled_at = None
        # Flush the orphaned legs before the rebuild inserts their
        # replacements: a single flush runs the INSERTs ahead of these
        # DELETEs, which trips uq_custom_accumulator_one_leg_per_match.
        await db.flush()
    else:
        row = None

    if row is None:
        row = CustomAccumulator(
            name=f"Accu-{target_date.isoformat()}",
            target_date=target_date,
            automation_key=f"daily_accumulator:{target_date.isoformat()}",
            status=CustomAccumulatorStatus.DRAFT,
            settlement_details={
                "source": DAILY_ACCUMULATOR_SOURCE,
                "source_ticket_ids": source_ticket_ids,
                "source_ticket_snapshots": source_ticket_snapshots,
                "conflict_policy": "conservative_priority",
            },
        )
        db.add(row)
        await db.flush()

    combined_odds = 1.0
    for position, (selection, source_ticket, source_conflict) in enumerate(selections, start=1):
        match = selection.match
        odds = selection.odds_snapshot
        combined_odds *= odds
        db.add(
            CustomAccumulatorLeg(
                accumulator_id=row.id,
                prediction_id=selection.prediction_id,
                match_id=selection.match_id,
                position=position,
                home_team=match.home_team.name,
                away_team=match.away_team.name,
                competition=match.competition.name if match.competition else str(match.competition_id),
                kickoff_at=match.kickoff_at,
                market=selection.market,
                selection=selection.selection,
                odds_snapshot=odds,
                probability_snapshot=selection.probability_snapshot,
                q_score_snapshot=selection.q_score_snapshot,
                edge_snapshot=selection.edge_snapshot,
                source_ticket_id=source_ticket.id,
                source_ticket_type=source_ticket.ticket_type.value,
                source_ticket_version=source_ticket.version,
                source_conflict=source_conflict,
                result=getattr(selection, "result", SelectionResult.PENDING),
            )
        )
    row.combined_odds = round(combined_odds, 4)
    await db.flush()
    return {
        "status": "refreshed" if existing is not None else "created",
        "target_date": target_date.isoformat(),
        "accumulator_id": row.id,
        "leg_count": len(selections),
        "source_ticket_ids": source_ticket_ids,
    }


AGGREGATED_SOURCE = "aggregated_ticket_merge"

# Ledger picks that are not already covered by a public ticket leg carry this
# placeholder provenance; the immutable ticket identity is attached whenever
# the ledger row exposes one.
LEDGER_PICK_SOURCE = "ledger_pick"


def is_aggregated_ticket(row: CustomAccumulator) -> bool:
    return (getattr(row, "settlement_details", None) or {}).get("source") == AGGREGATED_SOURCE


def is_automated_accumulator(row: CustomAccumulator) -> bool:
    """System-generated rows: the Conservative+Balanced merge and Aggregated."""
    return is_daily_accumulator(row) or is_aggregated_ticket(row)


# Flat model stake for the automated Aggregated ticket. It is a model record,
# not a user bet: one unit keeps its P&L directly comparable with the published
# ticket cohorts (which stake one unit per ticket) in the portfolio lens.
AGGREGATED_STAKE = 1.0


def place_aggregated_row(row: CustomAccumulator, now: datetime) -> bool:
    """Auto-place a draft Aggregated row so settlement and tracking pick it up.

    The Aggregated ticket is tracked like the published tiers: it is placed
    with a flat ``AGGREGATED_STAKE`` unit stake the moment it is built (or
    refreshed while still a draft), then settles with its matches and enters
    portfolio ROI/P&L. Already-settled or user-owned rows are never touched.
    Returns True when the row changed.
    """
    if row.status is not CustomAccumulatorStatus.DRAFT:
        return False
    row.stake = AGGREGATED_STAKE
    row.status = CustomAccumulatorStatus.PLACED
    row.placed_at = now
    row.potential_return = round(AGGREGATED_STAKE * (row.combined_odds or 0.0), 4)
    return True


@dataclass(frozen=True)
class AggregatedLeg:
    """Normalized leg entry from either a published ticket or the ledger."""

    match_id: int
    prediction_id: int
    market: str
    selection: str
    odds_snapshot: float
    probability_snapshot: float | None
    q_score_snapshot: float | None
    edge_snapshot: float | None
    kickoff_at: datetime
    home_team: str
    away_team: str
    competition: str
    source_ticket_id: int | None
    source_ticket_type: str
    source_ticket_version: int | None
    result: SelectionResult


def _ticket_legs(source_by_type: dict[TicketType, AccumulatorTicket]) -> list[tuple[AggregatedLeg, str]]:
    """Return ticket legs in source-priority order (Conservative, then Balanced)."""
    output: list[tuple[AggregatedLeg, str]] = []
    for ticket_type in (TicketType.SAFE, TicketType.BALANCED):
        ticket = source_by_type.get(ticket_type)
        if ticket is None:
            continue
        for selection in sorted(ticket.selections, key=lambda item: item.position):
            match = selection.match
            if match is None:
                continue
            output.append(
                (
                    AggregatedLeg(
                        match_id=selection.match_id,
                        prediction_id=selection.prediction_id,
                        market=selection.market,
                        selection=selection.selection,
                        odds_snapshot=selection.odds_snapshot,
                        probability_snapshot=selection.probability_snapshot,
                        q_score_snapshot=selection.q_score_snapshot,
                        edge_snapshot=selection.edge_snapshot,
                        kickoff_at=match.kickoff_at,
                        home_team=match.home_team.name,
                        away_team=match.away_team.name,
                        competition=(
                            match.competition.name
                            if match.competition
                            else str(match.competition_id)
                        ),
                        source_ticket_id=ticket.id,
                        source_ticket_type=ticket_type.value,
                        source_ticket_version=ticket.version,
                        result=getattr(selection, "result", SelectionResult.PENDING),
                    ),
                    ticket_type.value,
                )
            )
    return output


def _ledger_legs(ledger_rows: list[dict]) -> list[tuple[AggregatedLeg, str]]:
    """Normalize the day's published simulation rows into leg entries."""
    output: list[tuple[AggregatedLeg, str]] = []
    for ledger_row in ledger_rows:
        odds = ledger_row.get("odds")
        prediction_ids = ledger_row.get("prediction_ids") or []
        kickoff_raw = ledger_row.get("kickoff_at")
        if not odds or not prediction_ids or not kickoff_raw:
            continue
        try:
            kickoff_at = datetime.fromisoformat(kickoff_raw)
        except ValueError:
            continue
        try:
            result = SelectionResult(ledger_row.get("result") or SelectionResult.PENDING.value)
        except ValueError:
            result = SelectionResult.PENDING
        output.append(
            (
                AggregatedLeg(
                    match_id=ledger_row["match_id"],
                    prediction_id=min(prediction_ids),
                    market=ledger_row["market"],
                    selection=ledger_row["selection"],
                    odds_snapshot=float(odds),
                    # Market-priced sources carry the fair (de-vigged) market
                    # probability separately from the model's own view. Use
                    # the fair probability so the ticket's joint chance and
                    # EV are consistent with the ticket legs beside it.
                    probability_snapshot=(
                        ledger_row.get("published_fair_probability")
                        or ledger_row.get("model_probability")
                    ),
                    q_score_snapshot=ledger_row.get("q_score"),
                    edge_snapshot=ledger_row.get("edge"),
                    kickoff_at=kickoff_at,
                    home_team=ledger_row["home_team"],
                    away_team=ledger_row["away_team"],
                    competition=ledger_row["competition"],
                    source_ticket_id=(
                        min(ledger_row.get("published_ticket_ids") or [])
                        or None
                    ),
                    source_ticket_type=LEDGER_PICK_SOURCE,
                    source_ticket_version=None,
                    result=result,
                ),
                LEDGER_PICK_SOURCE,
            )
        )
    # Kickoff order mirrors the ledger's own daily listing; the stronger
    # q_score breaks ties within the same kickoff slot.
    output.sort(key=lambda item: (item[0].kickoff_at, -(item[0].q_score_snapshot or 0.0)))
    return output


def merged_aggregated_legs(
    source_by_type: dict[TicketType, AccumulatorTicket],
    ledger_rows: list[dict],
) -> list[AggregatedLeg]:
    """Union of Conservative, Balanced and the day's published simulation picks.

    Deduplication is by ``match_id`` (one leg per match, mirroring the
    ``uq_custom_accumulator_one_leg_per_match`` constraint) with the
    conservative-priority conflict policy: Conservative wins over Balanced,
    and ticket legs win over ledger-only picks.
    """
    candidates = _ticket_legs(source_by_type) + _ledger_legs(ledger_rows)
    merged: dict[int, AggregatedLeg] = {}
    output: list[AggregatedLeg] = []
    for leg, _ in candidates:
        if leg.match_id not in merged:
            merged[leg.match_id] = leg
            output.append(leg)
    return output


def aggregated_leg_conflicts(
    source_by_type: dict[TicketType, AccumulatorTicket],
    ledger_rows: list[dict],
) -> set[int]:
    """Match IDs that more than one source wanted, for provenance flags."""
    candidates = _ticket_legs(source_by_type) + _ledger_legs(ledger_rows)
    match_counts: Counter[int] = Counter()
    for leg, _ in candidates:
        match_counts[leg.match_id] += 1
    return {match_id for match_id, count in match_counts.items() if count > 1}


async def aggregated_row_sources_changed(
    db: AsyncSession,
    row: CustomAccumulator,
    target_date: date,
    source_tickets: list[AccumulatorTicket],
) -> bool:
    """Return whether a placed Aggregated row no longer matches its sources.

    Compares the stored legs against a freshly computed union so the watchdog
    re-runs the merge only when a leg would actually change: a republished
    source tier, or a published-simulation pick that arrived after the row was
    built. An identity-only drift (the qualifying combination set moved while
    the legs stayed identical) deliberately does not requeue, because a
    refresh resets a placed row's settlement fields for no visible gain.
    """
    details = row.settlement_details or {}
    source_by_type = {ticket.ticket_type: ticket for ticket in source_tickets}
    required = (TicketType.SAFE, TicketType.BALANCED)
    if any(ticket_type not in source_by_type for ticket_type in required):
        return False
    snapshots = daily_accumulator_source_snapshots(source_by_type, required)
    if (details.get("source_ticket_snapshots") or {}) != snapshots:
        return True
    ledger_rows, _ = await published_simulation_rows(db, target_date)
    expected = {
        (leg.match_id, leg.prediction_id, leg.market, leg.selection, leg.odds_snapshot)
        for leg in merged_aggregated_legs(source_by_type, ledger_rows)
    }
    stored = {
        (leg.match_id, leg.prediction_id, leg.market, leg.selection, leg.odds_snapshot)
        for leg in row.legs
    }
    return stored != expected


def aggregated_pricing_metrics(legs: list[CustomAccumulatorLeg]) -> dict:
    """Joint chance and expected value for an Aggregated ticket.

    Mirrors the builder's market pricing (accumulator_builder._find_best_ticket):
    legs are distinct matches priced at their fair (de-vigged) probability, so
    the joint chance is the product of fair leg probabilities with no
    correlation haircut, and EV = adjusted_probability * combined_odds - 1.
    Metrics are unavailable (None) when any leg lacks a probability snapshot,
    rather than silently understating the chance.
    """
    probabilities: list[float] = []
    for leg in legs:
        probability = leg.probability_snapshot
        if probability is None or probability <= 0:
            return {
                "combined_probability": None,
                "adjusted_probability": None,
                "correlation_penalty": None,
                "expected_value": None,
            }
        probabilities.append(float(probability))
    combined_probability = math.prod(probabilities)
    combined_odds = math.prod(float(leg.odds_snapshot) for leg in legs)
    return {
        "combined_probability": round(combined_probability, 8),
        "adjusted_probability": round(combined_probability, 8),
        "correlation_penalty": 0.0,
        "expected_value": round(combined_probability * combined_odds - 1.0, 6),
    }


async def published_simulation_rows(
    db: AsyncSession, target_date: date
) -> tuple[list[dict], dict]:
    """Return the day's Published · Market × Model · 5% simulation picks.

    These are the gated rows the admin "Published simulation picks" view
    shows: published-ledger picks whose Market × Model combination clears
    the all-time >=5 unique picks and >=5% ROI threshold.
    """
    from app.services.recommendation_ledger import recommendation_pick_ledger

    payload = await recommendation_pick_ledger(db, daily_date=target_date, source="published")
    daily_unique = payload.get("daily_unique") or {}
    simulation = daily_unique.get("published_simulation") or {}
    rows = simulation.get("rows") or []
    identity = {
        "qualifies": bool(simulation.get("qualifies")),
        "qualifying_combinations": sorted(
            f"{entry.get('market')}|{entry.get('model_version')}"
            for entry in simulation.get("qualifying_combinations") or []
        ),
        "pick_ids": sorted(row.get("pick_id") or "" for row in rows),
    }
    return rows, identity


def published_match_ids(details: dict | None) -> set[int]:
    """Match IDs the day's Published simulation wanted, from a stored identity.

    Pick IDs are the canonical ``date|match_id|market|selection`` key written
    by ``published_simulation_rows``, so the second field recovers the match
    without re-running the ledger. Rows built before this helper existed are
    covered the same way, since the key format is part of the stored identity.
    """
    payload = (details or {}).get("published_simulation") or {}
    match_ids: set[int] = set()
    for pick_id in payload.get("pick_ids") or []:
        parts = str(pick_id).split("|")
        if len(parts) >= 2 and parts[1].isdigit():
            match_ids.add(int(parts[1]))
    return match_ids


async def create_aggregated_ticket(db: AsyncSession, target_date: date) -> dict:
    """Create or refresh the Aggregated ticket for a date.

    Aggregated pulls distinct matches from the published Conservative and
    Balanced tickets plus that date's Published simulation picks, with no
    duplicate legs (one leg per match) and conservative-priority conflicts.
    It persists as its own automated ``custom_accumulators`` row so the
    existing Conservative+Balanced daily accumulator stays untouched.
    """
    source_tickets = await get_latest_published_tickets(
        db, target_date, include_internal=False
    )
    source_by_type = {ticket.ticket_type: ticket for ticket in source_tickets}
    required = (TicketType.SAFE, TicketType.BALANCED)
    if any(ticket_type not in source_by_type for ticket_type in required):
        return {
            "status": "waiting_for_source_tickets",
            "target_date": target_date.isoformat(),
            "source_ticket_ids": {},
        }

    source_ticket_ids = {
        ticket_type.value: source_by_type[ticket_type].id for ticket_type in required
    }
    source_ticket_snapshots = daily_accumulator_source_snapshots(source_by_type, required)
    ledger_rows, ledger_identity = await published_simulation_rows(db, target_date)
    legs = merged_aggregated_legs(source_by_type, ledger_rows)
    if not legs:
        return {
            "status": "no_source_selections",
            "target_date": target_date.isoformat(),
            "source_ticket_ids": source_ticket_ids,
        }

    conflicts = aggregated_leg_conflicts(source_by_type, ledger_rows)
    automation_key = f"aggregated:{target_date.isoformat()}"
    settlement_details = {
        "source": AGGREGATED_SOURCE,
        "source_ticket_ids": source_ticket_ids,
        "source_ticket_snapshots": source_ticket_snapshots,
        "published_simulation": ledger_identity,
        "conflict_policy": "conservative_priority",
    }

    existing_rows = (
        await db.execute(
            select(CustomAccumulator)
            .where(CustomAccumulator.automation_key == automation_key)
            .options(selectinload(CustomAccumulator.legs))
        )
    ).scalars().all()
    existing = next(
        (row for row in existing_rows if is_aggregated_ticket(row)), None
    )
    if existing is not None:
        current_details = existing.settlement_details or {}
        current_snapshots = current_details.get("source_ticket_snapshots") or {}
        expected_legs = Counter(
            (
                leg.match_id,
                leg.prediction_id,
                leg.source_ticket_id,
                leg.source_ticket_type,
                leg.source_ticket_version,
                leg.market,
                leg.selection,
                leg.odds_snapshot,
                leg.probability_snapshot,
            )
            for leg in legs
        )
        saved_legs = Counter(
            (
                saved.match_id,
                saved.prediction_id,
                saved.source_ticket_id,
                saved.source_ticket_type,
                saved.source_ticket_version,
                saved.market,
                saved.selection,
                saved.odds_snapshot,
                saved.probability_snapshot,
            )
            for saved in existing.legs
        )
        if (
            current_snapshots == source_ticket_snapshots
            and current_details.get("published_simulation") == ledger_identity
            and saved_legs == expected_legs
        ):
            # Rows built before Aggregated tracking was enabled may still be
            # drafts; place them now so settlement and the portfolio lens
            # pick them up. No-op for placed or settled rows.
            if place_aggregated_row(existing, datetime.now(timezone.utc)):
                await db.flush()
            return {
                "status": "already_exists",
                "target_date": target_date.isoformat(),
                "accumulator_id": existing.id,
                "leg_count": len(existing.legs),
            }
        if existing.status not in {
            CustomAccumulatorStatus.DRAFT,
            CustomAccumulatorStatus.PLACED,
        }:
            return {
                "status": "source_changed_but_locked",
                "target_date": target_date.isoformat(),
                "accumulator_id": existing.id,
                "source_ticket_ids": source_ticket_ids,
            }
        # A source was republished or the qualifying simulation changed after
        # this automatic row was built. Refresh the open row in place so its
        # identity, stake, and placement status survive.
        row = existing
        row.legs.clear()
        row.settlement_details = settlement_details
        row.actual_return = None
        row.settled_at = None
        # Flush the orphaned legs before the rebuild inserts their
        # replacements: a single flush runs the INSERTs ahead of these
        # DELETEs, which trips uq_custom_accumulator_one_leg_per_match.
        await db.flush()
    else:
        row = CustomAccumulator(
            name=f"Aggregated-{target_date.isoformat()}",
            target_date=target_date,
            automation_key=automation_key,
            status=CustomAccumulatorStatus.DRAFT,
            settlement_details=settlement_details,
        )
        db.add(row)
        await db.flush()

    combined_odds = 1.0
    for position, leg in enumerate(legs, start=1):
        combined_odds *= leg.odds_snapshot
        db.add(
            CustomAccumulatorLeg(
                accumulator_id=row.id,
                prediction_id=leg.prediction_id,
                match_id=leg.match_id,
                position=position,
                home_team=leg.home_team,
                away_team=leg.away_team,
                competition=leg.competition,
                kickoff_at=leg.kickoff_at,
                market=leg.market,
                selection=leg.selection,
                odds_snapshot=leg.odds_snapshot,
                probability_snapshot=leg.probability_snapshot,
                q_score_snapshot=leg.q_score_snapshot,
                edge_snapshot=leg.edge_snapshot,
                source_ticket_id=leg.source_ticket_id,
                source_ticket_type=leg.source_ticket_type,
                source_ticket_version=leg.source_ticket_version,
                source_conflict=leg.match_id in conflicts,
                result=leg.result,
            )
        )
    row.combined_odds = round(combined_odds, 4)
    # A refresh of an already-placed row changes its price without passing
    # through placement again, so keep the what-if return in step with it.
    if row.status is CustomAccumulatorStatus.PLACED and row.stake is not None:
        row.potential_return = round(row.stake * row.combined_odds, 4)
    # Track the ticket like the published tiers: auto-place with a flat
    # 1-unit stake so settlement settles it with its matches and portfolio
    # ROI/P&L includes it. No-op when the row is already placed or settled.
    place_aggregated_row(row, datetime.now(timezone.utc))
    await db.flush()
    return {
        "status": "refreshed" if existing is not None else "created",
        "target_date": target_date.isoformat(),
        "accumulator_id": row.id,
        "leg_count": len(legs),
        "ledger_pick_count": len(ledger_rows),
        "source_ticket_ids": source_ticket_ids,
        "stake": row.stake,
    }
