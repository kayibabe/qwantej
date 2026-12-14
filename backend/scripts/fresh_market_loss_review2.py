"""Second-stage checks: train/test gate stability and component head-to-head.

Run inside the backend container: python /app/fresh_market_loss_review2.py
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
    if key == "btts_yes":
        return "won" if hg > 0 and ag > 0 else "lost"
    if key == "btts_no":
        return "won" if hg == 0 or ag == 0 else "lost"
    if key == "home_win":
        return "won" if hg > ag else "lost"
    if key == "draw":
        return "won" if hg == ag else "lost"
    if key == "away_win":
        return "won" if ag > hg else "lost"
    if key == "double_chance_1x":
        return "won" if hg >= ag else "lost"
    if key == "double_chance_x2":
        return "won" if ag >= hg else "lost"
    if key == "double_chance_12":
        return "won" if hg != ag else "lost"
    if key == "dnb_home":
        return "void" if hg == ag else ("won" if hg > ag else "lost")
    if key == "dnb_away":
        return "void" if hg == ag else ("won" if ag > hg else "lost")
    return "unknown"


def pct(x):
    return round(100.0 * x, 1)


def mean(xs):
    xs = [x for x in xs if x is not None]
    return statistics.fmean(xs) if xs else None


def brier(rows, f):
    v = [(r[f], r["won_flag"]) for r in rows if r.get(f) is not None and r["won_flag"] is not None]
    if not v:
        return None
    return statistics.fmean((p - y) ** 2 for p, y in v)


def line(sel, label):
    if not sel:
        print(f"  {label:<52} n=0")
        return
    w = sum(x["won_flag"] for x in sel)
    net = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
    print(f"  {label:<52} n={len(sel):<6} hit={pct(w/len(sel)):>5}%  "
          f"ROI={pct(net/len(sel)):+6.1f}%  net={net:+8.1f}u  odds {mean([x['source_decimal_odds'] for x in sel]):.2f}")


async def main():
    conn = await asyncpg.connect(DSN)
    rows = await conn.fetch(
        """
        SELECT p.id, p.match_id, p.market, p.selection, p.model_version,
               p.model_probability, p.source_implied_probability, p.source_decimal_odds,
               p.source_odds_at, p.q_score, p.edge, p.recommendation_status,
               p.created_at, p.as_of_at, p.closing_decimal_odds, p.clv_percentage,
               p.poisson_prob, p.xg_prob, p.bayes_prob, p.elo_prob,
               m.kickoff_at, m.home_goals, m.away_goals, m.status
        FROM predictions p
        JOIN matches m ON m.id = p.match_id
        WHERE m.status IN ('FINISHED','AWARDED')
          AND m.home_goals IS NOT NULL AND m.away_goals IS NOT NULL
          AND p.as_of_at IS NULL
          AND p.created_at < m.kickoff_at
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
        d["quote_age_h"] = ((r["kickoff_at"] - r["source_odds_at"]).total_seconds() / 3600
                            if r["source_odds_at"] else None)
        U.append(d)

    train = [r for r in U if r["kickoff_at"].date().isoformat() < SPLIT]
    test = [r for r in U if r["kickoff_at"].date().isoformat() >= SPLIT]
    print(f"Split {SPLIT}: train n={len(train)}  test n={len(test)}")
    print(f"  train dates {min(r['kickoff_at'] for r in train).date()}..{max(r['kickoff_at'] for r in train).date()}")
    print(f"  test  dates {min(r['kickoff_at'] for r in test).date()}..{max(r['kickoff_at'] for r in test).date()}")

    print("\n" + "=" * 90)
    print("A. GATE STABILITY: train vs test (must be positive in BOTH to matter)")
    print("=" * 90)
    gates = {
        "baseline": lambda r: True,
        "implied >= 0.60": lambda r: r["source_implied_probability"] >= 0.60,
        "implied >= 0.70": lambda r: r["source_implied_probability"] >= 0.70,
        "implied >= 0.80": lambda r: r["source_implied_probability"] >= 0.80,
        "odds 1.5-3.0": lambda r: 1.5 <= r["source_decimal_odds"] < 3.0,
        "odds 1.5-2.2": lambda r: 1.5 <= r["source_decimal_odds"] < 2.2,
        "Q >= 75": lambda r: r["q_score"] is not None and r["q_score"] >= 75,
        "status BET/WATCH": lambda r: r["recommendation_status"] in ("BET", "WATCH"),
        "status BET": lambda r: r["recommendation_status"] == "BET",
        "no double chance": lambda r: not r["market"].startswith("double_chance"),
        "no DC + no high overs": lambda r: not r["market"].startswith("double_chance")
                                           and r["market"] not in ("over_3.5", "over_4.5"),
        "policy markets only": lambda r: r["market"] in
                                {"away_win", "btts_no", "over_1.5", "under_2.5", "under_3.5"},
        "policy mkt + impl>=0.55": lambda r: r["market"] in
                                {"away_win", "btts_no", "over_1.5", "under_2.5", "under_3.5"}
                                and r["source_implied_probability"] >= 0.55,
        "policy mkt + impl>=0.65": lambda r: r["market"] in
                                {"away_win", "btts_no", "over_1.5", "under_2.5", "under_3.5"}
                                and r["source_implied_probability"] >= 0.65,
        "impl>=0.60 + odds<3": lambda r: r["source_implied_probability"] >= 0.60
                                          and r["source_decimal_odds"] < 3.0,
        "impl>=0.60 + odds<3 + no DC": lambda r: r["source_implied_probability"] >= 0.60
                                          and r["source_decimal_odds"] < 3.0
                                          and not r["market"].startswith("double_chance"),
    }
    print(f"  {'gate':<40} {'tr n':>7} {'tr hit':>7} {'tr ROI':>8} {'te n':>7} {'te hit':>7} {'te ROI':>8}  verdict")
    for name, fn in gates.items():
        tr = [r for r in train if fn(r)]
        te = [r for r in test if fn(r)]
        if not tr or not te:
            print(f"  {name:<40} insufficient")
            continue
        trn = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in tr)
        ten = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in te)
        trr, ter = trn / len(tr), ten / len(te)
        v = "BOTH POSITIVE" if trr > 0 and ter > 0 else ("test only" if ter > 0 else "negative")
        print(f"  {name:<40} {len(tr):>7} {pct(sum(x['won_flag'] for x in tr)/len(tr)):>6.1f}% "
              f"{pct(trr):>+7.1f}% {len(te):>7} {pct(sum(x['won_flag'] for x in te)/len(te)):>6.1f}% "
              f"{pct(ter):>+7.1f}%  {v}")

    print("\n" + "=" * 90)
    print("B. COMPONENT HEAD-TO-HEAD (same rows, train vs test Brier)")
    print("=" * 90)
    print(f"  {'component':<18} {'train Brier':>12} {'test Brier':>11} {'n test':>8}  vs book (test)")
    comps = ["model_probability", "xg_prob", "poisson_prob", "bayes_prob", "elo_prob",
             "source_implied_probability"]
    for c in comps:
        tb = brier(train, c)
        eb = brier(test, c)
        n = sum(1 for r in test if r.get(c) is not None)
        ref = brier(test, "source_implied_probability")
        delta = f"{pct((eb-ref)/ref):+.1f}%" if (eb and ref) else "-"
        print(f"  {c:<18} {tb if tb else 0:>12.4f} {eb if eb else 0:>11.4f} {n:>8}  {delta}")

    print("\n  Per-market test Brier: ensemble vs xg vs bookmaker")
    print(f"  {'market':<20} {'ens':>8} {'xg':>8} {'book':>8}  {'ens-book':>9}  n")
    for m in sorted({r["market"] for r in test}):
        sel = [r for r in test if r["market"] == m]
        if len(sel) < 100:
            continue
        a, b, c = brier(sel, "model_probability"), brier(sel, "xg_prob"), brier(sel, "source_implied_probability")
        if not (a and b and c):
            continue
        print(f"  {m:<20} {a:>8.4f} {b:>8.4f} {c:>8.4f}  {pct((a-c)/c):>+8.1f}%  {len(sel)}")

    print("\n" + "=" * 90)
    print("C. IF WE SIMPLY USED xG INSTEAD OF THE ENSEMBLE (what-if, in-sample)")
    print("=" * 90)
    for label, fld in (("ensemble (current)", "model_probability"), ("xg_prob", "xg_prob"),
                       ("bookmaker implied", "source_implied_probability")):
        sel = [r for r in U if r.get(fld) is not None]
        line(sel, f"all picks ranked by {label}")
    # rank by each signal, take top-N by confidence within odds 1.5-3.0
    for label, fld in (("ensemble", "model_probability"), ("xg_prob", "xg_prob"),
                       ("bookmaker implied", "source_implied_probability")):
        pool = [r for r in U if r.get(fld) is not None and 1.5 <= r["source_decimal_odds"] < 3.0]
        pool.sort(key=lambda r: -r[fld])
        line(pool[:len(U) // 4], f"top 25% by {label} (odds 1.5-3.0)")

    print("\n" + "=" * 90)
    print("D. DOES 'MODEL MORE CONFIDENT THAN MARKET' HELP? (residual gate)")
    print("=" * 90)
    for lo in (0.0, 0.05, 0.10, 0.15, 0.20):
        tr = [r for r in train if r["model_probability"] - r["source_implied_probability"] >= lo]
        te = [r for r in test if r["model_probability"] - r["source_implied_probability"] >= lo]
        for nm, s in (("train", tr), ("test", te)):
            line(s, f"model-implied >= {pct(lo)}pp  [{nm}]")

    print("\n" + "=" * 90)
    print("E. CLV by month (coverage)")
    print("=" * 90)
    for mo in sorted({r["kickoff_at"].strftime("%Y-%m") for r in U}):
        sel = [r for r in U if r["kickoff_at"].strftime("%Y-%m") == mo and r["clv_percentage"] is not None]
        if not sel:
            print(f"  {mo}: no closing odds")
            continue
        vals = [r["clv_percentage"] for r in sel]
        beat = sum(1 for v in vals if v > 0)
        print(f"  {mo}: n={len(sel):<6} mean CLV {mean(vals):+.3f}%  beat-close {pct(beat/len(vals))}%  "
              f"hit {pct(sum(r['won_flag'] for r in sel)/len(sel))}%")

    await conn.close()


if __name__ == "__main__":
    asyncio.run(main())
