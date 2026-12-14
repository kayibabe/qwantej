"""Third-stage: market x implied-band x odds-band grid with train/test split.

Run inside the backend container: python /app/fresh_market_loss_review3.py
"""

from __future__ import annotations

import asyncio
import os
import re
import statistics
from collections import defaultdict

import asyncpg

DSN = os.environ.get("DATABASE_URL", "")
if DSN.startswith("postgresql+asyncpg://"):
    DSN = DSN.replace("postgresql+asyncpg://", "postgresql://", 1)

SPLIT = "2026-11-15"


def norm(v: str) -> str:
    return v.lower().replace(".", "_")


def settle(market: str, hg: int, ag: int) -> str:
    key = norm(market)
    total = hg + ag
    m = re.fullmatch(r"(over|under)_(\d+)_(\d+)", key)
    if m:
        th = int(m.group(2)) + int(m.group(3)) / 10
        won = total > th if m.group(1) == "over" else total < th
        return "won" if won else "lost"
    table = {
        "btts_yes": hg > 0 and ag > 0, "btts_no": hg == 0 or ag == 0,
        "home_win": hg > ag, "draw": hg == ag, "away_win": ag > hg,
        "double_chance_1x": hg >= ag, "double_chance_x2": ag >= hg,
        "double_chance_12": hg != ag,
    }
    if key in table:
        return "won" if table[key] else "lost"
    if key in ("dnb_home", "dnb_away"):
        if hg == ag:
            return "void"
        won = hg > ag if key == "dnb_home" else ag > hg
        return "won" if won else "lost"
    return "unknown"


def pct(x):
    return round(100.0 * x, 1)


async def main():
    conn = await asyncpg.connect(DSN)
    rows = await conn.fetch(
        """
        SELECT p.match_id, p.market, p.selection, p.model_probability,
               p.source_implied_probability, p.source_decimal_odds, p.q_score,
               p.as_of_at, m.kickoff_at, m.home_goals, m.away_goals, m.status
        FROM predictions p JOIN matches m ON m.id = p.match_id
        WHERE m.status IN ('FINISHED','AWARDED')
          AND m.home_goals IS NOT NULL AND m.away_goals IS NOT NULL
          AND p.as_of_at IS NULL AND p.created_at < m.kickoff_at
        ORDER BY p.created_at
        """
    )
    first = {}
    for r in rows:
        k = (r["match_id"], norm(r["market"]), r["selection"])
        if k not in first:
            first[k] = r
    U = []
    for r in first.values():
        if not r["source_decimal_odds"] or r["source_decimal_odds"] <= 1.0:
            continue
        o = settle(r["market"], r["home_goals"], r["away_goals"])
        if o in ("void", "unknown"):
            continue
        d = dict(r)
        d["won_flag"] = 1 if o == "won" else 0
        U.append(d)

    train = [r for r in U if r["kickoff_at"].date().isoformat() < SPLIT]
    test = [r for r in U if r["kickoff_at"].date().isoformat() >= SPLIT]

    imp_bands = [("0-40", 0.0, 0.40), ("40-55", 0.40, 0.55), ("55-70", 0.55, 0.70),
                 ("70-85", 0.70, 0.85), ("85+", 0.85, 1.01)]
    odds_bands = [("1.0-1.5", 1.0, 1.5), ("1.5-2.0", 1.5, 2.0), ("2.0-3.0", 2.0, 3.0),
                  ("3.0+", 3.0, 1000.0)]

    def roi(sel):
        if not sel:
            return None
        return sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel) / len(sel)

    def hit(sel):
        return sum(x["won_flag"] for x in sel) / len(sel) if sel else None

    print("=" * 100)
    print(f"GRID: market x implied-band x odds-band   (train < {SPLIT} / test >= {SPLIT})")
    print("=" * 100)
    cells = defaultdict(list)
    for r in U:
        for mlab, mlo, mhi in imp_bands:
            if mlo <= (r["source_implied_probability"] or -1) < mhi:
                for olab, olo, ohi in odds_bands:
                    if olo <= r["source_decimal_odds"] < ohi:
                        cells[(r["market"], mlab, olab)].append(r)

    results = []
    for k, v in cells.items():
        tr = [r for r in v if r["kickoff_at"].date().isoformat() < SPLIT]
        te = [r for r in v if r["kickoff_at"].date().isoformat() >= SPLIT]
        if len(v) < 60 or len(tr) < 40 or len(te) < 25:
            continue
        results.append((k, v, tr, te))

    results.sort(key=lambda x: -(roi(x[1]) or -9))
    print(f"{'market':<19}{'impl':>7}{'odds':>9}{'n':>6}{'hit%':>7}{'ROI%':>8}"
          f"{'tr_n':>6}{'tr_ROI%':>9}{'te_n':>6}{'te_ROI%':>9}  verdict")
    both_pos = []
    for k, v, tr, te in results:
        r_all, r_tr, r_te = roi(v), roi(tr), roi(te)
        verdict = "BOTH POSITIVE" if r_tr > 0 and r_te > 0 else ""
        if verdict:
            both_pos.append((k, v, tr, te))
        print(f"{k[0]:<19}{k[1]:>7}{k[2]:>9}{len(v):>6}{pct(hit(v)):>7.1f}{pct(r_all):>8.1f}"
              f"{len(tr):>6}{pct(r_tr):>9.1f}{len(te):>6}{pct(r_te):>9.1f}  {verdict}")

    print("\n" + "=" * 100)
    print(f"CELLS POSITIVE IN BOTH HALVES: {len(both_pos)} of {len(results)} tested")
    print("=" * 100)
    if both_pos:
        for k, v, tr, te in both_pos:
            print(f"  {k}  n={len(v)} hit={pct(hit(v))}% train ROI={pct(roi(tr))}% "
                  f"test ROI={pct(roi(te))}%")

    # how much of the negative comes from margin?
    # de-vigged fair price: 1x2 first, then derive double chance / DNB from it
    def gkey(r):
        k = norm(r["market"])
        if k.startswith(("over_", "under_")):
            m = re.fullmatch(r"(over|under)_(\d+)_(\d+)", k)
            return ("total", m.group(2) + "." + m.group(3)) if m else None
        if k in ("btts_yes", "btts_no"):
            return ("btts", None)
        if k in ("home_win", "draw", "away_win"):
            return ("1x2", None)
        return None

    need_n = {"total": 2, "btts": 2, "1x2": 3}
    groups = defaultdict(dict)
    for r in U:
        g = gkey(r)
        if g:
            groups[(r["match_id"], g)][norm(r["market"])] = r["source_decimal_odds"]
    fair1x2 = {}
    for (mid, g), grp in groups.items():
        if g and g[0] == "1x2" and len(grp) >= 3:
            inv = {k: 1.0 / v for k, v in grp.items()}
            s = sum(inv.values())
            if s:
                fair1x2[mid] = {k: v / s for k, v in inv.items()}
    for r in U:
        r["fair_price"] = None
        g = gkey(r)
        if g and g[0] in ("total", "btts"):
            grp = groups[(r["match_id"], g)]
            if len(grp) >= need_n[g[0]]:
                inv = {k: 1.0 / v for k, v in grp.items()}
                s = sum(inv.values())
                if s:
                    r["fair_price"] = inv.get(norm(r["market"]), 0) / s
        elif norm(r["market"]) in ("home_win", "draw", "away_win"):
            r["fair_price"] = fair1x2.get(r["match_id"], {}).get(norm(r["market"]))
        else:
            f = fair1x2.get(r["match_id"])
            if not f:
                continue
            k = norm(r["market"])
            if k == "double_chance_1x":
                r["fair_price"] = f.get("home_win", 0) + f.get("draw", 0)
            elif k == "double_chance_x2":
                r["fair_price"] = f.get("away_win", 0) + f.get("draw", 0)
            elif k == "double_chance_12":
                r["fair_price"] = 1 - f.get("draw", 0)
            elif k in ("dnb_home", "dnb_away"):
                a, b = (f.get("home_win", 0), f.get("away_win", 0)) if k == "dnb_home" \
                    else (f.get("away_win", 0), f.get("home_win", 0))
                r["fair_price"] = a / (a + b) if (a + b) else None

    print("\n" + "=" * 100)
    print("BREAK-EVEN CHECK: actual hit rate vs de-vigged fair price (mean of fair prob)")
    print("=" * 100)
    for lab, sel in (("all picks", U),
                     ("odds 1.0-1.5", [r for r in U if r["source_decimal_odds"] < 1.5]),
                     ("odds 1.5-3.0", [r for r in U if 1.5 <= r["source_decimal_odds"] < 3]),
                     ("odds 3.0+", [r for r in U if r["source_decimal_odds"] >= 3]),
                     ("implied>=0.60", [r for r in U if (r["source_implied_probability"] or 0) >= 0.60]),
                     ("implied>=0.70", [r for r in U if (r["source_implied_probability"] or 0) >= 0.70]),
                     ("implied>=0.85", [r for r in U if (r["source_implied_probability"] or 0) >= 0.85])):
        if not sel:
            continue
        ao = statistics.fmean(r["source_decimal_odds"] for r in sel)
        h = hit(sel)
        net = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
        with_p = [r for r in sel if r.get("fair_price") is not None]
        fair_str = f"{pct(statistics.fmean(r['fair_price'] for r in with_p)):.1f}% (n={len(with_p)})" if with_p else "n/a"
        print(f"  {lab:<16} n={len(sel):<6} avg odds {ao:.3f}  fair price {fair_str:>22}  "
              f"actual {pct(h):.1f}%  ROI {pct(net/len(sel)):+.1f}%")

    print("\n" + "=" * 100)
    print("PER-MARKET: actual hit rate vs de-vigged fair price (the real leak)")
    print("=" * 100)
    print(f"  {'market':<20}{'n':>7}{'fair%':>9}{'actual%':>9}{'gap pp':>9}{'ROI%':>9}  verdict")
    mrows = []
    for m in {r["market"] for r in U}:
        sel = [r for r in U if r["market"] == m and r.get("fair_price") is not None]
        if not sel:
            continue
        need = statistics.fmean(r["fair_price"] for r in sel)
        h = hit(sel)
        net = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
        mrows.append((m, len(sel), need, h, h - need, net / len(sel)))
    mrows.sort(key=lambda r: r[4])
    for m, n, need, h, gap, r_ in mrows:
        v = "under-performs price" if gap < -0.01 else ("beats price" if gap > 0.01 else "at price")
        print(f"  {m:<20}{n:>7}{pct(need):>9.1f}{pct(h):>9.1f}{pct(gap):>9.1f}{pct(r_):>9.1f}  {v}")

    await conn.close()


if __name__ == "__main__":
    asyncio.run(main())
