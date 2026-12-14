"""Read-only market-loss review over the live database.

Cohort: first stored pre-kickoff prediction per match/market/selection, joined to
finished matches, with a valid captured entry price. Settlement mirrors
app.services.settlement.evaluate_selection.

Run inside the backend container:
    python scripts/fresh_market_loss_review.py
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import statistics
import sys
from collections import defaultdict

import asyncpg

DSN = os.environ.get("REVIEW_DSN") or os.environ.get("DATABASE_URL", "")
if DSN.startswith("postgresql+asyncpg://"):
    DSN = DSN.replace("postgresql+asyncpg://", "postgresql://", 1)


# --- settlement (mirrors app.services.settlement.evaluate_selection) ---------

def normalize_market(value: str) -> str:
    return value.lower().replace(".", "_")


def family_of(market: str) -> str:
    key = normalize_market(market)
    if re.fullmatch(r"(over|under)_\d+_\d+", key):
        return "total_goals"
    if key in ("btts_yes", "btts_no"):
        return "both_teams_to_score"
    if key in ("home_win", "draw", "away_win"):
        return "match_result"
    if key in ("double_chance_1x", "double_chance_x2", "double_chance_12"):
        return "double_chance"
    if key in ("dnb_home", "dnb_away"):
        return "draw_no_bet"
    return "other"


def settle(market: str, hg: int, ag: int) -> str:
    key = normalize_market(market)
    total = hg + ag
    m = re.fullmatch(r"(over|under)_(\d+)_(\d+)", key)
    if m:
        threshold = int(m.group(2)) + int(m.group(3)) / 10
        won = total > threshold if m.group(1) == "over" else total < threshold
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


# --- helpers ----------------------------------------------------------------

def pct(x: float) -> float:
    return round(100.0 * x, 1)


def mean(xs):
    xs = [x for x in xs if x is not None]
    return statistics.fmean(xs) if xs else None


def brier(rows, field):
    vals = [(r[field], r["won_flag"]) for r in rows if r.get(field) is not None and r["won_flag"] is not None]
    if not vals:
        return None, 0
    return statistics.fmean((p - y) ** 2 for p, y in vals), len(vals)


def table(rows, headers, aligns=None):
    aligns = aligns or ["l"] * len(headers)
    widths = [len(str(h)) for h in headers]
    for r in rows:
        for i, c in enumerate(r):
            widths[i] = max(widths[i], len(str(c)))
    out = []
    out.append(" | ".join(str(h).ljust(widths[i]) if aligns[i] == "l" else str(h).rjust(widths[i]) for i, h in enumerate(headers)))
    out.append("-+-".join("-" * w for w in widths))
    for r in rows:
        out.append(" | ".join(str(c).ljust(widths[i]) if aligns[i] == "l" else str(c).rjust(widths[i]) for i, c in enumerate(r)))
    return "\n".join(out)


def money(x):
    if x is None:
        return "n/a"
    return f"{x:+.1f}"


# --- main -------------------------------------------------------------------

async def main():
    conn = await asyncpg.connect(DSN)

    rows = await conn.fetch(
        """
        SELECT p.id, p.match_id, p.market, p.selection, p.model_version,
               p.model_probability, p.raw_ensemble_probability, p.source_implied_probability,
               p.source_decimal_odds, p.source_odds_at, p.q_score, p.edge,
               p.recommendation_status, p.created_at, p.decision_at, p.as_of_at,
               p.closing_decimal_odds, p.closing_odds_at, p.clv_percentage,
               p.poisson_prob, p.xg_prob, p.bayes_prob, p.elo_prob, p.zinb_prob,
               m.kickoff_at, m.home_goals, m.away_goals, m.status,
               c.name AS competition
        FROM predictions p
        JOIN matches m ON m.id = p.match_id
        LEFT JOIN competitions c ON c.id = m.competition_id
        WHERE m.status IN ('FINISHED', 'AWARDED')
          AND m.home_goals IS NOT NULL AND m.away_goals IS NOT NULL
          AND p.as_of_at IS NULL
          AND p.created_at < m.kickoff_at
        ORDER BY p.created_at
        """
    )

    # first pre-kickoff prediction per match/market/selection
    first = {}
    for r in rows:
        key = (r["match_id"], normalize_market(r["market"]), r["selection"])
        if key not in first:
            first[key] = r

    universe = []
    excluded = defaultdict(int)
    for r in first.values():
        if r["source_decimal_odds"] is None or r["source_decimal_odds"] <= 1.0:
            excluded["missing_or_invalid_odds"] += 1
            continue
        outcome = settle(r["market"], r["home_goals"], r["away_goals"])
        if outcome == "void":
            excluded["void"] += 1
            continue
        if outcome == "unknown":
            excluded["unsupported_market"] += 1
            continue
        rec = dict(r)
        rec["won_flag"] = 1 if outcome == "won" else 0
        rec["family"] = family_of(r["market"])
        rec["quote_age_h"] = (
            (r["kickoff_at"] - r["source_odds_at"]).total_seconds() / 3600
            if r["source_odds_at"] else None
        )
        rec["model_edge_pp"] = (
            (r["model_probability"] - r["source_implied_probability"]) * 100
            if r["model_probability"] is not None and r["source_implied_probability"] is not None
            else None
        )
        universe.append(rec)

    # de-vigged market probability per complementary selection group
    def group_key(r):
        fam = r["family"]
        key = normalize_market(r["market"])
        if fam == "total_goals":
            m = re.fullmatch(r"(over|under)_(\d+)_(\d+)", key)
            return (fam, m.group(2) + "." + m.group(3)) if m else None
        if fam in ("both_teams_to_score", "match_result", "double_chance", "draw_no_bet"):
            return (fam, None)
        return None

    fam_map = defaultdict(dict)
    for r in universe:
        if r["source_implied_probability"] and group_key(r):
            fam_map[(r["match_id"], group_key(r))][normalize_market(r["market"])] = r["source_implied_probability"]
    expected = {"total_goals": 2, "both_teams_to_score": 2, "match_result": 3,
                "double_chance": 3, "draw_no_bet": 2}
    for r in universe:
        gk = group_key(r)
        grp = fam_map[(r["match_id"], gk)] if gk else {}
        need = expected.get(r["family"])
        if need and len(grp) >= need:
            s = sum(grp.values())
            r["fair_implied"] = r["source_implied_probability"] / s if s else None
        else:
            r["fair_implied"] = None

    print("=" * 78)
    print("FRESH MARKET LOSS REVIEW (live db, read-only)")
    print("=" * 78)
    print(f"Raw pre-kickoff finished rows : {len(rows):,}")
    print(f"First-pick universe (settled) : {len(universe):,}")
    print(f"Exclusions                    : {dict(excluded)}")
    dates = sorted({r["kickoff_at"].date().isoformat() for r in universe})
    print(f"Matchdays                     : {len(dates)}  ({dates[0]} .. {dates[-1]})")
    print(f"Fixtures                      : {len({r['match_id'] for r in universe}):,}")

    won = sum(r["won_flag"] for r in universe)
    lost = len(universe) - won
    stakes = len(universe)
    net = sum((r["source_decimal_odds"] - 1) if r["won_flag"] else -1 for r in universe)
    print(f"\nOverall: {won}W / {lost}L  hit {pct(won/len(universe))}%  "
          f"net {net:+.1f}u  ROI {pct(net/stakes)}%  "
          f"avg odds {mean([r['source_decimal_odds'] for r in universe]):.2f}")

    # ---- per market -------------------------------------------------------
    print("\n" + "=" * 78)
    print("1. PER-MARKET LOSS TABLE")
    print("=" * 78)
    by_m = defaultdict(list)
    for r in universe:
        by_m[r["market"]].append(r)
    mrows = []
    for m, rs in by_m.items():
        w = sum(x["won_flag"] for x in rs)
        n = len(rs)
        net_m = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in rs)
        mb, _ = brier(rs, "model_probability")
        ib, _ = brier(rs, "source_implied_probability")
        fb, _ = brier(rs, "fair_implied")
        mrows.append([
            m, n, f"{w}/{n-w}", f"{pct(w/n)}%", f"{net_m:+.1f}", f"{pct(net_m/n)}%",
            f"{mean([x['source_decimal_odds'] for x in rs]):.2f}",
            f"{pct(mean([x['model_probability'] for x in rs]))}%",
            f"{pct(mean([x['source_implied_probability'] for x in rs]))}%",
            f"{mb:.3f}" if mb else "-",
            f"{ib:.3f}" if ib else "-",
            f"{fb:.3f}" if fb else "-",
        ])
    mrows.sort(key=lambda r: r[4])
    print(table(mrows,
                ["market", "n", "W/L", "hit", "net", "ROI", "odds", "model%", "impl%",
                 "Brier(m)", "Brier(i)", "Brier(fair)"],
                ["l", "r", "r", "r", "r", "r", "r", "r", "r", "r", "r", "r"]))

    # ---- model vs market skill -------------------------------------------
    print("\n" + "=" * 78)
    print("2. DOES THE MODEL ADD INFORMATION BEYOND THE PRICE?")
    print("=" * 78)
    for label, fld in (("raw model", "model_probability"),
                       ("bookmaker implied", "source_implied_probability"),
                       ("de-vigged market", "fair_implied")):
        b, n = brier(universe, fld)
        if b:
            print(f"  {label:<22} Brier {b:.4f}   (n={n:,})")

    # logistic-style market-relative test via simple binning on residual
    # residual = model - fair implied, bucketed, measured against observed
    res_rows = [r for r in universe if r.get("fair_implied") is not None and r["model_probability"] is not None]
    if res_rows:
        buckets = [(-1, -0.10), (-0.10, -0.05), (-0.05, 0.0), (0.0, 0.05), (0.05, 0.10), (0.10, 1.0)]
        print("\n  Model probability minus de-vigged market probability vs observed hit rate:")
        brows = []
        for lo, hi in buckets:
            sel = [r for r in res_rows if lo <= (r["model_probability"] - r["fair_implied"]) < hi]
            if not sel:
                continue
            w = sum(x["won_flag"] for x in sel)
            brows.append([f"{pct(lo)} to {pct(hi)} pp", len(sel),
                          f"{pct(mean([x['model_probability'] for x in sel]))}%",
                          f"{pct(mean([x['fair_implied'] for x in sel]))}%",
                          f"{pct(w/len(sel))}%",
                          f"{pct(sum((x['source_decimal_odds']-1) if x['won_flag'] else -1 for x in sel)/len(sel))}%"])
        print(table(brows, ["model - market", "n", "model%", "market%", "observed%", "ROI%"],
                    ["l", "r", "r", "r", "r", "r"]))

    # ---- where losses concentrate ----------------------------------------
    print("\n" + "=" * 78)
    print("3. WHERE THE LOSSES CONCENTRATE")
    print("=" * 78)

    def band_report(title, keyfn, bands):
        print(f"\n-- {title}")
        brows = []
        for label, lo, hi in bands:
            sel = [r for r in universe if (v := keyfn(r)) is not None and lo <= v < hi]
            if not sel:
                continue
            w = sum(x["won_flag"] for x in sel)
            net_b = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
            brows.append([label, len(sel), f"{w}/{len(sel)-w}", f"{pct(w/len(sel))}%",
                          f"{net_b:+.1f}", f"{pct(net_b/len(sel))}%"])
        print(table(brows, ["band", "n", "W/L", "hit", "net", "ROI"], ["l", "r", "r", "r", "r", "r"]))

    band_report("Entry odds band", lambda r: r["source_decimal_odds"], [
        ("1.00-1.49", 1.0, 1.5), ("1.50-1.79", 1.5, 1.8), ("1.80-2.19", 1.8, 2.2),
        ("2.20-2.99", 2.2, 3.0), ("3.00-3.99", 3.0, 4.0), ("4.00-6.99", 4.0, 7.0),
        ("7.00+", 7.0, 1000.0)])

    band_report("Model probability band", lambda r: r["model_probability"], [
        ("0-50%", 0.0, 0.50), ("50-60%", 0.50, 0.60), ("60-70%", 0.60, 0.70),
        ("70-80%", 0.70, 0.80), ("80-90%", 0.80, 0.90), ("90-100%", 0.90, 1.01)])

    band_report("Bookmaker implied band", lambda r: r["source_implied_probability"], [
        ("0-40%", 0.0, 0.40), ("40-50%", 0.40, 0.50), ("50-60%", 0.50, 0.60),
        ("60-70%", 0.60, 0.70), ("70-80%", 0.70, 0.80), ("80-101%", 0.80, 1.01)])

    band_report("Q score band", lambda r: r["q_score"], [
        ("<60", 0, 60), ("60-70", 60, 70), ("70-75", 70, 75),
        ("75-80", 75, 80), ("80-85", 80, 85), ("85+", 85, 101)])

    band_report("Quote age before kickoff (hours)", lambda r: r["quote_age_h"], [
        ("<=1h", -1, 1), ("1-3h", 1, 3), ("3-6h", 3, 6), ("6-12h", 6, 12),
        ("12-24h", 12, 24), ("24h+", 24, 10000)])

    band_report("Model edge vs bookmaker (pp)", lambda r: r["model_edge_pp"], [
        ("< -10", -1000, -10), ("-10 to -5", -10, -5), ("-5 to 0", -5, 0),
        ("0 to +5", 0, 5), ("5 to +10", 5, 10), ("+10 to +20", 10, 20), ("+20+", 20, 1000)])

    print("\n-- model_version")
    vrows = []
    for v in sorted({r["model_version"] for r in universe}):
        sel = [r for r in universe if r["model_version"] == v]
        w = sum(x["won_flag"] for x in sel)
        net_v = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
        vrows.append([v, len(sel), f"{w}/{len(sel)-w}", f"{pct(w/len(sel))}%",
                      f"{net_v:+.1f}", f"{pct(net_v/len(sel))}%"])
    vrows.sort(key=lambda r: r[1], reverse=True)
    print(table(vrows, ["model_version", "n", "W/L", "hit", "net", "ROI"], ["l", "r", "r", "r", "r", "r"]))

    print("\n-- recommendation_status")
    rrows = []
    for v in sorted({str(r["recommendation_status"]) for r in universe}):
        sel = [r for r in universe if str(r["recommendation_status"]) == v]
        w = sum(x["won_flag"] for x in sel)
        net_v = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
        rrows.append([v, len(sel), f"{w}/{len(sel)-w}", f"{pct(w/len(sel))}%",
                      f"{net_v:+.1f}", f"{pct(net_v/len(sel))}%"])
    rrows.sort(key=lambda r: r[1], reverse=True)
    print(table(rrows, ["status", "n", "W/L", "hit", "net", "ROI"], ["l", "r", "r", "r", "r", "r"]))

    print("\n-- competition (top 20 by losses, n>=15)")
    crows = []
    for c in {str(r["competition"]) for r in universe}:
        sel = [r for r in universe if str(r["competition"]) == c]
        if len(sel) < 15:
            continue
        w = sum(x["won_flag"] for x in sel)
        net_c = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
        crows.append([c, len(sel), f"{w}/{len(sel)-w}", f"{pct(w/len(sel))}%",
                      f"{net_c:+.1f}", f"{pct(net_c/len(sel))}%"])
    crows.sort(key=lambda r: float(r[4].replace("+", "")))
    print(table(crows[:20], ["competition", "n", "W/L", "hit", "net", "ROI"], ["l", "r", "r", "r", "r", "r"]))

    print("\n-- by month")
    drows = []
    for mo in sorted({r["kickoff_at"].strftime("%Y-%m") for r in universe}):
        sel = [r for r in universe if r["kickoff_at"].strftime("%Y-%m") == mo]
        w = sum(x["won_flag"] for x in sel)
        net_d = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
        drows.append([mo, len(sel), f"{w}/{len(sel)-w}", f"{pct(w/len(sel))}%",
                      f"{net_d:+.1f}", f"{pct(net_d/len(sel))}%"])
    print(table(drows, ["month", "n", "W/L", "hit", "net", "ROI"], ["l", "r", "r", "r", "r", "r"]))

    # ---- loss concentration ------------------------------------------------
    print("\n" + "=" * 78)
    print("4. LOSS CONCENTRATION")
    print("=" * 78)
    losses = [r for r in universe if r["won_flag"] == 0]
    gross_loss = len(losses)
    print(f"Gross losing stakes: {gross_loss} units")
    alloc = defaultdict(int)
    for r in losses:
        alloc[r["market"]] += 1
    print("\nShare of all losing stakes by market:")
    arows = [[m, n, f"{pct(n/gross_loss)}%"] for m, n in sorted(alloc.items(), key=lambda kv: -kv[1])]
    print(table(arows, ["market", "losses", "share"], ["l", "r", "r"]))

    # ---- candidate gates (descriptive, not promoted) ----------------------
    print("\n" + "=" * 78)
    print("5. DESCRIPTIVE 'WHAT-IF' GATES  (in-sample, NOT a promoted rule)")
    print("=" * 78)

    def evaluate(name, fn):
        sel = [r for r in universe if fn(r)]
        if not sel:
            print(f"  {name:<58} n=0")
            return
        w = sum(x["won_flag"] for x in sel)
        net_g = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
        print(f"  {name:<58} n={len(sel):<5} hit={pct(w/len(sel)):>5}%  "
              f"ROI={pct(net_g/len(sel)):+6.1f}%  net={net_g:+7.1f}u  "
              f"avg odds {mean([x['source_decimal_odds'] for x in sel]):.2f}")

    evaluate("baseline (everything)", lambda r: True)
    print()
    for lo in (0.40, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80):
        evaluate(f"implied >= {lo}", lambda r, lo=lo: r["source_implied_probability"] >= lo)
    print()
    for lo in (1.0, 1.30, 1.50, 1.80, 2.00, 2.20):
        evaluate(f"odds >= {lo}", lambda r, lo=lo: r["source_decimal_odds"] >= lo)
    print()
    for lo, hi in ((1.5, 3.0), (1.8, 3.0), (2.0, 3.0), (2.2, 3.0), (1.5, 2.2)):
        evaluate(f"odds {lo} <= x < {hi}", lambda r, lo=lo, hi=hi: lo <= r["source_decimal_odds"] < hi)
    print()
    for q in (60, 70, 75, 80, 85):
        evaluate(f"Q >= {q}", lambda r, q=q: r["q_score"] is not None and r["q_score"] >= q)
    print()
    for h in (1, 3, 6, 12):
        evaluate(f"quote age <= {h}h", lambda r, h=h: r["quote_age_h"] is not None and r["quote_age_h"] <= h)
    print()
    # combined: the repo's frozen paper rule + implied ranking
    allowed = {"away_win", "btts_no", "over_1.5", "under_2.5", "under_3.5"}
    evaluate("frozen rule markets only (policy-q75-nodc-v1 list)",
             lambda r: r["market"] in allowed)
    evaluate("frozen rule markets + implied >= 0.55",
             lambda r: r["market"] in allowed and r["source_implied_probability"] >= 0.55)
    evaluate("frozen rule markets + implied >= 0.60 + odds<3 + quote<=3h",
             lambda r: (r["market"] in allowed
                        and r["source_implied_probability"] >= 0.60
                        and r["source_decimal_odds"] < 3.0
                        and r["quote_age_h"] is not None and r["quote_age_h"] <= 3))
    evaluate("exclude double chance + high overs (policy exclusion)",
             lambda r: r["market"] not in {"double_chance_1x", "double_chance_x2",
                                           "double_chance_12", "over_3.5", "over_4.5",
                                           "under_0.5", "under_1.5"})
    # one pick per fixture
    best = {}
    for r in universe:
        k = r["match_id"]
        if k not in best or (r["source_implied_probability"] or 0) > (best[k]["source_implied_probability"] or 0):
            best[k] = r
    sel = list(best.values())
    w = sum(x["won_flag"] for x in sel)
    net_g = sum((x["source_decimal_odds"] - 1) if x["won_flag"] else -1 for x in sel)
    print(f"  {'one pick per fixture (highest implied)':<58} n={len(sel):<5} hit={pct(w/len(sel)):>5}%  "
          f"ROI={pct(net_g/len(sel)):+6.1f}%  net={net_g:+7.1f}u  "
          f"avg odds {mean([x['source_decimal_odds'] for x in sel]):.2f}")

    # ---- CLV --------------------------------------------------------------
    print("\n" + "=" * 78)
    print("6. CLOSING LINE VALUE (coverage-limited)")
    print("=" * 78)
    clv = [r for r in universe if r["clv_percentage"] is not None and r["closing_decimal_odds"] is not None]
    print(f"Rows with closing odds: {len(clv):,} of {len(universe):,} ({pct(len(clv)/len(universe))}%)")
    if clv:
        vals = [r["clv_percentage"] for r in clv]
        beat = sum(1 for v in vals if v > 0)
        print(f"  mean CLV {mean(vals):+.3f}%   median {statistics.median(vals):+.3f}%   "
              f"beat-close {pct(beat/len(vals))}%")
        print(f"  wins {sum(r['won_flag'] for r in clv)} / losses {len(clv)-sum(r['won_flag'] for r in clv)}")

    # ---- component model comparison --------------------------------------
    print("\n" + "=" * 78)
    print("7. COMPONENT MODEL Brier (matched rows)")
    print("=" * 78)
    for fld in ("poisson_prob", "xg_prob", "bayes_prob", "elo_prob", "zinb_prob"):
        b, n = brier(universe, fld)
        print(f"  {fld:<16} {b:.4f} (n={n:,})" if b else f"  {fld:<16} no data")
    b, n = brier(universe, "model_probability")
    print(f"  {'ensemble':<16} {b:.4f} (n={n:,})")
    b, n = brier(universe, "source_implied_probability")
    print(f"  {'bookmaker':<16} {b:.4f} (n={n:,})")

    await conn.close()


if __name__ == "__main__":
    asyncio.run(main())
