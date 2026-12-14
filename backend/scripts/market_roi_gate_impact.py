"""Read-only: what the tiered market gate does to the current daily scan.

Calls the real ``daily_market_roi`` and ``settled_daily_pick_market_performance``
against the live database and persists nothing, then reports which markets are
established, which are only exploratory, why the rest fail, and what the
settled incumbent-formula record looks like as the baseline the hardened gate
has to beat.

Run inside the backend container:
    python -m scripts.market_roi_gate_impact
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone

logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
logging.getLogger("sqlalchemy.engine.Engine").setLevel(logging.WARNING)

from app.database import AsyncSessionLocal
from app.services.market_roi_daily import (
    MIN_BOOTSTRAP_LOWER_BOUND,
    MIN_ESTABLISHED_SAMPLE,
    MIN_EXPLORATORY_SAMPLE,
    HIT_RATE_THRESHOLD,
    ROI_THRESHOLD,
    POLICY_VERSION,
    daily_market_roi,
    settled_daily_pick_market_performance,
)


def pct(value: float | None) -> str:
    return "n/a" if value is None else f"{value * 100:.2f}%"


async def main() -> None:
    async with AsyncSessionLocal() as db:
        payload = await daily_market_roi(db)
        settled = await settled_daily_pick_market_performance(db)

    print(f"policy            : {payload['policy_version']}")
    print(f"target date       : {payload['target_date']}")
    print(
        "gates             : "
        f"established = n>={MIN_ESTABLISHED_SAMPLE} hit>{HIT_RATE_THRESHOLD} "
        f"roi>{ROI_THRESHOLD} day-cluster 95% lb>{MIN_BOOTSTRAP_LOWER_BOUND}; "
        f"exploratory = n>={MIN_EXPLORATORY_SAMPLE} hit/roi only"
    )
    print(f"established       : {payload['qualifying_markets'] or 'none'}")
    print(f"exploratory       : {payload['exploratory_markets'] or 'none'}")
    print(f"candidates        : {payload['candidate_count']}")
    print()

    print("market tiers:")
    for row in sorted(payload["historical_markets"], key=lambda r: -r["sample_size"]):
        print(
            f"  {row['market']:<24} n={row['sample_size']:<6} hit={pct(row['hit_rate']):>7} "
            f"roi={pct(row['roi']):>8} lb={pct(row['roi_lower_bound']):>8} "
            f"evidence={row['evidence_label']:<16} -> {row['status']}"
        )
    print()

    print("=== settled incumbent-formula record (baseline to beat) ===")
    print(f"  {settled['policy_label']}")
    print(
        f"  from {settled['date_from']}, completed through {settled['completed_through']}, "
        f"{len(settled['included_days'])} included days"
    )
    total_selections = sum(row["selections"] for row in settled["markets"])
    total_pnl = sum(row["flat_stake_pnl"] for row in settled["markets"])
    total_wins = sum(row["wins"] for row in settled["markets"])
    print(
        f"  all markets: {total_selections} selections, {total_wins} won, "
        f"net {total_pnl:+.2f}u, ROI {pct(total_pnl / total_selections) if total_selections else 'n/a'}"
    )
    for row in settled["markets"]:
        print(
            f"  {row['market']:<24} n={row['selections']:<5} hit={pct(row['hit_rate']):>7} "
            f"roi={pct(row['roi']):>8} earlier={pct(row['earlier_roi']):>8} later={pct(row['later_roi']):>8}"
        )
    print()

    print("=== day's shortlist under the tiered gate ===")
    print(f"  candidates from established markets only: {payload['candidate_count']}")
    for candidate in payload["candidates"]:
        print(f"    {candidate['home_team']} vs {candidate['away_team']} — {candidate['market']}")


if __name__ == "__main__":
    asyncio.run(main())
