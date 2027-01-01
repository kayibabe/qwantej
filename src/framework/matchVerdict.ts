import type { Fixture } from '../types/fixtures.ts';
import type { MatchDetailRow, QualifiedPick } from '../types/matchDetail.ts';
import type {
  MatchVerdict,
  MatchVerdictAction,
  MatchVerdictFlag,
  MatchVerdictReason,
  MatchVerdictSignal,
} from '../types/matchVerdict.ts';
import { MATCH_VERDICT_MODEL_VERSION } from '../types/matchVerdict.ts';
import type { ConfidenceClass } from './config.ts';
import { CONFIDENCE_RANK } from './config.ts';
import { DEFAULT_MATCH_VERDICT_WEIGHTS } from './matchVerdictWeights.ts';

export interface OddsMovementSignal {
  deltaPct: number;
  snapshots: number;
  fromOdds: number;
  toOdds: number;
}

export interface BuildMatchVerdictInput {
  fixture: Fixture;
  /** All priced rows (including non-qualified) for context. */
  rows: MatchDetailRow[];
  /** Qualified/conditional picks, already ranked by buildPicks. */
  picks: QualifiedPick[];
  /** Where framework numbers came from. */
  decisionSource: 'live' | 'decision-log' | 'none';
  /** Optional timestamp to stamp on the verdict (capturedAt/pricedAt). */
  generatedAt?: string | null;
  /** Optional odds movement for candidate markets (keyed by marketId). */
  oddsMovementByMarketId?: Record<string, OddsMovementSignal | null | undefined>;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function pctPoints(value: number | null | undefined): string {
  if (!finite(value)) return 'n/a';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1)}pp`;
}

function pct(value: number | null | undefined): string {
  if (!finite(value)) return 'n/a';
  return `${(value * 100).toFixed(1)}%`;
}

function confidenceValue(confidence: ConfidenceClass | null | undefined): number {
  if (!confidence) return 0.35;
  return (CONFIDENCE_RANK[confidence] ?? 0) / 3;
}

function topPickFromRow(row: MatchDetailRow): MatchVerdict['topPick'] {
  return {
    marketId: row.marketId,
    selectionKey: row.selectionKey,
    label: row.label,
    marketType: row.marketType,
    odds: row.odds,
    edgePts: row.edgePts,
    ev: row.ev,
    evStress: row.evStress,
    pModel: row.pModel,
    pFair: row.pFair,
    confidence: row.confidence,
    frameworkStatus: row.frameworkStatus,
    reasonCodes: [...row.reasonCodes],
  };
}

function reason(
  code: string,
  text: string,
  tone: MatchVerdictReason['tone']
): MatchVerdictReason {
  return { code, text, tone };
}

function hasCode(row: MatchDetailRow, code: string): boolean {
  return row.reasonCodes.includes(code as never);
}

/**
 * Deterministic match verdict from archived/framework data.
 *
 * It never creates a pick. It only summarizes/ranks existing priced selections
 * and can downgrade to Watch/Pass when evidence is weak or conflicting.
 */
export function buildMatchVerdict(input: BuildMatchVerdictInput): MatchVerdict {
  const { fixture, rows, picks, decisionSource } = input;
  const weights = DEFAULT_MATCH_VERDICT_WEIGHTS;
  const top = picks[0] ?? null;
  const reasons: MatchVerdictReason[] = [];
  const risks: MatchVerdictReason[] = [];
  const flags: MatchVerdictFlag[] = [];

  const hasModel = rows.some((row) => finite(row.pModel));
  const hasFair = rows.some((row) => finite(row.pFair));
  const pricedRows = rows.filter((row) => finite(row.odds) && row.odds > 1);

  const signals: MatchVerdictSignal[] = [];
  const pModel = top?.pModel ?? null;
  const pFair = top?.pFair ?? null;
  const edgePts = top?.edgePts ?? null;
  const ev = top?.ev ?? null;
  const evStress = top?.evStress ?? null;
  signals.push({ key: 'pModel', label: 'Model probability', value: pModel });
  signals.push({ key: 'pFair', label: 'De-vigged market probability', value: pFair });
  signals.push({
    key: 'edge',
    label: 'Edge',
    value: finite(edgePts) ? edgePts / 100 : null,
    note: finite(edgePts) ? pctPoints(edgePts) : undefined,
  });
  signals.push({ key: 'evStress', label: 'Stressed EV', value: evStress });
  signals.push({
    key: 'confidence',
    label: 'Confidence',
    value: confidenceValue(top?.confidence),
    note: top?.confidence ?? undefined,
  });

  // Base score from the top framework pick.
  let score = 0;
  if (top) {
    const conf = confidenceValue(top.confidence);
    const edgeScore = finite(edgePts) ? clamp(edgePts / 12, -1, 1) : 0;
    const evScore = finite(evStress) ? clamp(evStress / 0.15, -1, 1) : finite(ev) ? clamp(ev / 0.2, -1, 1) : 0;
    const statusScore =
      top.frameworkStatus === 'QUALIFIED' ? 1 : top.frameworkStatus === 'CONDITIONAL_REVIEW' ? 0.45 : 0;
    const pScore = finite(pModel) ? clamp((pModel - 0.45) / 0.3, -0.5, 1) : 0;
    score = Math.round(
      100 * clamp(0.35 * statusScore + 0.2 * conf + 0.2 * edgeScore + 0.15 * evScore + 0.1 * pScore, 0, 1)
    );

    if (top.frameworkStatus === 'QUALIFIED') {
      reasons.push(reason('QUALIFIED', `Top selection qualified by framework: ${top.label}.`, 'good'));
    } else if (top.frameworkStatus === 'CONDITIONAL_REVIEW') {
      reasons.push(reason('CONDITIONAL_REVIEW', `Top selection is review-only: ${top.label}.`, 'warn'));
    }
    if (finite(edgePts) && edgePts > 0) {
      reasons.push(reason('EDGE_POSITIVE', `Model edge is ${pctPoints(edgePts)} vs de-vigged market.`, 'good'));
    } else if (finite(edgePts)) {
      risks.push(reason('EDGE_NOT_POSITIVE', `Model edge is ${pctPoints(edgePts)}.`, 'bad'));
    }
    if (finite(evStress) && evStress > 0) {
      reasons.push(reason('EV_STRESS_POSITIVE', `Stressed EV is ${(evStress * 100).toFixed(1)}%.`, 'good'));
    } else if (finite(evStress)) {
      risks.push(reason('EV_STRESS_NOT_POSITIVE', `Stressed EV is ${(evStress * 100).toFixed(1)}%.`, 'warn'));
    }
    if (top.confidence === 'High' || top.confidence === 'Medium') {
      reasons.push(reason('CONFIDENCE_OK', `${top.confidence} confidence from available evidence.`, 'good'));
    } else {
      risks.push(reason('CONFIDENCE_LOW', `${top.confidence ?? 'Unknown'} confidence; treat as fragile.`, 'warn'));
    }

    for (const code of top.reasonCodes) {
      if (code === 'SIGNAL_CONFLICT' || code === 'EDGE_OUTLIER') {
        risks.push(reason(code, `Framework flagged ${code.replace(/_/g, ' ').toLowerCase()}.`, 'warn'));
      } else if (code === 'STALE_ODDS' || code === 'INCOMPLETE_MARKET') {
        risks.push(reason(code, `Framework flagged ${code.replace(/_/g, ' ').toLowerCase()}.`, 'bad'));
      }
    }
  } else {
    risks.push(reason('NO_QUALIFIED_PICK', 'No market carries a qualified or review framework pick.', 'bad'));
  }

  if (decisionSource === 'none') {
    risks.push(reason('NO_DECISION_SOURCE', 'No framework decision is available for this match.', 'bad'));
    score = Math.min(score, 20);
  } else if (decisionSource === 'decision-log') {
    reasons.push(reason('DECISION_REPLAYED', 'Using replayed decision-log probabilities.', 'neutral'));
  }

  if (!hasModel) {
    risks.push(reason('NO_MODEL_PROBABILITY', 'No model probability is stored for priced markets.', 'bad'));
    score = Math.min(score, 15);
  }
  if (!hasFair) {
    risks.push(reason('NO_FAIR_PROBABILITY', 'No de-vigged fair probability is available.', 'warn'));
    score = Math.min(score, 35);
  }
  if (pricedRows.length === 0) {
    risks.push(reason('NO_PRICED_MARKETS', 'No priced markets are archived for this match.', 'bad'));
    score = 0;
  }

  // Price freshness flag from fixture.pricedAt / kickoff.
  const pricedAtMs = fixture.pricedAt ? Date.parse(fixture.pricedAt) : NaN;
  const kickoffMs = finite(fixture.kickoffTimestamp) ? fixture.kickoffTimestamp : NaN;
  const referenceMs = finite(kickoffMs) ? kickoffMs : Date.now();
  if (Number.isFinite(pricedAtMs)) {
    const ageSeconds = Math.max(0, Math.round((referenceMs - pricedAtMs) / 1000));
    signals.push({
      key: 'oddsAgeSeconds',
      label: 'Odds age at decision',
      value: ageSeconds / 3600,
      note: `${Math.round(ageSeconds / 60)} min`,
    });
    if (ageSeconds > 8 * 60 * 60) {
      flags.push({
        code: 'STALE_PRICE',
        label: 'Stale price',
        detail: `Price capture is ${Math.round(ageSeconds / 3600)}h old at decision time.`,
        severity: 'block',
        blocksAction: true,
        source: 'fixture.pricedAt',
        observedAt: fixture.pricedAt ?? null,
      });
    } else if (ageSeconds > 2 * 60 * 60) {
      flags.push({
        code: 'OLD_PRICE',
        label: 'Old price',
        detail: `Price capture is ${Math.round(ageSeconds / 60)} minutes old.`,
        severity: 'warn',
        blocksAction: false,
        source: 'fixture.pricedAt',
        observedAt: fixture.pricedAt ?? null,
      });
    }
  } else if (pricedRows.length > 0) {
    flags.push({
      code: 'PRICE_TIME_UNKNOWN',
      label: 'Price time unknown',
      detail: 'No pricedAt timestamp is stored; freshness cannot be verified.',
      severity: 'warn',
      blocksAction: false,
      source: 'fixture.pricedAt',
      observedAt: null,
    });
  }

  // Context flags from fixture data (Phase 1 baseline) - downgrade only.
  if (fixture.status !== 'Scheduled') {
    flags.push({
      code: 'NOT_PREMATCH',
      label: 'Not pre-match',
      detail: `Fixture status is ${fixture.status}; verdict is informational only.`,
      severity: 'block',
      blocksAction: true,
      source: 'fixture.status',
      observedAt: fixture.pricedAt ?? null,
    });
  }
  if (fixture.priceQuality === 'live') {
    flags.push({
      code: 'LIVE_PRICE_CAPTURE',
      label: 'Live-captured price',
      detail: 'Price was captured after kickoff and is not a clean pre-match quote.',
      severity: 'block',
      blocksAction: true,
      source: 'fixture.priceQuality',
      observedAt: fixture.pricedAt ?? null,
    });
  }

  // Optional context fields when feed provides them (defensive; no fabrication).
  const anyFixture = fixture as unknown as Record<string, unknown>;
  const injuries = Array.isArray(anyFixture.injuries) ? (anyFixture.injuries as unknown[]) : [];
  const lineups = Array.isArray(anyFixture.lineups) ? (anyFixture.lineups as unknown[]) : [];
  const missingPlayers = Array.isArray(anyFixture.missingPlayers) ? (anyFixture.missingPlayers as unknown[]) : [];
  if (injuries.length > 0 || missingPlayers.length > 0) {
    flags.push({
      code: 'INJURY_CONTEXT',
      label: 'Injury/missing players',
      detail: `${injuries.length + missingPlayers.length} injury/missing-player record(s) present. Review before acting.`,
      severity: 'warn',
      blocksAction: false,
      source: 'fixture.injuries',
      observedAt: fixture.pricedAt ?? null,
    });
  }
  if (lineups.length > 0) {
    flags.push({
      code: 'LINEUP_CONFIRMED',
      label: 'Lineup data present',
      detail: `${lineups.length} lineup record(s) present. Confirm key starters before acting.`,
      severity: 'info',
      blocksAction: false,
      source: 'fixture.lineups',
      observedAt: fixture.pricedAt ?? null,
    });
  }

  // Apply flag downgrades.
  let blocked = false;
  let warnCount = 0;
  for (const flag of flags) {
    if (flag.blocksAction) {
      blocked = true;
      risks.push(reason(flag.code, flag.detail, 'bad'));
      score = Math.min(score, 39);
    } else if (flag.severity === 'warn') {
      warnCount += 1;
      risks.push(reason(flag.code, flag.detail, 'warn'));
    }
  }
  if (warnCount > 0) score = Math.max(0, score - warnCount * weights.oldPricePenalty);

  // Hard vetoes from top pick.
  const hardVeto =
    !top ||
    blocked ||
    decisionSource === 'none' ||
    !hasModel ||
    pricedRows.length === 0;

  let action: MatchVerdictAction;
  if (hardVeto) {
    action = score >= 35 && top ? 'watch' : 'pass';
  } else if (
    top.frameworkStatus === 'QUALIFIED' &&
    finite(evStress) &&
    evStress > weights.minEvStressForAct &&
    finite(edgePts) &&
    edgePts > weights.minEdgePtsForAct &&
    confidenceValue(top.confidence) >= 1 / 3 &&
    score >= weights.minScoreForAct
  ) {
    action = 'act';
  } else if (score >= weights.minScoreForWatch || top.frameworkStatus === 'CONDITIONAL_REVIEW') {
    action = 'watch';
  } else {
    action = 'pass';
  }

  // Flags can only downgrade.
  if (blocked && action === 'act') action = 'watch';

  const label = action === 'act' ? 'Act' : action === 'watch' ? 'Watch' : 'Pass';
  const topLabel = top ? top.label : 'No selection';
  const headline =
    action === 'act'
      ? `Act: ${topLabel}`
      : action === 'watch'
        ? `Watch: ${topLabel}`
        : top
          ? `Pass: ${topLabel}`
          : 'Pass: no model-backed edge';

  const summary =
    action === 'act'
      ? `Deterministic checks support ${topLabel} at ${top?.odds.toFixed(2) ?? 'n/a'} odds. This is a model signal, not a guarantee.`
      : action === 'watch'
        ? `There is a signal on ${topLabel}, but evidence is incomplete or risky enough to wait.`
        : `No reliable edge clears the act/watch gates for this match.`;

  // De-duplicate reasons by code+text.
  const dedupe = (items: MatchVerdictReason[]): MatchVerdictReason[] => {
    const seen = new Set<string>();
    return items.filter((item) => {
      const k = `${item.code}|${item.text}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };



  const candidates = rows
    .filter((r) => finite(r.odds) && r.odds > 1)
    .map((r) => {
      const why: string[] = [];
      const whyNot: string[] = [];
      if (finite(r.edgePts) && r.edgePts > 0) why.push(`Edge ${pctPoints(r.edgePts)}`);
      if (finite(r.evStress) && r.evStress > 0) why.push(`Stress EV ${(r.evStress * 100).toFixed(1)}%`);
      if (r.frameworkStatus === 'QUALIFIED') why.push('Framework qualified');
      if (r.confidence === 'High' || r.confidence === 'Medium') why.push(`${r.confidence} confidence`);
      if (finite(r.edgePts) && r.edgePts <= 0) whyNot.push(`No positive edge (${pctPoints(r.edgePts)})`);
      if (finite(r.evStress) && r.evStress <= 0) whyNot.push(`Stress EV ${(r.evStress * 100).toFixed(1)}%`);
      if (!finite(r.pModel)) whyNot.push('Missing model probability');
      if (!finite(r.pFair)) whyNot.push('Missing fair probability');
      for (const code of r.reasonCodes) whyNot.push(code.replace(/_/g, ' ').toLowerCase());
      if (r.frameworkStatus === 'REJECTED') whyNot.push('Framework rejected');
      if (r.frameworkStatus === 'INSUFFICIENT_DATA') whyNot.push('Insufficient data');
      const s = Math.round(100 * clamp(
        (r.frameworkStatus === 'QUALIFIED' ? 0.35 : r.frameworkStatus === 'CONDITIONAL_REVIEW' ? 0.15 : 0) +
        0.2 * confidenceValue(r.confidence) +
        0.2 * clamp((r.edgePts ?? -10) / 12, -1, 1) +
        0.15 * clamp((r.evStress ?? -0.2) / 0.15, -1, 1) +
        0.1 * clamp(((r.pModel ?? 0) - 0.45) / 0.3, -0.5, 1)
      , 0, 1));
      return { marketId: r.marketId, selectionKey: r.selectionKey, label: r.label, marketType: r.marketType, odds: r.odds, edgePts: r.edgePts, evStress: r.evStress, confidence: r.confidence, status: r.frameworkStatus, score: s, why, whyNot };
    })
    .sort((a, b) => b.score - a.score || (b.evStress ?? -99) - (a.evStress ?? -99));

  const bestValue = candidates.find((c) => (c.evStress ?? -1) > 0 && (c.edgePts ?? -1) > 0) ?? candidates[0] ?? null;
  const safest = [...candidates].sort((a, b) => (confidenceValue(b.confidence) - confidenceValue(a.confidence)) || (b.score - a.score) || (b.evStress ?? -99) - (a.evStress ?? -99))[0] ?? null;
  const goalCandidates = candidates.filter((c) => String(c.marketType).toLowerCase().includes('goal') || c.selectionKey.startsWith('GOALS-'));
  const bestLine = goalCandidates.find((c) => (c.evStress ?? -1) > 0 && (c.edgePts ?? -1) > 0) ?? goalCandidates[0] ?? null;

  const conflicts: string[] = [];
  const qualified = candidates.filter((c) => c.status === 'QUALIFIED');
  if (qualified.length > 1) {
    const types = new Set(qualified.map((c) => c.marketType));
    if (types.size > 1) conflicts.push(`Multiple qualified markets across types (${[...types].join(', ')}). Prefer the one with better stress EV and confidence.`);
  }
  const hasOver = candidates.some((c) => /over\s*2\.5/i.test(c.label) && (c.evStress ?? -1) > 0);
  const hasBttsNo = candidates.some((c) => /btts\s*no|both teams to score\s*no/i.test(c.label) && (c.evStress ?? -1) > 0);
  if (hasOver && hasBttsNo) conflicts.push('Over 2.5 and BTTS No both look positive; this is a consistency conflict - reduce stake or pass.');
  const bySelection = new Map<string, typeof candidates>();
  for (const c of candidates) { const k = c.selectionKey.split('-')[0]; bySelection.set(k, [...(bySelection.get(k) ?? []), c]); }

  const reliability: string[] = [];
  if (top?.confidence === 'Low' || top?.confidence === 'Insufficient evidence') reliability.push('Low confidence: treat model as directional only.');
  if (flags.some((f) => f.code === 'OLD_PRICE' || f.code === 'STALE_PRICE' || f.code === 'PRICE_TIME_UNKNOWN')) reliability.push('Price freshness is weak; reprice before acting.');
  if (!candidates.some((c) => finite(c.evStress) && (c.evStress ?? 0) > 0)) reliability.push('No candidate has positive stress EV.');

  const movementMarketId = bestValue?.marketId ?? top?.marketId ?? null;
  const movement = movementMarketId ? input.oddsMovementByMarketId?.[movementMarketId] ?? null : null;
  if (movement && movement.snapshots >= 2) {
    signals.push({
      key: 'oddsMovePct',
      label: 'Odds movement',
      value: movement.deltaPct / 100,
      note: `${movement.fromOdds.toFixed(2)} -> ${movement.toOdds.toFixed(2)} (${movement.deltaPct.toFixed(1)}%)`,
    });
  }

  let timing: { action: 'bet_now' | 'wait' | 'pass'; detail: string };
  if (flags.some((f) => f.blocksAction)) {
    timing = { action: 'pass' as const, detail: 'Blocking context/freshness flag present. Do not act now.' };
  } else if (movement && movement.snapshots >= 2 && movement.deltaPct <= -5 && bestValue && (bestValue.evStress ?? 0) > 0) {
    timing = { action: 'bet_now' as const, detail: `Price shortened ${Math.abs(movement.deltaPct).toFixed(1)}% (${movement.fromOdds.toFixed(2)} → ${movement.toOdds.toFixed(2)}). If edge still holds at current price, act before further shortening.` };
  } else if (movement && movement.snapshots >= 2 && movement.deltaPct >= 5) {
    timing = { action: 'wait' as const, detail: `Price drifted ${movement.deltaPct.toFixed(1)}% (${movement.fromOdds.toFixed(2)} → ${movement.toOdds.toFixed(2)}). Wait for confirmation/stability or a better entry, then recheck edge.` };
  } else if (bestValue && (bestValue.evStress ?? 0) > 0 && (bestValue.edgePts ?? 0) > 0) {
    timing = { action: 'bet_now' as const, detail: 'No adverse odds-move signal. If price is still near the archived quote, act only after confirming freshness; otherwise reprice.' };
  } else {
    timing = { action: 'wait' as const, detail: 'No clear edge. Wait for a better price/line or pass.' };
  }

  return {
    action,
    label,
    score,
    confidence: clamp(confidenceValue(top?.confidence) * (blocked ? 0.6 : 1), 0, 1),
    headline,
    summary,
    reasons: dedupe(reasons).slice(0, 6),
    risks: dedupe(risks).slice(0, 6),
    flags,
    topPick: top ? topPickFromRow(top) : null,
    signals,
    marketAdvice: { bestValue, safest, bestLine, conflicts, timing, reliability, candidates: candidates.slice(0, 12) },
    narrative: null,
    modelVersion: MATCH_VERDICT_MODEL_VERSION,
    generatedAt: input.generatedAt ?? null,
  };
}
