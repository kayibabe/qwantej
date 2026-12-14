"""Read-only: what the hardened band-mix gate does to the current scan.

Runs the real ``_compute_scan_payload`` against the live database and persists
nothing, then reports which cells the frozen policy would promote, why the
previously active cells no longer qualify, and how much work the new
sample floor does on its own versus the day-cluster bootstrap.

Run inside the backend container:
    python scripts/band_mix_gate_impact.py
"""

from __future__ import annotations

import asyncio
from collections import Counter
from datetime import date

from sqlalchemy import select

from app.config import cat_today
from app.database import AsyncSessionLocal
from app.models import BandMixPairState
from app.services.band_mix_daily import (
    MIN_BOOTSTRAP_LOWER_BOUND,
    MIN_HIT_RATE,
    MIN_ROI,
    MIN_SAMPLE,
    POLICY_VERSION,
    _compute_scan_payload,
)

# Cells that were active under the superseded qwant-market-h90-r350-n8-v1
# policy. Identified in the database as the rows the d5a1c7e93b46 migration
# closed (last_reason = SUPERSEDED_POLICY).
SUPERSEDED_POLICY = "qwant-market-h90-r350-n8-v1"


def pct(value: float | None) -> str:
    return "n/a" if value is None else f"{value * 100:.2f}%"


async def main() -> None:
    target: date = cat_today()
    async with AsyncSessionLocal() as db:
        evidence_through, payload = await _compute_scan_payload(db, target)
        superseded = (
            await db.execute(
                select(BandMixPairState).where(
                    BandMixPairState.policy_version == SUPERSEDED_POLICY,
                    BandMixPairState.last_reason == "SUPERSEDED_POLICY",
                )
            )
        ).scalars().all()

    monitored = payload["monitored"]
    active = [row for row in monitored if row["active"]]
    reasons = Counter(row["reason"] or "ACTIVE" for row in monitored)

    print(f"policy            : {payload['policy_version']}")
    print(f"target date       : {target.isoformat()}")
    print(f"evidence through  : {evidence_through.isoformat()}")
    print(f"evidence picks    : {payload['evidence_sample_size']}")
    print(
        "gates             : "
        f"hit>={MIN_HIT_RATE} roi>={MIN_ROI} n>={MIN_SAMPLE} "
        f"day-cluster 95% lower bound>{MIN_BOOTSTRAP_LOWER_BOUND}"
    )
    print(f"cells evaluated   : {payload['all_cells']}")
    print(f"cells promoted     : {len(active)}")
    print()
    print("reason breakdown:")
    for reason, count in reasons.most_common():
        print(f"  {count:>4}  {reason}")

    reached_bootstrap = [
        row for row in monitored
        if row["sample_size"] >= MIN_SAMPLE
        and row["hit_rate"] is not None
        and row["hit_rate"] >= MIN_HIT_RATE
        and row["roi"] is not None
        and row["roi"] >= MIN_ROI
    ]
    print()
    print(
        f"cells reaching the bootstrap gate: {len(reached_bootstrap)} "
        "(passed sample, hit rate and ROI)"
    )
    for row in reached_bootstrap:
        print(
            f"  {row['qwantej_band']:>6} x {row['market_band']:<6} "
            f"n={row['sample_size']:<5} hit={pct(row['hit_rate']):>7} "
            f"roi={pct(row['roi']):>8} lower_bound={pct(row['roi_lower_bound']):>8} "
            f"-> {row['reason']}"
        )

    print()
    print("cells the superseded policy had active (n8-v1):")
    previously_active = {
        (row.qwantej_band, row.market_band): row for row in superseded
    }
    for key, state in sorted(previously_active.items()):
        current = next(
            (
                row for row in monitored
                if (row["qwantej_band"], row["market_band"]) == key
            ),
            None,
        )
        if current is None:
            print(f"  {key[0]} x {key[1]}: no longer evaluated")
            continue
        print(
            f"  {key[0]:>6} x {key[1]:<6} "
            f"was n={state.last_sample_size} roi={pct(state.last_roi)} | "
            f"now n={current['sample_size']} roi={pct(current['roi'])} "
            f"lower_bound={pct(current['roi_lower_bound'])} -> {current['reason']}"
        )

    print()
    print("strongest cells by day-cluster lower bound (diagnostic only):")
    ranked = sorted(
        (
            row for row in monitored
            if row.get("roi_lower_bound") is not None
        ),
        key=lambda row: row["roi_lower_bound"],
        reverse=True,
    )[:10]
    if not ranked:
        print("  none: no cell reached the sample floor")
    for row in ranked:
        print(
            f"  {row['qwantej_band']:>6} x {row['market_band']:<6} "
            f"n={row['sample_size']:<5} hit={pct(row['hit_rate']):>7} "
            f"roi={pct(row['roi']):>8} lower_bound={pct(row['roi_lower_bound']):>8} "
            f"-> {row['reason']}"
        )


if __name__ == "__main__":
    asyncio.run(main())
