"""Read-only API for immutable published paper tickets."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import case, func, select
from sqlalchemy.orm import selectinload

from app.config import CURRENT_MODEL_VERSION, cat_today, settings
from app.api.security import get_optional_current_user, require_authenticated_user, require_research_access
from app.database import get_db
from app.models import (
    AccumulatorTicket,
    CustomAccumulator,
    CustomAccumulatorLeg,
    Match,
    PipelineRun,
    TicketGeneration,
    TicketSelection,
    TicketStatus,
    TicketType,
    RunStatus,
)
from app.services.accumulator_builder import PUBLIC_TICKET_TYPES as BUILDER_PUBLIC_TICKET_TYPES
from app.services.daily_accumulator import (
    AGGREGATED_SOURCE,
    LEDGER_PICK_SOURCE,
    aggregated_pricing_metrics,
    is_aggregated_ticket,
    published_match_ids,
)
from app.services.ticket_publisher import get_latest_published_tickets, get_ticket_by_id
from app.services.pipeline_tracker import infer_pipeline_run_type
from app.services.ticket_visibility import (
    admin_only_ticket_types,
    is_admin_only,
    public_ticket_types,
    reader_ticket_types,
)

router = APIRouter(prefix="/tickets", tags=["tickets"])


PUBLIC_TICKET_TYPES = list(BUILDER_PUBLIC_TICKET_TYPES)
TICKET_NAMES = {
    TicketType.SAFE: "Conservative",
    TicketType.BALANCED: "Balanced",
    TicketType.HIGH_ODDS: "High Odds",
    TicketType.BEST_VALUE: "Best Value",
}


def _can_reveal(user) -> bool:
    # Direct service-level calls are trusted; HTTP requests resolve this dependency
    # to None or an actual User before reaching the handler.
    if hasattr(user, "dependency"):
        return True
    return bool(user and (getattr(user, "role", None) == "admin" or getattr(user, "plan", None) == "pro"))


def _is_admin(user) -> bool:
    """Administrator gate for observation-only tiers.

    Direct service-level calls keep the trusted behaviour used by the test
    suite; resolved HTTP users must carry the admin role.
    """
    if hasattr(user, "dependency"):
        return True
    return bool(user and getattr(user, "role", None) == "admin")


async def require_internal_ticket_access(
    request: Request,
    include_internal: bool = Query(default=False),
    x_research_key: str | None = Header(default=None),
    user=Depends(get_optional_current_user),
) -> None:
    """Require the research key when an internal ticket stream is requested."""
    if include_internal:
        await require_research_access(request, x_research_key, user)


class LegOut(BaseModel):
    model_config = {"protected_namespaces": ()}
    selection_id: int
    prediction_id: int
    match_id: int
    home_team: str
    away_team: str
    competition: str
    kickoff_at: str
    market: str
    selection: str
    model_probability: float | None
    model_agreement: Optional[float]
    best_odds: float | None
    q_score: float | None
    q_grade: str | None
    edge: Optional[float]
    expected_value: Optional[float]
    source_odds_at: Optional[str]
    source_odds_id: Optional[int] = None
    source_bookmaker: Optional[str] = None
    decision_at: Optional[str] = None
    decision_snapshot: dict | None = None
    decision_snapshot_hash: Optional[str] = None
    result: str
    match_status: str
    home_goals: Optional[int]
    away_goals: Optional[int]
    live_phase: Optional[str]
    elapsed_minutes: Optional[int]
    selection_settled_at: Optional[str]
    locked_fields: list[str] = Field(default_factory=list)


class TicketOut(BaseModel):
    model_config = {"protected_namespaces": ()}
    ticket_id: int
    ticket_type: str
    name: str
    status: str
    version: int
    legs: list[LegOut]
    combined_odds: float | None
    combined_probability: float | None
    adjusted_probability: float | None
    correlation_penalty: float | None
    expected_value: float | None
    risk_score: float | None
    confidence_score: float | None
    avg_q_score: float | None
    avg_edge: Optional[float]
    model_version: str
    published_at: str
    publication_timing: Literal["pre_kickoff", "post_kickoff", "unknown"]
    publication_hash: str
    relaxed_tier: bool
    relaxation_level: int
    horizon_days: int = 0
    # "market": legs priced at the bookmaker's de-vigged probability (no value
    # claimed); "model": the original edge-seeking research pricing.
    pricing: str = "model"
    internal_only: bool
    result: Optional[str]
    profit_loss: Optional[float]
    settled_at: Optional[str]
    settlement_source: Optional[str]
    settlement_version: Optional[int]
    locked_fields: list[str] = Field(default_factory=list)


class PublicProofLegOut(BaseModel):
    position: int
    home_team: str
    away_team: str
    competition: str
    kickoff_at: str
    market: str
    selection: str
    result: str
    match_status: str
    home_goals: Optional[int]
    away_goals: Optional[int]


class PublicProofTicketOut(BaseModel):
    ticket_id: int
    target_date: str
    ticket_type: str
    name: str
    combined_odds: float
    published_at: str
    publication_timing: Literal["pre_kickoff", "post_kickoff", "unknown"]
    result: Optional[str]
    profit_units: Optional[float]
    settled_at: Optional[str]
    legs: list[PublicProofLegOut]


class PublicProofEquityPointOut(BaseModel):
    date: str
    cumulative_units: float


class PublicProofTierOut(BaseModel):
    ticket_type: str
    name: str
    settled: int
    won: int
    lost: int
    void: int
    win_rate: Optional[float]
    staked_units: float
    profit_units: float
    roi: Optional[float]
    equity: list[PublicProofEquityPointOut] = Field(default_factory=list)
    recent_tickets: list[PublicProofTicketOut] = Field(default_factory=list)


class PublicProofOut(BaseModel):
    days: Optional[int]
    sample_size: int
    first_settled_date: Optional[str]
    last_settled_date: Optional[str]
    tiers: list[PublicProofTierOut]
    latest_ticket: Optional[PublicProofTicketOut]
    generated_at: str


class AggregatedLegOut(BaseModel):
    model_config = {"protected_namespaces": ()}
    position: int
    prediction_id: int
    match_id: int
    home_team: str
    away_team: str
    competition: str
    kickoff_at: str
    market: str
    selection: str
    odds_snapshot: float
    result: str
    source_ticket_type: Optional[str]
    source_conflict: bool
    # True when the day's Published simulation also selected this match, so the
    # card can show the overlap the merge deduplicated rather than leaving it
    # invisible.
    also_published: bool = False


class AggregatedTicketOut(BaseModel):
    """The automated Aggregated ticket (Conservative ∪ Balanced ∪ ledger picks).

    Admin-only: its third source is the admin-only published simulation picks
    from the recommendation ledger.
    """

    accumulator_id: int
    name: str
    target_date: str
    status: str
    # Actual flat model stake used for settlement and portfolio accounting.
    stake: Optional[float] = None
    combined_odds: float
    combined_probability: Optional[float] = None
    adjusted_probability: Optional[float] = None
    correlation_penalty: Optional[float] = None
    expected_value: Optional[float] = None
    leg_count: int
    ledger_pick_legs: int
    source_ticket_snapshots: dict = Field(default_factory=dict)
    legs: list[AggregatedLegOut]


class DailyTicketsOut(BaseModel):
    target_date: str
    qualified_pool: int
    # ``qualified_pool`` is the strict same-day candidate pool. A thin slate
    # may still publish through the bounded relaxation/rolling-horizon policy;
    # expose that context so a non-zero ticket count is not misread as a
    # contradiction.
    horizon_pool: int = 0
    effective_candidate_pool: int = 0
    horizon_dates: list[str] = Field(default_factory=list)
    relaxed_ticket_types: dict[str, int] = Field(default_factory=dict)
    horizon_ticket_types: dict[str, int] = Field(default_factory=dict)
    generation_id: Optional[int] = None
    generation_status: Optional[str] = None
    generated_ticket_count: int = 0
    missing_public_ticket_types: list[str] = Field(default_factory=list)
    # Tiers reserved for administrator monitoring in the current policy. Empty
    # for non-admins, who must not even learn which tier was withheld.
    observation_only_ticket_types: list[str] = Field(default_factory=list)
    # How this day's generation priced legs ("market"/"model"); lets the UI
    # describe an empty tier by the rules actually applied.
    pricing: str = "model"
    selection_diagnostics: dict[str, dict] = Field(default_factory=dict)
    pipeline_run_id: Optional[int] = None
    pipeline_status: Optional[str] = None
    pipeline_current_stage: Optional[str] = None
    pipeline_trigger_source: Optional[str] = None
    pipeline_started_at: Optional[str] = None
    pipeline_completed_at: Optional[str] = None
    pipeline_error: Optional[str] = None
    conservative: Optional[TicketOut]
    balanced: Optional[TicketOut]
    high_odds: Optional[TicketOut]
    aggregated: Optional[AggregatedTicketOut] = None
    superseded_versions: list[TicketHistoryOut] = Field(default_factory=list)


class TicketHistoryOut(BaseModel):
    model_config = {"protected_namespaces": ()}
    ticket_id: int
    target_date: str
    ticket_type: str
    name: str
    status: str
    version: int
    leg_count: int
    combined_odds: float | None
    adjusted_probability: float | None
    risk_score: float | None
    avg_q_score: float | None
    model_version: str
    published_at: str
    publication_timing: Literal["pre_kickoff", "post_kickoff", "unknown"]
    publication_hash: str
    relaxed_tier: bool
    pricing: str = "model"
    internal_only: bool
    result: Optional[str]
    stake: Optional[float]
    return_amount: Optional[float]
    profit_loss: Optional[float]
    settled_at: Optional[str]
    locked_fields: list[str] = Field(default_factory=list)


class MatchHistoryOut(BaseModel):
    match_id: int
    target_date: str
    kickoff_at: str
    home_team: str
    away_team: str
    competition: str
    status: str
    live_phase: Optional[str]
    elapsed_minutes: Optional[int]
    home_goals: Optional[int]
    away_goals: Optional[int]
    outcome: Optional[str]
    ticket_types: list[str]
    selections: list[str]
    selection_evidence: list[dict]


async def _aggregated_ticket(
    db: AsyncSession, target: date
) -> Optional[AggregatedTicketOut]:
    """Load the automated Aggregated row for a date, if it exists."""
    result = await db.execute(
        select(CustomAccumulator)
        .where(CustomAccumulator.automation_key == f"aggregated:{target.isoformat()}")
        .options(selectinload(CustomAccumulator.legs))
    )
    row = next(
        (candidate for candidate in result.scalars().all() if is_aggregated_ticket(candidate)),
        None,
    )
    if row is None:
        return None
    details = row.settlement_details or {}
    metrics = aggregated_pricing_metrics(row.legs)
    published_matches = published_match_ids(details)
    return AggregatedTicketOut(
        accumulator_id=row.id,
        name=row.name,
        target_date=row.target_date.isoformat(),
        status=row.status.value if hasattr(row.status, "value") else str(row.status),
        stake=row.stake,
        combined_odds=round(row.combined_odds, 4),
        combined_probability=metrics["combined_probability"],
        adjusted_probability=metrics["adjusted_probability"],
        correlation_penalty=metrics["correlation_penalty"],
        expected_value=metrics["expected_value"],
        leg_count=len(row.legs),
        ledger_pick_legs=sum(
            1 for leg in row.legs if leg.source_ticket_type == LEDGER_PICK_SOURCE
        ),
        source_ticket_snapshots=dict(details.get("source_ticket_snapshots") or {}),
        legs=[
            AggregatedLegOut(
                position=leg.position,
                prediction_id=leg.prediction_id,
                match_id=leg.match_id,
                home_team=leg.home_team,
                away_team=leg.away_team,
                competition=leg.competition,
                kickoff_at=leg.kickoff_at.isoformat(),
                market=leg.market,
                selection=leg.selection,
                odds_snapshot=leg.odds_snapshot,
                result=leg.result.value if hasattr(leg.result, "value") else str(leg.result),
                source_ticket_type=leg.source_ticket_type,
                source_conflict=leg.source_conflict,
                also_published=leg.match_id in published_matches,
            )
            for leg in row.legs
        ],
    )


@router.get("/daily", response_model=DailyTicketsOut)
async def get_daily_tickets(
    date: Optional[date] = Query(default=None, description="Target date (default: today)"),
    db: AsyncSession = Depends(get_db),
    include_internal: bool = Query(default=False),
    _: None = Depends(require_internal_ticket_access),
    user=Depends(require_authenticated_user),
):
    """Return latest persisted versions. This endpoint never regenerates tickets."""
    target = date or cat_today()
    rows = await get_latest_published_tickets(db, target, include_internal=include_internal)
    reveal = _can_reveal(user)
    admin = _is_admin(user)
    hidden_types = admin_only_ticket_types()
    mapped = {
        ticket.ticket_type: _ticket(ticket, reveal=reveal)
        for ticket in rows
        if admin or ticket.ticket_type not in hidden_types
    }
    generation_result = await db.execute(
        select(TicketGeneration)
        .where(TicketGeneration.target_date == target)
        .order_by((TicketGeneration.output_count > 0).desc(),
                  case((TicketGeneration.output_count > 0, TicketGeneration.id),
                       else_=-TicketGeneration.id).asc())
        .limit(1)
    )
    latest_generation = generation_result.scalar_one_or_none()
    # A generation can legitimately publish no ticket. Read its persisted input
    # count directly instead of deriving it from child ticket rows that do not
    # exist in that case.
    qualified_pool = (
        latest_generation.input_count
        if latest_generation is not None
        else max((ticket.generation.input_count for ticket in rows), default=0)
    )
    publication_summary = (
        (latest_generation.config_snapshot or {}).get("publication_summary", {})
        if latest_generation is not None
        else {}
    )
    selection_diagnostics = (
        (latest_generation.config_snapshot or {}).get("selection_diagnostics", {})
        if latest_generation is not None
        else {}
    )
    horizon_diagnostics = selection_diagnostics.get("horizon", {})
    horizon_pool = int(horizon_diagnostics.get("horizon_pool_count", 0) or 0)
    pipeline_result = await db.execute(
        select(PipelineRun)
        .where(PipelineRun.target_date == target)
        .options(selectinload(PipelineRun.stages))
        .order_by(PipelineRun.id.desc())
    )
    latest_daily_pipeline = next(
        (
            run
            for run in pipeline_result.scalars().all()
            if infer_pipeline_run_type(run) == "daily_pipeline"
        ),
        None,
    )
    published_types = set(publication_summary.get("published_ticket_types", []))
    public_published = len(published_types.intersection(
        {ticket_type.value for ticket_type in PUBLIC_TICKET_TYPES}
    ))
    metadata_inconsistent = bool(
        latest_generation
        and (
            latest_generation.status == RunStatus.FAILED
            or public_published == 0
        )
    )
    pipeline_blocked = bool(
        latest_daily_pipeline
        and latest_daily_pipeline.status == RunStatus.FAILED
    )
    publication_blocked = metadata_inconsistent or pipeline_blocked
    if publication_blocked:
        # Never fall back to an older ticket when the current daily attempt is
        # below the configured publication minimum or failed. Historical rows
        # remain available through the history endpoint for audit.
        mapped = {}
    # Generation metadata describes every published tier. Strip observation-only
    # tiers for non-admins so a hidden cohort cannot be inferred from counts or
    # diagnostic keys.
    missing_types = list(publication_summary.get("missing_public_ticket_types", []))
    relaxed_types = dict(publication_summary.get("relaxed_ticket_types", {}) or {})
    horizon_types = dict(publication_summary.get("horizon_ticket_types", {}) or {})
    if admin:
        generated_count = (
            (0 if publication_blocked else latest_generation.output_count)
            if latest_generation
            else (0 if publication_blocked else len(rows))
        )
    else:
        generated_count = len(mapped)
        hidden_values = {item.value for item in hidden_types}
        missing_types = [item for item in missing_types if item not in hidden_values]
        relaxed_types = {key: value for key, value in relaxed_types.items() if key not in hidden_values}
        horizon_types = {key: value for key, value in horizon_types.items() if key not in hidden_values}
    # This supplemental history is returned alongside the public daily cards.
    # It must observe the same entitlement boundary as ``rows`` above: an
    # internal-only ticket is not harmless merely because its legs are redacted.
    # Its existence, tier, hash and settlement state are research information.
    visible_ticket_types = reader_ticket_types(include_internal, admin=admin)
    history_result = await db.execute(
        select(AccumulatorTicket)
        .where(
            AccumulatorTicket.target_date == target,
            AccumulatorTicket.ticket_type.in_(visible_ticket_types),
            AccumulatorTicket.status.in_([TicketStatus.PUBLISHED, TicketStatus.SETTLED, TicketStatus.VOID]),
        )
        .options(selectinload(AccumulatorTicket.selections), selectinload(AccumulatorTicket.results))
        .order_by(AccumulatorTicket.ticket_type, AccumulatorTicket.version.desc())
    )
    latest_ids = {ticket.ticket_id for ticket in mapped.values() if ticket}
    superseded = [] if publication_blocked else [
        _history_ticket(ticket, reveal=reveal)
        for ticket in history_result.scalars().all()
        if ticket.id not in latest_ids
    ]
    return DailyTicketsOut(
        target_date=target.isoformat(),
        qualified_pool=qualified_pool,
        generation_id=latest_generation.id if latest_generation else None,
        generation_status=(
            latest_generation.status.value if latest_generation else None
        ),
        generated_ticket_count=generated_count,
        missing_public_ticket_types=missing_types,
        observation_only_ticket_types=(
            sorted(item.value for item in hidden_types) if admin else []
        ),
        pricing=(
            (latest_generation.config_snapshot or {}).get("pricing") or "model"
            if latest_generation is not None
            else settings.leg_probability_source
        ),
        horizon_pool=horizon_pool,
        effective_candidate_pool=qualified_pool + horizon_pool,
        horizon_dates=list(horizon_diagnostics.get("horizon_dates", []) or []),
        relaxed_ticket_types=relaxed_types,
        horizon_ticket_types=horizon_types,
        selection_diagnostics={
            key: value
            for key, value in (
                selection_diagnostics
            ).items()
            if key != "best_value"
        },
        pipeline_run_id=latest_daily_pipeline.id if latest_daily_pipeline else None,
        pipeline_status=(
            latest_daily_pipeline.status.value if latest_daily_pipeline else None
        ),
        pipeline_current_stage=(
            latest_daily_pipeline.current_stage if latest_daily_pipeline else None
        ),
        pipeline_trigger_source=(
            (latest_daily_pipeline.run_details or {}).get("trigger_source")
            if latest_daily_pipeline
            else None
        ),
        pipeline_started_at=(
            latest_daily_pipeline.started_at.isoformat()
            if latest_daily_pipeline and latest_daily_pipeline.started_at
            else None
        ),
        pipeline_completed_at=(
            latest_daily_pipeline.completed_at.isoformat()
            if latest_daily_pipeline and latest_daily_pipeline.completed_at
            else None
        ),
        pipeline_error=(
            latest_daily_pipeline.error_details if latest_daily_pipeline else None
        ),
        conservative=mapped.get(TicketType.SAFE),
        balanced=mapped.get(TicketType.BALANCED),
        high_odds=None,
        aggregated=await _aggregated_ticket(db, target) if admin else None,
        superseded_versions=superseded,
    )


@router.get("/history", response_model=list[TicketHistoryOut])
async def get_ticket_history(
    limit: int = Query(default=100, ge=1, le=200),
    include_internal: bool = Query(default=False),
    include_superseded: bool = Query(
        default=False,
        description="Include every immutable published version instead of latest cohorts only",
    ),
    db: AsyncSession = Depends(get_db),
    _: None = Depends(require_internal_ticket_access),
    user=Depends(require_authenticated_user),
):
    """Return immutable ticket history, latest cohorts by default."""
    admin = _is_admin(user)
    ticket_types = reader_ticket_types(include_internal, admin=admin)
    if include_superseded:
        result = await db.execute(
            select(AccumulatorTicket)
            .where(
                AccumulatorTicket.ticket_type.in_(ticket_types),
                AccumulatorTicket.status.in_([
                    TicketStatus.PUBLISHED,
                    TicketStatus.SETTLED,
                    TicketStatus.VOID,
                ]),
            )
            .options(
                selectinload(AccumulatorTicket.selections).selectinload(TicketSelection.match),
                selectinload(AccumulatorTicket.results),
            )
            .order_by(
                AccumulatorTicket.target_date.desc(),
                AccumulatorTicket.ticket_type,
                AccumulatorTicket.version.desc(),
            )
            .limit(limit)
        )
        reveal = _can_reveal(user)
        return [
            _history_ticket(ticket) if reveal else _history_ticket(ticket, reveal=False)
            for ticket in result.scalars().all()
        ]

    latest_versions = (
        select(
            AccumulatorTicket.target_date.label("target_date"),
            AccumulatorTicket.ticket_type.label("ticket_type"),
            func.max(AccumulatorTicket.version).label("version"),
        )
        .where(
            AccumulatorTicket.ticket_type.in_(ticket_types),
            AccumulatorTicket.status.in_([TicketStatus.PUBLISHED, TicketStatus.SETTLED, TicketStatus.VOID]),
        )
        .group_by(AccumulatorTicket.target_date, AccumulatorTicket.ticket_type)
        .subquery()
    )
    result = await db.execute(
        select(AccumulatorTicket)
        .join(
            latest_versions,
            (AccumulatorTicket.target_date == latest_versions.c.target_date)
            & (AccumulatorTicket.ticket_type == latest_versions.c.ticket_type)
            & (AccumulatorTicket.version == latest_versions.c.version),
        )
        .options(
            selectinload(AccumulatorTicket.selections).selectinload(TicketSelection.match),
            selectinload(AccumulatorTicket.results),
        )
        .order_by(AccumulatorTicket.target_date.desc(), AccumulatorTicket.ticket_type)
        .limit(limit)
    )
    reveal = _can_reveal(user)
    return [
        _history_ticket(ticket) if reveal else _history_ticket(ticket, reveal=False)
        for ticket in result.scalars().all()
    ]


@router.get("/tracker-meta")
async def get_tracker_meta(_: None = Depends(require_authenticated_user)):
    """Read-only Tracker defaults, without opening the research analytics API.

    Observation-only tiers are policy, not user data, so every signed-in reader
    may know which tiers are excluded from the portfolio summary. Actual tier
    rows remain filtered by ``reader_ticket_types`` in the history endpoints.
    """
    return {
        "current_model_version": CURRENT_MODEL_VERSION,
        "observation_only": {
            "ticket_types": [tier.value for tier in admin_only_ticket_types()],
        },
    }


@router.get("/matches/history", response_model=list[MatchHistoryOut])
async def get_match_history(
    limit: int = Query(default=500, ge=1, le=2000),
    db: AsyncSession = Depends(get_db),
    user=Depends(require_authenticated_user),
):
    """Return one match record per published match, with its latest outcomes."""
    match_ticket_types = reader_ticket_types(False, admin=_is_admin(user))
    latest_versions = (
        select(AccumulatorTicket.target_date, AccumulatorTicket.ticket_type, func.max(AccumulatorTicket.version).label("version"))
        .where(
            AccumulatorTicket.ticket_type.in_(match_ticket_types),
            AccumulatorTicket.status.in_([TicketStatus.PUBLISHED, TicketStatus.SETTLED, TicketStatus.VOID]),
        )
        .group_by(AccumulatorTicket.target_date, AccumulatorTicket.ticket_type).subquery()
    )
    result = await db.execute(
        select(AccumulatorTicket).join(latest_versions,
            (AccumulatorTicket.target_date == latest_versions.c.target_date) &
            (AccumulatorTicket.ticket_type == latest_versions.c.ticket_type) &
            (AccumulatorTicket.version == latest_versions.c.version))
        .options(selectinload(AccumulatorTicket.selections).selectinload(TicketSelection.match).selectinload(Match.home_team),
                 selectinload(AccumulatorTicket.selections).selectinload(TicketSelection.match).selectinload(Match.away_team),
                 selectinload(AccumulatorTicket.selections).selectinload(TicketSelection.match).selectinload(Match.competition),
                 selectinload(AccumulatorTicket.selections).selectinload(TicketSelection.prediction))
        .order_by(AccumulatorTicket.target_date.desc()).limit(limit)
    )
    grouped: dict[int, dict] = {}
    for ticket in result.scalars().all():
        for selection in ticket.selections:
            match = selection.match
            item = grouped.setdefault(match.id, {"match_id": match.id, "target_date": match.kickoff_at.date().isoformat(), "kickoff_at": match.kickoff_at.isoformat(), "home_team": match.home_team.name, "away_team": match.away_team.name, "competition": match.competition.name, "status": match.status.value, "live_phase": match.live_phase, "elapsed_minutes": match.elapsed_minutes, "home_goals": match.home_goals, "away_goals": match.away_goals, "outcome": None, "ticket_types": [], "selections": [], "selection_evidence": []})
            if ticket.ticket_type.value not in item["ticket_types"]: item["ticket_types"].append(ticket.ticket_type.value)
            if selection.selection not in item["selections"]: item["selections"].append(selection.selection)
            if not any(row["market"] == selection.market and row["selection"] == selection.selection for row in item["selection_evidence"]):
                # "probability" is what was published; "pricing" says whether it
                # is the model's estimate or the de-vigged market price.
                item["selection_evidence"].append({"market": selection.market, "selection": selection.selection, "model_probability": selection.probability_snapshot, "pricing": _ticket_pricing(ticket), "model_spread": selection.prediction.model_agreement if selection.prediction else None, "odds": selection.odds_snapshot, "q_score": selection.q_score_snapshot, "edge": selection.edge_snapshot, "odds_captured_at": selection.source_odds_at.isoformat() if selection.source_odds_at else None, "result": selection.result.value})
            if selection.result is not None:
                if item["outcome"] is None:
                    item["outcome"] = selection.result.value
                elif item["outcome"] != selection.result.value:
                    item["outcome"] = "mixed"
    return sorted(grouped.values(), key=lambda item: (item["target_date"], item["kickoff_at"]), reverse=True)


def _public_proof_leg(selection: TicketSelection) -> PublicProofLegOut:
    match = selection.match
    return PublicProofLegOut(
        position=selection.position,
        home_team=match.home_team.name,
        away_team=match.away_team.name,
        competition=match.competition.name if match.competition else str(match.competition_id),
        kickoff_at=match.kickoff_at.isoformat(),
        market=selection.market,
        selection=selection.selection,
        result=selection.result.value,
        match_status=match.status.value,
        home_goals=match.home_goals,
        away_goals=match.away_goals,
    )


def _proof_ticket(ticket: AccumulatorTicket) -> PublicProofTicketOut:
    latest_result = max(ticket.results, key=lambda item: item.version, default=None)
    profit = getattr(latest_result, "profit_loss", None) if latest_result else None
    if latest_result is not None and profit is None:
        stake = getattr(latest_result, "stake", None)
        returned = getattr(latest_result, "return_amount", None)
        if stake is not None and returned is not None:
            profit = returned - stake
    return PublicProofTicketOut(
        ticket_id=ticket.id,
        target_date=ticket.target_date.isoformat(),
        ticket_type=ticket.ticket_type.value,
        name=TICKET_NAMES[ticket.ticket_type],
        combined_odds=ticket.combined_odds,
        published_at=ticket.published_at.isoformat() if ticket.published_at else "",
        publication_timing=_ticket_publication_timing(ticket),
        result=latest_result.result.value if latest_result else None,
        profit_units=round(profit, 2) if profit is not None else None,
        settled_at=latest_result.settled_at.isoformat() if latest_result and latest_result.settled_at else None,
        legs=[
            _public_proof_leg(selection)
            for selection in sorted(ticket.selections, key=lambda item: item.position)
        ],
    )


@router.get("/public-proof", response_model=PublicProofOut)
async def get_public_proof(
    db: AsyncSession = Depends(get_db),
    days: Annotated[Optional[int], Query(ge=1, le=365)] = None,
):
    """Return a read-only settled-record sample for the public landing page.

    ``days`` limits the window to the most recent calendar days. Only public
    ticket tiers are counted. Per-leg odds, model probability, Q score and
    decision evidence stay behind the paid workspace boundary. Observation-only
    tiers (Balanced while ``balanced_tier_admin_only`` is on; off by default
    since 2026-12-13) never appear on this unauthenticated surface.
    """
    proof_ticket_types = public_ticket_types()
    latest_versions = (
        select(
            AccumulatorTicket.target_date.label("target_date"),
            AccumulatorTicket.ticket_type.label("ticket_type"),
            func.max(AccumulatorTicket.version).label("version"),
        )
        .where(
            AccumulatorTicket.ticket_type.in_(proof_ticket_types),
            AccumulatorTicket.status == TicketStatus.SETTLED,
        )
        .group_by(AccumulatorTicket.target_date, AccumulatorTicket.ticket_type)
        .subquery()
    )
    latest_join = (
        (AccumulatorTicket.target_date == latest_versions.c.target_date)
        & (AccumulatorTicket.ticket_type == latest_versions.c.ticket_type)
        & (AccumulatorTicket.version == latest_versions.c.version)
    )

    settled_query = (
        select(AccumulatorTicket)
        .join(latest_versions, latest_join)
        .where(AccumulatorTicket.status == TicketStatus.SETTLED)
        .options(
            selectinload(AccumulatorTicket.results),
            selectinload(AccumulatorTicket.selections)
            .selectinload(TicketSelection.match)
            .selectinload(Match.home_team),
            selectinload(AccumulatorTicket.selections)
            .selectinload(TicketSelection.match)
            .selectinload(Match.away_team),
            selectinload(AccumulatorTicket.selections)
            .selectinload(TicketSelection.match)
            .selectinload(Match.competition),
        )
        .order_by(
            AccumulatorTicket.target_date.desc(),
            AccumulatorTicket.published_at.desc(),
            AccumulatorTicket.id.desc(),
        )
    )
    if days is not None:
        settled_query = settled_query.where(
            AccumulatorTicket.target_date >= cat_today() - timedelta(days=days - 1)
        )

    settled_rows = (await db.execute(settled_query)).scalars().all()

    visible_proof_types = set(proof_ticket_types)
    tier_totals: dict[str, dict] = {}
    settled_dates: list[date] = []
    for ticket in settled_rows:
        if ticket.ticket_type not in visible_proof_types:
            continue
        latest_result = max(ticket.results, key=lambda item: item.version, default=None)
        if latest_result is None:
            continue
        entry = tier_totals.setdefault(
            ticket.ticket_type.value,
            {"settled": 0, "won": 0, "lost": 0, "void": 0, "profit": 0.0, "daily": {}, "recent": []},
        )
        entry["settled"] += 1
        result_value = latest_result.result.value
        if result_value == "won":
            entry["won"] += 1
        elif result_value == "lost":
            entry["lost"] += 1
        else:
            entry["void"] += 1
        profit = getattr(latest_result, "profit_loss", None)
        if profit is None:
            stake = getattr(latest_result, "stake", None)
            returned = getattr(latest_result, "return_amount", None)
            profit = (returned - stake) if stake is not None and returned is not None else 0.0
        entry["profit"] += float(profit)
        entry["daily"][ticket.target_date] = entry["daily"].get(ticket.target_date, 0.0) + float(profit)
        if len(entry["recent"]) < 5:
            entry["recent"].append(_proof_ticket(ticket))
        settled_dates.append(ticket.target_date)

    tiers: list[PublicProofTierOut] = []
    for ticket_type in proof_ticket_types:
        counts = tier_totals.get(ticket_type.value)
        if not counts:
            continue
        decided = counts["won"] + counts["lost"]
        # A void stake is returned, so only won/lost tickets count as turnover.
        staked = float(decided)
        profit = counts["profit"]
        running = 0.0
        equity: list[PublicProofEquityPointOut] = []
        for point_date in sorted(counts["daily"]):
            running += counts["daily"][point_date]
            equity.append(
                PublicProofEquityPointOut(
                    date=point_date.isoformat(),
                    cumulative_units=round(running, 2),
                )
            )
        tiers.append(
            PublicProofTierOut(
                ticket_type=ticket_type.value,
                name=TICKET_NAMES[ticket_type],
                settled=counts["settled"],
                won=counts["won"],
                lost=counts["lost"],
                void=counts["void"],
                win_rate=(counts["won"] / decided) if decided else None,
                staked_units=staked,
                profit_units=round(profit, 2),
                roi=round(profit / staked, 4) if staked else None,
                equity=equity,
                recent_tickets=counts["recent"],
            )
        )

    visible_settled_rows = [
        ticket for ticket in settled_rows if ticket.ticket_type in visible_proof_types
    ]
    sample_ticket = None
    for ticket in visible_settled_rows:
        latest_result = max(ticket.results, key=lambda item: item.version, default=None)
        if latest_result is not None and latest_result.result.value in {"won", "lost"}:
            sample_ticket = ticket
            break
    if sample_ticket is None and visible_settled_rows:
        sample_ticket = visible_settled_rows[0]

    return PublicProofOut(
        days=days,
        sample_size=sum(counts["settled"] for counts in tier_totals.values()),
        first_settled_date=min(settled_dates).isoformat() if settled_dates else None,
        last_settled_date=max(settled_dates).isoformat() if settled_dates else None,
        tiers=tiers,
        latest_ticket=_proof_ticket(sample_ticket) if sample_ticket is not None else None,
        generated_at=datetime.now(timezone.utc).isoformat(),
    )


@router.get("/{ticket_id}", response_model=TicketOut)
async def get_ticket(
    ticket_id: int,
    request: Request,
    x_research_key: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
    user=Depends(require_authenticated_user),
):
    ticket = await get_ticket_by_id(db, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found")
    if is_admin_only(ticket.ticket_type) and not _is_admin(user):
        # Observation-only tiers are indistinguishable from missing to every
        # non-admin reader, including a direct ticket-ID request.
        raise HTTPException(status_code=404, detail="Ticket not found")
    if ticket.ticket_type in {TicketType.BEST_VALUE, TicketType.HIGH_ODDS} and not _can_reveal(user):
        await require_research_access(request, x_research_key, user)
    reveal = _can_reveal(user)
    return _ticket(ticket, reveal=reveal)


def _ticket(ticket: AccumulatorTicket, *, reveal: bool = True) -> TicketOut:
    latest_result = max(ticket.results, key=lambda item: item.version, default=None)
    locked = [] if reveal else ["probability", "odds", "q_score", "edge", "expected_value", "risk_score"]
    return TicketOut(
        ticket_id=ticket.id,
        ticket_type=ticket.ticket_type.value,
        name=TICKET_NAMES[ticket.ticket_type],
        status=ticket.status.value,
        version=ticket.version,
        legs=[_leg(selection, reveal=reveal) for selection in ticket.selections],
        combined_odds=ticket.combined_odds if reveal else None,
        combined_probability=ticket.combined_probability if reveal else None,
        adjusted_probability=ticket.adjusted_probability if reveal else None,
        correlation_penalty=ticket.correlation_penalty if reveal else None,
        expected_value=ticket.expected_value if reveal else None,
        risk_score=ticket.risk_score if reveal else None,
        confidence_score=ticket.confidence_score if reveal else None,
        avg_q_score=ticket.average_q_score if reveal else None,
        avg_edge=ticket.average_edge if reveal else None,
        model_version=ticket.model_version,
        published_at=ticket.published_at.isoformat(),
        publication_timing=_ticket_publication_timing(ticket),
        publication_hash=ticket.publication_hash,
        relaxed_tier=ticket.relaxed_tier,
        relaxation_level=ticket.relaxation_level,
        horizon_days=ticket.horizon_days or 0,
        pricing=_ticket_pricing(ticket),
        internal_only=(
            ticket.ticket_type in {TicketType.BEST_VALUE, TicketType.HIGH_ODDS}
            or is_admin_only(ticket.ticket_type)
        ),
        result=latest_result.result.value if latest_result else None,
        profit_loss=latest_result.profit_loss if latest_result else None,
        settled_at=latest_result.settled_at.isoformat() if latest_result else None,
        settlement_source=latest_result.source if latest_result else None,
        settlement_version=latest_result.version if latest_result else None,
        locked_fields=locked,
    )


def _ticket_publication_timing(
    ticket: AccumulatorTicket,
) -> Literal["pre_kickoff", "post_kickoff", "unknown"]:
    """Classify the immutable publication time against the earliest leg kickoff."""
    kickoffs = [
        selection.match.kickoff_at
        for selection in ticket.selections
        if selection.match is not None and selection.match.kickoff_at is not None
    ]
    if not kickoffs or ticket.published_at is None:
        return "unknown"

    def as_utc(value):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    earliest_kickoff = min(kickoffs, key=as_utc)
    return "pre_kickoff" if as_utc(ticket.published_at) < as_utc(earliest_kickoff) else "post_kickoff"


def _ticket_pricing(ticket: AccumulatorTicket) -> str:
    """How the ticket's legs were priced; tickets before the column are model-priced."""
    return getattr(ticket, "pricing", None) or "model"


def _history_ticket(ticket: AccumulatorTicket, *, reveal: bool = True) -> TicketHistoryOut:
    latest_result = max(ticket.results, key=lambda item: item.version, default=None)
    return TicketHistoryOut(
        ticket_id=ticket.id,
        target_date=ticket.target_date.isoformat(),
        ticket_type=ticket.ticket_type.value,
        name=TICKET_NAMES[ticket.ticket_type],
        status=ticket.status.value,
        version=ticket.version,
        leg_count=len(ticket.selections),
        combined_odds=ticket.combined_odds if reveal else None,
        adjusted_probability=ticket.adjusted_probability if reveal else None,
        risk_score=ticket.risk_score if reveal else None,
        avg_q_score=ticket.average_q_score if reveal else None,
        model_version=ticket.model_version,
        published_at=ticket.published_at.isoformat(),
        publication_timing=_ticket_publication_timing(ticket),
        publication_hash=ticket.publication_hash,
        relaxed_tier=ticket.relaxed_tier,
        pricing=_ticket_pricing(ticket),
        internal_only=(
            ticket.ticket_type in {TicketType.BEST_VALUE, TicketType.HIGH_ODDS}
            or is_admin_only(ticket.ticket_type)
        ),
        result=latest_result.result.value if latest_result else None,
        stake=latest_result.stake if latest_result else None,
        return_amount=latest_result.return_amount if latest_result else None,
        profit_loss=latest_result.profit_loss if latest_result else None,
        settled_at=latest_result.settled_at.isoformat() if latest_result else None,
        locked_fields=[] if reveal else ["odds", "probability", "q_score", "risk_score"],
    )


def _leg(selection: TicketSelection, *, reveal: bool = True) -> LegOut:
    match = selection.match
    return LegOut(
        selection_id=selection.id,
        prediction_id=selection.prediction_id,
        match_id=selection.match_id,
        home_team=match.home_team.name,
        away_team=match.away_team.name,
        competition=match.competition.name if match.competition else str(match.competition_id),
        kickoff_at=match.kickoff_at.isoformat(),
        market=selection.market if reveal else "Pro only",
        selection=selection.selection if reveal else "Pro only",
        model_probability=selection.probability_snapshot if reveal else None,
        model_agreement=selection.prediction.model_agreement if selection.prediction else None,
        best_odds=selection.odds_snapshot if reveal else None,
        q_score=selection.q_score_snapshot if reveal else None,
        q_grade=_grade_label(selection.q_score_snapshot) if reveal else None,
        edge=selection.edge_snapshot if reveal else None,
        expected_value=selection.probability_snapshot * selection.odds_snapshot - 1.0 if reveal else None,
        source_odds_at=selection.source_odds_at.isoformat() if selection.source_odds_at else None,
        source_odds_id=selection.source_odds_id_snapshot,
        source_bookmaker=selection.source_bookmaker_snapshot,
        decision_at=selection.decision_at.isoformat() if selection.decision_at else None,
        decision_snapshot=selection.decision_snapshot if reveal else None,
        decision_snapshot_hash=selection.decision_snapshot_hash,
        result=selection.result.value,
        match_status=match.status.value,
        home_goals=match.home_goals,
        away_goals=match.away_goals,
        live_phase=match.live_phase,
        elapsed_minutes=match.elapsed_minutes,
        selection_settled_at=selection.settled_at.isoformat() if selection.settled_at else None,
        locked_fields=[] if reveal else [
            "market_selection", "probability", "odds", "q_score", "edge", "expected_value", "decision_snapshot"
        ],
    )


def _grade_label(score: float) -> str:
    if score >= 90:
        return "A+"
    if score >= 85:
        return "A"
    if score >= 80:
        return "B+"
    if score >= 75:
        return "B"
    if score >= 70:
        return "C"
    return "REJECT"
