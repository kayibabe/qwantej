"""System-generated paper-ticket performance API."""

from datetime import date, datetime, timedelta, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.api.security import require_research_access
from app.config import CURRENT_MODEL_VERSION, cat_today
from app.services.performance import performance_summary, individual_selection_summary, market_reliability_matrix, all_market_research_summary, clv_summary, totals_calibration_review, probability_calibration_analysis
from app.services.performance_export import probability_calibration_workbook
from app.services.recalibration import recalibration_analysis
from app.services.recommendation_ledger import recommendation_pick_ledger
from app.services.market_roi_daily import daily_market_roi
from app.services import band_mix_daily as band_mix_daily_service

router = APIRouter(
    prefix="/performance",
    tags=["performance"],
    dependencies=[Depends(require_research_access)],
)


@router.get("/summary")
async def summary(date_from: date | None = None, date_to: date | None = None, model_version: str | None = CURRENT_MODEL_VERSION, db: AsyncSession = Depends(get_db)):
    return await performance_summary(db, date_from, date_to, None if model_version == "all" else model_version)


@router.get("/individual-selections")
async def individual_selections(stake: float = Query(1.0, gt=0, le=100000), date_from: date | None = None, date_to: date | None = None, market: str | None = None, competition: str | None = None, model_version: str | None = None, db: AsyncSession = Depends(get_db)):
    return await individual_selection_summary(db, stake, date_from, date_to, market, competition, model_version)

@router.get("/market-reliability")
async def market_reliability(date_from: date | None = None, date_to: date | None = None, model_version: str | None = CURRENT_MODEL_VERSION, db: AsyncSession = Depends(get_db)):
    return await market_reliability_matrix(db, date_from, date_to, None if model_version == "all" else model_version)

@router.get("/totals-calibration")
async def totals_calibration(date_from: date | None = None, date_to: date | None = None, model_version: str | None = None, db: AsyncSession = Depends(get_db)):
    return await totals_calibration_review(db, date_from, date_to, model_version)


@router.get("/probability-calibration")
async def probability_calibration(date_from: date | None = None, date_to: date | None = None, model_version: str | None = None, db: AsyncSession = Depends(get_db)):
    """Bucket QwantEj model probability vs. market-implied probability by 5pp band, whole-system."""
    return await probability_calibration_analysis(db, date_from, date_to, model_version)


@router.get("/recalibration")
async def recalibration(date_from: date | None = None, date_to: date | None = None, model_version: str | None = None, db: AsyncSession = Depends(get_db)):
    """Fit an isotonic recalibration on settled point-in-time samples and compare raw vs calibrated edge ROI. Research only."""
    return await recalibration_analysis(db, date_from, date_to, model_version)


@router.get("/probability-calibration/export")
async def probability_calibration_export(date_from: date | None = None, date_to: date | None = None, model_version: str | None = None, db: AsyncSession = Depends(get_db)):
    """Download the probability-calibration analytics view as an .xlsx workbook."""
    data = await probability_calibration_analysis(db, date_from, date_to, model_version)
    workbook = probability_calibration_workbook(data)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    filename = f"probability-calibration-{stamp}.xlsx"
    return StreamingResponse(
        workbook,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/all-markets")
async def all_markets(stake: float = Query(1.0, gt=0, le=100000), date_from: date | None = None, date_to: date | None = None, model_version: str | None = None, db: AsyncSession = Depends(get_db)):
    return await all_market_research_summary(db, stake, date_from, date_to, model_version)


@router.get("/market-roi-daily")
async def market_roi_daily(target_date: date | None = Query(None, alias="date"), db: AsyncSession = Depends(get_db)):
    """Daily research shortlist based on prior settled markets with fresh prices."""
    return await daily_market_roi(db, target_date)


@router.get("/band-mix-daily")
async def band_mix_daily(target_date: date | None = Query(None, alias="date"), db: AsyncSession = Depends(get_db)):
    """Frozen daily QwantEj × market band table plus that day's research picks."""
    target = target_date or cat_today()
    scan = await band_mix_daily_service.get_or_capture_scan(db, target)
    rows = await band_mix_daily_service.band_mix_ledger_rows(db, target) if not scan["provisional"] else []
    if not rows and not scan["reconstructed"] and scan.get("candidate_manifest"):
        rows = scan["candidate_manifest"]
    return {
        "target_date": scan["target_date"],
        "scan": scan,
        "table": scan.get("monitored", []),
        "active_cells": scan.get("watchlist", []),
        "review_cells": scan.get("review_cells", []),
        "lifecycle_events": scan.get("lifecycle_events", []),
        "rows": rows,
        "summary": band_mix_daily_service.summarize_picks(rows),
        "note": (
            "Research only. Frozen from evidence through the previous CAT day; "
            "rates are fractions. One outcome-blind selection per fixture."
        ),
    }


@router.get("/band-mix-daily/lifecycle")
async def band_mix_daily_lifecycle(
    date_from: date | None = None,
    date_to: date | None = None,
    db: AsyncSession = Depends(get_db),
):
    """Promotion/demotion history and current cell states."""
    return {
        "policy_version": band_mix_daily_service.POLICY_VERSION,
        "thresholds": {
            "min_hit_rate": band_mix_daily_service.MIN_HIT_RATE,
            "min_roi": band_mix_daily_service.MIN_ROI,
            "min_sample": band_mix_daily_service.MIN_SAMPLE,
            "min_bootstrap_roi_lower_bound": band_mix_daily_service.MIN_BOOTSTRAP_LOWER_BOUND,
            "bootstrap_cluster": "cat_calendar_day",
            "review_cells": [f"{q}|{m}" for q, m in sorted(band_mix_daily_service.REVIEW_CELLS)],
        },
        "events": await band_mix_daily_service.band_mix_lifecycle_history(db, date_from, date_to),
        "current_states": await band_mix_daily_service.current_band_mix_states(db),
    }


@router.get("/band-mix-daily/performance")
async def band_mix_daily_performance(
    date_from: date | None = None,
    date_to: date | None = None,
    db: AsyncSession = Depends(get_db),
):
    """Prospective results from pre-kickoff frozen daily picks only."""
    end = date_to or cat_today()
    start = date_from or (end - timedelta(days=29))
    if start > end:
        raise HTTPException(status_code=422, detail="date_from must be on or before date_to")
    return await band_mix_daily_service.band_mix_performance_report(db, start, end)


@router.get("/clv")
async def clv(date_from: date | None = None, date_to: date | None = None, model_version: str | None = None, db: AsyncSession = Depends(get_db)):
    """Closing-line value: did our entry price beat the market's price at kickoff?"""
    return await clv_summary(db, date_from, date_to, model_version)


@router.get("/recommendation-picks")
async def recommendation_picks(
    stake: float = Query(1.0, gt=0, le=100000),
    date_from: date | None = None,
    date_to: date | None = None,
    daily_date: date | None = None,
    source: str = Query("all", pattern="^(all|published|strongest|overlap)$"),
    result: str | None = Query(None, pattern="^(pending|won|lost|void)$"),
    market: str | None = None,
    competition: str | None = None,
    model_version: str | None = None,
    limit: int = Query(1000, ge=1, le=2000),
    db: AsyncSession = Depends(get_db),
):
    return await recommendation_pick_ledger(
        db,
        stake=stake,
        date_from=date_from,
        date_to=date_to,
        daily_date=daily_date,
        source=source,
        result_filter=result,
        market=market,
        competition=competition,
        model_version=model_version,
        limit=limit,
    )
