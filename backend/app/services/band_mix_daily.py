"""Daily dynamic QwantEj-band × market-band qualification table and picks.

Frozen research policy (v2, ``qwant-market-h90-r350-n150-boot-v1``):

* evidence is settled predictions with pre-kickoff prices, through the CAT day
  before ``target_date``;
* a cell is active only when ``hit_rate >= 0.90``, ``roi >= 0.035``,
  ``sample_size >= 150`` **and** the day-cluster bootstrap 95% lower bound on
  ROI clears zero;
* ``<50 × 90-95`` is held in ``review`` because the model/market disagreement
  is too large to treat as a clean favourite mispricing yet.

v1 promoted cells on ``sample_size >= 8``. Against settled data that was not
enough: every cell promoted on a sample under 50 had a confidence interval
spanning zero, and the 48 October picks issued from the two cells promoted on
n=35 and n=48 lost 16.9%. The sample floor plus the bootstrap lower bound are
what make "active" mean "established" rather than "lucky".

The scan is captured once per day, before the day's own results arrive. Daily
picks are an append-only, outcome-blind ledger: one selection per fixture,
only from cells that were active in that frozen scan. Nothing here publishes
or places a bet.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import cat_day_bounds_utc, cat_today
from app.models import (
    BandMixDailyPick,
    BandMixLifecycleEvent,
    BandMixPairState,
    BandMixScan,
    Match,
    MatchStatus,
    ModelRun,
    Prediction,
    RunStatus,
    SelectionResult,
)
from app.services.performance import (
    DAY_CLUSTER_BOOTSTRAP_SAMPLES,
    DAY_CLUSTER_BOOTSTRAP_SEED,
    _has_pre_kickoff_information,
    _has_pre_kickoff_quote,
    _probability_band,
    probability_calibration_analysis,
)
from app.services.settlement import evaluate_selection


POLICY_VERSION = "qwant-market-h90-r350-n150-boot-v1"
MIN_HIT_RATE = 0.90
MIN_ROI = 0.035
MIN_SAMPLE = 150
# Day-cluster bootstrap 95% lower bound on ROI must clear this to promote.
MIN_BOOTSTRAP_LOWER_BOUND = 0.0
RECENT_WINDOW_DAYS = 60

# Kept visible in the table, but not eligible for promotion or daily picks
# until the model-vs-market disagreement has been explained.
REVIEW_CELLS: frozenset[tuple[str, str]] = frozenset({("<50", "90-95")})

STAT_KEYS = ("sample_size", "wins", "losses", "hit_rate", "roi")


def _mix_key(qwant_band: str, market_band: str) -> str:
    return f"{qwant_band}|{market_band}"


def lifecycle_transition(previous_status: str | None, status: str) -> str:
    """Return the auditable transition for one daily cell evaluation."""
    if previous_status is None:
        return {
            "active": "promoted",
            "review": "flagged_review",
            "inactive": "initial_inactive",
        }[status]
    if previous_status == status:
        return "unchanged"
    if status == "review":
        return "flagged_review"
    if status == "active":
        return "promoted"
    return "demoted"


def evaluate_band_mixes(
    combined_matrix: list[dict],
    recent_matrix: list[dict] | None = None,
) -> dict:
    """Apply the frozen rule to every observed QwantEj × market cell."""
    recent = {
        _mix_key(row["qwantej_band"], row["market_band"]): row
        for row in (recent_matrix or [])
    }
    ranked = sorted(
        combined_matrix,
        key=lambda row: (
            row["roi"] is not None,
            row["roi"] if row["roi"] is not None else float("-inf"),
        ),
        reverse=True,
    )
    ranks = {
        _mix_key(row["qwantej_band"], row["market_band"]): index + 1
        for index, row in enumerate(ranked)
    }

    def describe(row: dict) -> dict:
        qwant_band, market_band = row["qwantej_band"], row["market_band"]
        key = _mix_key(qwant_band, market_band)
        sample_ok = row["sample_size"] >= MIN_SAMPLE
        hit_ok = row["hit_rate"] is not None and row["hit_rate"] >= MIN_HIT_RATE
        roi_ok = row["roi"] is not None and row["roi"] >= MIN_ROI
        lower_bound = row.get("roi_lower_bound")
        # A missing lower bound fails closed: no measurement, no promotion.
        bound_ok = lower_bound is not None and lower_bound > MIN_BOOTSTRAP_LOWER_BOUND
        qualifies = sample_ok and hit_ok and roi_ok and bound_ok
        in_review = (qwant_band, market_band) in REVIEW_CELLS

        if in_review and qualifies:
            reason = "REVIEW_REQUIRED"
        elif not sample_ok:
            reason = "INSUFFICIENT_SAMPLE"
        elif not hit_ok:
            reason = "HIT_RATE_BELOW_THRESHOLD"
        elif not roi_ok:
            reason = "ROI_BELOW_THRESHOLD"
        elif not bound_ok:
            reason = "BOOTSTRAP_LOWER_BOUND_NOT_ABOVE_ZERO"
        else:
            reason = None

        if in_review:
            status = "review"
        elif reason is None:
            status = "active"
        else:
            status = "inactive"

        recent_row = recent.get(key)
        return {
            "qwantej_band": qwant_band,
            "market_band": market_band,
            "source": "dynamic",
            "best_rank": ranks.get(key),
            "status": status,
            "active": status == "active",
            "research_status": (
                "review_required" if in_review
                else "research_qualified" if status == "active"
                else "not_qualified"
            ),
            "reason": reason,
            "roi_lower_bound": lower_bound,
            "recent_sample_size": recent_row["sample_size"] if recent_row else 0,
            "recent_hit_rate": recent_row["hit_rate"] if recent_row else None,
            "recent_roi": recent_row["roi"] if recent_row else None,
            **{key_name: row[key_name] for key_name in STAT_KEYS},
        }

    monitored = [describe(row) for row in ranked]
    return {
        "watchlist": [row for row in monitored if row["active"]],
        "review_cells": [row for row in monitored if row["status"] == "review"],
        "discovered": [],
        "monitored": monitored,
    }


async def _compute_scan_payload(db: AsyncSession, target_date: date) -> tuple[date, dict]:
    evidence_through = target_date - timedelta(days=1)
    analysis = await probability_calibration_analysis(
        db, date_to=evidence_through, min_sample_for_bootstrap=MIN_SAMPLE
    )
    recent_start = evidence_through - timedelta(days=RECENT_WINDOW_DAYS - 1)
    recent = await probability_calibration_analysis(
        db,
        date_from=recent_start,
        date_to=evidence_through,
        min_sample_for_bootstrap=MIN_SAMPLE,
    )
    decision = evaluate_band_mixes(
        analysis["combined_matrix"], recent["combined_matrix"]
    )
    payload = {
        "policy_version": POLICY_VERSION,
        "rules": {
            "min_hit_rate": MIN_HIT_RATE,
            "min_roi": MIN_ROI,
            "min_sample": MIN_SAMPLE,
            "min_bootstrap_roi_lower_bound": MIN_BOOTSTRAP_LOWER_BOUND,
            "bootstrap_samples": DAY_CLUSTER_BOOTSTRAP_SAMPLES,
            "bootstrap_seed": DAY_CLUSTER_BOOTSTRAP_SEED,
            "bootstrap_cluster": "cat_calendar_day",
            "recent_window_days": RECENT_WINDOW_DAYS,
            "review_cells": [f"{q}|{m}" for q, m in sorted(REVIEW_CELLS)],
            "one_selection_per_match": True,
            "evidence": (
                "settled predictions with pre-kickoff prices and outcomes, "
                "kickoff strictly before the target CAT day"
            ),
            "research_only": True,
        },
        "evidence_sample_size": analysis["summary"]["sample_size"],
        "all_cells": len(decision["monitored"]),
        **decision,
    }
    return evidence_through, payload


async def record_band_mix_lifecycle(
    db: AsyncSession,
    target_date: date,
    evidence_through: date,
    monitored: list[dict],
    *,
    include_missing_states: bool = True,
) -> list[dict]:
    """Upsert current cell state and append one immutable event per cell.

    ``include_missing_states=False`` is used only when repairing a partially
    written day: other pairs already have that day's event and must not be
    re-evaluated as ``NO_HISTORY``.
    """
    now = datetime.now(timezone.utc)
    states = (
        await db.execute(
            select(BandMixPairState).where(
                BandMixPairState.policy_version == POLICY_VERSION
            )
        )
    ).scalars().all()
    state_by_key = {
        _mix_key(state.qwantej_band, state.market_band): state for state in states
    }
    evaluations = list(monitored)
    if include_missing_states:
        observed = {_mix_key(row["qwantej_band"], row["market_band"]) for row in monitored}
        for state in states:
            key = _mix_key(state.qwantej_band, state.market_band)
            if key not in observed:
                evaluations.append({
                    "qwantej_band": state.qwantej_band,
                    "market_band": state.market_band,
                    "status": "inactive",
                    "active": False,
                    "reason": "NO_HISTORY",
                    "sample_size": 0,
                    "roi": None,
                })

    events: list[dict] = []
    for row in evaluations:
        key = _mix_key(row["qwantej_band"], row["market_band"])
        state = state_by_key.get(key)
        previous_status = state.status if state else None
        status = row["status"]
        transition = lifecycle_transition(previous_status, status)
        if state is None:
            db.add(BandMixPairState(
                policy_version=POLICY_VERSION,
                qwantej_band=row["qwantej_band"],
                market_band=row["market_band"],
                status=status,
                first_promoted_at=now if status == "active" else None,
                last_evaluated_at=now,
                last_evidence_through=evidence_through,
                last_sample_size=row["sample_size"],
                last_roi=row["roi"],
                last_reason=row["reason"],
            ))
        else:
            state.status = status
            if status == "active" and state.first_promoted_at is None:
                state.first_promoted_at = now
            state.last_evaluated_at = now
            state.last_evidence_through = evidence_through
            state.last_sample_size = row["sample_size"]
            state.last_roi = row["roi"]
            state.last_reason = row["reason"]
        db.add(BandMixLifecycleEvent(
            target_date=target_date,
            evidence_through=evidence_through,
            policy_version=POLICY_VERSION,
            qwantej_band=row["qwantej_band"],
            market_band=row["market_band"],
            status=status,
            transition=transition,
            sample_size=row["sample_size"],
            roi=row["roi"],
            reason=row["reason"],
        ))
        events.append({
            "qwantej_band": row["qwantej_band"],
            "market_band": row["market_band"],
            "status": status,
            "transition": transition,
            "sample_size": row["sample_size"],
            "roi": row["roi"],
            "reason": row["reason"],
        })
    return events


def _selection_result(match: Match, prediction: Prediction) -> str | None:
    if match.status != MatchStatus.FINISHED or match.home_goals is None or match.away_goals is None:
        return None
    for value in (prediction.selection, prediction.market):
        try:
            return evaluate_selection(value, match.home_goals, match.away_goals).value
        except ValueError:
            continue
    return None


def _choose_one_per_match(candidates: list[tuple[dict, dict]]) -> list[dict]:
    """One deterministic selection per fixture: established, then sample, ROI, id."""
    def choice_key(candidate: tuple[dict, dict]) -> tuple:
        row, mix = candidate
        return (
            mix["status"] == "active",
            int(mix["sample_size"]),
            float(mix["roi"]) if mix["roi"] is not None else float("-inf"),
            int(row["prediction_id"]),
        )

    best: dict[int, tuple[dict, dict]] = {}
    for candidate in candidates:
        match_id = candidate[0]["match_id"]
        if match_id not in best or choice_key(candidate) > choice_key(best[match_id]):
            best[match_id] = candidate
    return [candidate[0] for candidate in best.values()]


async def band_mix_candidates(
    db: AsyncSession,
    target_date: date,
    scan: dict,
    *,
    captured_at: datetime | None = None,
) -> list[dict]:
    """Outcome-blind picks from active cells, captured before kickoff."""
    mixes = {
        _mix_key(row["qwantej_band"], row["market_band"]): row
        for row in scan["watchlist"]
    }
    if not mixes:
        return []

    now = captured_at or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    day_start, day_end = cat_day_bounds_utc(target_date)
    latest_run = (
        select(
            Prediction.match_id,
            Prediction.market,
            Prediction.selection,
            func.max(Prediction.model_run_id).label("latest_run_id"),
        )
        .join(ModelRun, Prediction.model_run_id == ModelRun.id)
        .where(ModelRun.target_date == target_date, ModelRun.status == RunStatus.COMPLETED)
        .group_by(Prediction.match_id, Prediction.market, Prediction.selection)
        .subquery()
    )
    predictions = (await db.execute(
        select(Prediction)
        .join(Match, Prediction.match_id == Match.id)
        .join(
            latest_run,
            (latest_run.c.match_id == Prediction.match_id)
            & (latest_run.c.market == Prediction.market)
            & (latest_run.c.selection == Prediction.selection)
            & (latest_run.c.latest_run_id == Prediction.model_run_id),
        )
        .where(
            Match.kickoff_at >= day_start,
            Match.kickoff_at < day_end,
            Match.kickoff_at > now,
            Match.excluded_from_models == False,  # noqa: E712
            Prediction.source_implied_probability.is_not(None),
            Prediction.source_decimal_odds > 1,
        )
        .options(
            selectinload(Prediction.match).selectinload(Match.home_team),
            selectinload(Prediction.match).selectinload(Match.away_team),
            selectinload(Prediction.match).selectinload(Match.competition),
        )
    )).scalars().all()

    candidates: list[tuple[dict, dict]] = []
    for prediction in predictions:
        qwant_band = _probability_band(prediction.model_probability)
        market_band = _probability_band(prediction.source_implied_probability)
        mix = mixes.get(_mix_key(qwant_band, market_band))
        if mix is None:
            continue
        if not _has_pre_kickoff_information(prediction) or not _has_pre_kickoff_quote(prediction):
            continue
        match = prediction.match
        candidates.append(({
            "policy_version": POLICY_VERSION,
            "prediction_id": prediction.id,
            "model_version": prediction.model_version,
            "match_id": match.id,
            "home_team": match.home_team.name if match.home_team else None,
            "away_team": match.away_team.name if match.away_team else None,
            "competition": match.competition.name if match.competition else None,
            "kickoff_at": match.kickoff_at.isoformat(),
            "market": prediction.market,
            "selection": prediction.selection,
            "model_probability": round(prediction.model_probability, 4),
            "market_probability": round(prediction.source_implied_probability, 4),
            "odds": prediction.source_decimal_odds,
            "edge": prediction.edge,
            "q_score": prediction.q_score,
            "q_grade": prediction.q_grade.value if prediction.q_grade else None,
            "qwantej_band": qwant_band,
            "market_band": market_band,
            "mix_source": mix["source"],
            "mix_rank": mix["best_rank"],
            "mix_sample_size": mix["sample_size"],
            "mix_hit_rate": mix["hit_rate"],
            "mix_roi": mix["roi"],
            "pre_kickoff_quote": True,
            "match_status": match.status.value,
            "result": _selection_result(match, prediction),
        }, mix))

    rows = _choose_one_per_match(candidates)
    rows.sort(key=lambda row: (row["kickoff_at"], row["home_team"] or "", row["market"]))
    return rows


async def ensure_band_mix_daily_ledger(
    db: AsyncSession,
    target_date: date,
    rows: list[dict],
) -> int:
    """Insert the frozen pick snapshot once; never rewrite pick-time fields."""
    if target_date != cat_today() or not rows:
        return 0
    prediction_ids = [row["prediction_id"] for row in rows]
    existing = set((await db.execute(
        select(BandMixDailyPick.prediction_id).where(
            BandMixDailyPick.target_date == target_date,
            BandMixDailyPick.prediction_id.in_(prediction_ids),
        )
    )).scalars().all())
    existing_matches = set((await db.execute(
        select(BandMixDailyPick.match_id).where(
            BandMixDailyPick.target_date == target_date
        )
    )).scalars().all())
    inserted = 0
    for row in rows:
        if row["prediction_id"] in existing or row["match_id"] in existing_matches:
            continue
        db.add(BandMixDailyPick(
            target_date=target_date,
            prediction_id=row["prediction_id"],
            match_id=row["match_id"],
            qwantej_band=row["qwantej_band"],
            market_band=row["market_band"],
            mix_roi=row["mix_roi"],
            mix_sample_size=row["mix_sample_size"],
            result=row.get("result"),
            payload=dict(row),
        ))
        existing.add(row["prediction_id"])
        existing_matches.add(row["match_id"])
        inserted += 1
    return inserted


async def _missing_lifecycle_keys(
    db: AsyncSession, target_date: date, monitored: list[dict]
) -> set[str]:
    rows = (await db.execute(
        select(BandMixLifecycleEvent.qwantej_band, BandMixLifecycleEvent.market_band).where(
            BandMixLifecycleEvent.target_date == target_date,
            BandMixLifecycleEvent.policy_version == POLICY_VERSION,
        )
    )).all()
    existing = {(row[0], row[1]) for row in rows}
    return {
        _mix_key(row["qwantej_band"], row["market_band"])
        for row in monitored
        if (row["qwantej_band"], row["market_band"]) not in existing
    }


def _scan_out(
    scan: BandMixScan | None,
    *,
    target_date: date,
    evidence_through: date,
    payload: dict,
    provisional: bool = False,
    reconstructed: bool = False,
) -> dict:
    return {
        "target_date": target_date.isoformat(),
        "evidence_through": evidence_through.isoformat(),
        "captured_at": scan.captured_at.isoformat() if scan and scan.captured_at else None,
        "capture_source": scan.capture_source if scan else "provisional",
        "policy_version": POLICY_VERSION,
        "provisional": provisional,
        "reconstructed": reconstructed,
        **payload,
    }


async def get_or_capture_scan(
    db: AsyncSession, target_date: date, capture_source: str = "on_demand"
) -> dict:
    """Return the day's frozen scan, capturing it on first today request."""
    for _attempt in range(2):
        existing = (await db.execute(
            select(BandMixScan).where(BandMixScan.target_date == target_date)
        )).scalar_one_or_none()
        if existing is not None:
            if target_date == cat_today():
                # Replay the frozen manifest when available. Recomputing from
                # today's database could add predictions created after the scan
                # or drop fixtures that have since kicked off.
                if "candidate_manifest" in existing.payload:
                    rows = list(existing.payload["candidate_manifest"] or [])
                else:
                    rows = await band_mix_candidates(
                        db,
                        target_date,
                        existing.payload,
                        captured_at=existing.captured_at,
                    )
                await ensure_band_mix_daily_ledger(db, target_date, rows)
                missing = await _missing_lifecycle_keys(
                    db, target_date, existing.payload.get("monitored", [])
                )
                if missing:
                    await record_band_mix_lifecycle(
                        db,
                        target_date,
                        existing.evidence_through,
                        [
                            row for row in existing.payload["monitored"]
                            if _mix_key(row["qwantej_band"], row["market_band"]) in missing
                        ],
                        include_missing_states=False,
                    )
                try:
                    await db.commit()
                except IntegrityError:
                    await db.rollback()
                    continue
            return _scan_out(
                existing,
                target_date=target_date,
                evidence_through=existing.evidence_through,
                payload=existing.payload,
            )

        evidence_through, payload = await _compute_scan_payload(db, target_date)
        if target_date > cat_today():
            return _scan_out(
                None, target_date=target_date, evidence_through=evidence_through,
                payload=payload, provisional=True,
            )
        if target_date < cat_today():
            return _scan_out(
                None, target_date=target_date, evidence_through=evidence_through,
                payload=payload, reconstructed=True,
            )

        captured_at = datetime.now(timezone.utc)
        try:
            rows = await band_mix_candidates(
                db, target_date, payload, captured_at=captured_at
            )
            events = await record_band_mix_lifecycle(
                db, target_date, evidence_through, payload["monitored"]
            )
            await ensure_band_mix_daily_ledger(db, target_date, rows)
            # Attach the frozen manifest before the scan is pending. Later
            # SELECTs would autoflush a plain JSON payload without these keys.
            payload["lifecycle_events"] = events
            payload["candidate_manifest_version"] = 1
            payload["candidate_manifest"] = [
                {key: row.get(key) for key in (
                    "prediction_id", "match_id", "home_team", "away_team",
                    "competition", "kickoff_at", "market", "selection",
                    "model_probability", "market_probability", "odds", "edge",
                    "q_score", "q_grade", "qwantej_band", "market_band",
                    "mix_rank", "mix_sample_size", "mix_hit_rate", "mix_roi",
                    "pre_kickoff_quote",
                )}
                for row in rows
            ]
            scan = BandMixScan(
                target_date=target_date,
                evidence_through=evidence_through,
                capture_source=capture_source,
                payload=payload,
                captured_at=captured_at,
            )
            db.add(scan)
            await db.commit()
        except IntegrityError:
            # Another worker captured the day first; its frozen scan wins.
            await db.rollback()
            continue
        return _scan_out(
            scan, target_date=target_date, evidence_through=evidence_through,
            payload=payload,
        )
    raise RuntimeError(f"Could not capture band-mix scan for {target_date}")


async def band_mix_ledger_rows(db: AsyncSession, target_date: date) -> list[dict]:
    picks = (await db.execute(
        select(BandMixDailyPick).where(BandMixDailyPick.target_date == target_date)
    )).scalars().all()
    rows = []
    for pick in picks:
        row = dict(pick.payload) if isinstance(pick.payload, dict) else {}
        row.update({
            "result": pick.result,
            "ledger_id": pick.id,
            "ledger_captured_at": pick.captured_at.isoformat() if pick.captured_at else None,
            "ledger_settled_at": pick.settled_at.isoformat() if pick.settled_at else None,
        })
        rows.append(row)
    return sorted(rows, key=lambda row: (row.get("kickoff_at", ""), row.get("prediction_id", 0)))


def summarize_picks(rows: list[dict]) -> dict:
    """Flat one-unit tally of the day's frozen picks at pick-time odds."""
    settled = [row for row in rows if row.get("result") in ("won", "lost")]
    wins = sum(row.get("result") == "won" for row in settled)
    returned = sum(float(row.get("odds") or 0) for row in settled if row.get("result") == "won")
    pnl = returned - len(settled)
    return {
        "picks": len(rows),
        "matches": len({row.get("match_id") for row in rows}),
        "settled": len(settled),
        "wins": wins,
        "losses": len(settled) - wins,
        "voids": sum(row.get("result") == "void" for row in rows),
        "pending": sum(row.get("result") not in {"won", "lost", "void"} for row in rows),
        "profit_loss": round(pnl, 4),
        "roi": round(pnl / len(settled), 4) if settled else None,
    }


def _prospective_metrics(rows: list[dict]) -> dict:
    wins = sum(row.get("result") == "won" for row in rows)
    losses = sum(row.get("result") == "lost" for row in rows)
    voids = sum(row.get("result") == "void" for row in rows)
    pending = len(rows) - wins - losses - voids
    settled = wins + losses
    returned = sum(float(row.get("odds") or 0) for row in rows if row.get("result") == "won")
    pnl = returned - settled
    ordered = sorted(rows, key=lambda row: (
        str(row.get("target_date", "")),
        str(row.get("kickoff_at", "")),
        int(row.get("ledger_id") or 0),
    ))
    running = peak = max_drawdown = 0.0
    current_streak = max_streak = 0
    for row in ordered:
        result = row.get("result")
        if result not in {"won", "lost"}:
            continue
        profit = float(row.get("odds") or 0) - 1 if result == "won" else -1.0
        running += profit
        peak = max(peak, running)
        max_drawdown = max(max_drawdown, peak - running)
        current_streak = current_streak + 1 if result == "lost" else 0
        max_streak = max(max_streak, current_streak)
    return {
        "picks": len(rows),
        "matches": len({row.get("match_id") for row in rows}),
        "settled": settled,
        "pending": pending,
        "wins": wins,
        "losses": losses,
        "voids": voids,
        "net_pnl_units": round(pnl, 4),
        "roi": round(pnl / settled, 4) if settled else None,
        "hit_rate": round(wins / settled, 4) if settled else None,
        "longest_losing_streak": max_streak,
        "max_drawdown_units": round(max_drawdown, 4),
    }


def _captured_before_kickoff(pick: BandMixDailyPick, payload: dict) -> bool:
    try:
        kickoff = datetime.fromisoformat(str(payload["kickoff_at"]).replace("Z", "+00:00"))
    except (KeyError, TypeError, ValueError):
        return False
    captured = pick.captured_at
    if captured is None:
        return False
    if captured.tzinfo is None:
        captured = captured.replace(tzinfo=timezone.utc)
    if kickoff.tzinfo is None:
        return False
    return captured.astimezone(timezone.utc) < kickoff.astimezone(timezone.utc)


async def band_mix_performance_report(
    db: AsyncSession, date_from: date, date_to: date
) -> dict:
    """Prospective results from immutable, pre-kickoff daily ledger picks only."""
    picks = (await db.execute(
        select(BandMixDailyPick).where(
            BandMixDailyPick.target_date >= date_from,
            BandMixDailyPick.target_date <= date_to,
        )
    )).scalars().all()
    rows = []
    excluded = 0
    for pick in picks:
        row = dict(pick.payload) if isinstance(pick.payload, dict) else {}
        if not _captured_before_kickoff(pick, row):
            excluded += 1
            continue
        row.update({
            "target_date": pick.target_date.isoformat(),
            "match_id": pick.match_id,
            "result": pick.result,
            "ledger_id": pick.id,
        })
        rows.append(row)
    by_version: dict[str, list[dict]] = {}
    by_day: dict[str, list[dict]] = {}
    for row in rows:
        by_version.setdefault(row.get("model_version") or "unknown", []).append(row)
        by_day.setdefault(row["target_date"], []).append(row)
    return {
        "date_from": date_from.isoformat(),
        "date_to": date_to.isoformat(),
        "policy_version": POLICY_VERSION,
        "cohort": "prospective_daily_ledger",
        "excluded_late_or_unknown_capture": excluded,
        "accounting": (
            "flat 1-unit stake per settled win/loss; pending shown separately; "
            "voids excluded from stake and ROI"
        ),
        "summary": _prospective_metrics(rows),
        "by_model_version": [
            {"model_version": version, **_prospective_metrics(version_rows)}
            for version, version_rows in sorted(by_version.items())
        ],
        "by_target_date": [
            {"target_date": day, **_prospective_metrics(day_rows)}
            for day, day_rows in sorted(by_day.items())
        ],
    }


async def band_mix_lifecycle_history(
    db: AsyncSession,
    date_from: date | None = None,
    date_to: date | None = None,
) -> list[dict]:
    query = select(BandMixLifecycleEvent).where(
        BandMixLifecycleEvent.policy_version == POLICY_VERSION
    )
    if date_from is not None:
        query = query.where(BandMixLifecycleEvent.target_date >= date_from)
    if date_to is not None:
        query = query.where(BandMixLifecycleEvent.target_date <= date_to)
    events = (await db.execute(query.order_by(
        BandMixLifecycleEvent.target_date.desc(),
        BandMixLifecycleEvent.qwantej_band,
        BandMixLifecycleEvent.market_band,
    ))).scalars().all()
    return [{
        "target_date": event.target_date.isoformat(),
        "evidence_through": event.evidence_through.isoformat(),
        "qwantej_band": event.qwantej_band,
        "market_band": event.market_band,
        "status": event.status,
        "transition": event.transition,
        "sample_size": event.sample_size,
        "roi": event.roi,
        "reason": event.reason,
    } for event in events]


async def current_band_mix_states(db: AsyncSession) -> list[dict]:
    states = (await db.execute(
        select(BandMixPairState).where(
            BandMixPairState.policy_version == POLICY_VERSION
        ).order_by(BandMixPairState.qwantej_band, BandMixPairState.market_band)
    )).scalars().all()
    return [{
        "qwantej_band": state.qwantej_band,
        "market_band": state.market_band,
        "status": state.status,
        "first_promoted_at": state.first_promoted_at.isoformat() if state.first_promoted_at else None,
        "last_evaluated_at": state.last_evaluated_at.isoformat() if state.last_evaluated_at else None,
        "last_evidence_through": state.last_evidence_through.isoformat() if state.last_evidence_through else None,
        "last_sample_size": state.last_sample_size,
        "last_roi": state.last_roi,
        "last_reason": state.last_reason,
    } for state in states]


async def refresh_band_mix_ledger(db: AsyncSession, since: date | None = None) -> int:
    """Reconcile frozen picks after results refresh; never change pick fields."""
    query = select(BandMixDailyPick).where(BandMixDailyPick.result.is_(None))
    if since is not None:
        query = query.where(BandMixDailyPick.target_date >= since)
    picks = (await db.execute(query)).scalars().all()
    now = datetime.now(timezone.utc)
    updated = 0
    for pick in picks:
        match = await db.get(Match, pick.match_id)
        prediction = await db.get(Prediction, pick.prediction_id)
        if match is None or prediction is None:
            continue
        result = _selection_result(match, prediction)
        if result is None:
            continue
        pick.result = result
        pick.settled_at = now
        updated += 1
    return updated
