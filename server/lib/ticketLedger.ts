import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { writeJsonAtomic } from './atomicWrite.ts';
import type {
  AccaLeg,
  AccaStrategy,
  Fixture,
  SettlementStatus,
} from '../../src/types/fixtures.ts';
import type {
  LedgerBreakdownRow,
  LedgerFile,
  LedgerLeg,
  LedgerStats,
  LedgerSummary,
  LedgerTicket,
  LedgerTicketGates,
  LedgerTicketKind,
} from '../../src/types/ledger.ts';
import { buildRecommendedAcca } from '../../src/utils/accaEngine.ts';
import {
  calculateTotalOdds,
  evaluateMarketSettlement,
  evaluateTicketSettlement,
} from '../../src/utils/accaMath.ts';
import { combinedFairProbability } from '../../src/utils/probability.ts';
import {
  combinePriceQuality,
  inferPriceQuality,
} from '../../src/utils/priceQuality.ts';
import { STRATEGY_LABELS } from '../../src/utils/strategy.ts';
import { confidencePasses } from '../../src/framework/qualification.ts';
import { guardTicket, MAX_RECOMMENDED_LEGS } from '../../src/utils/ticketGuard.ts';
import { hasTicketFairProbability } from '../../src/utils/marketPolicy.ts';
import {
  accaLegEv,
  accaLegProbability,
  checkTicketExposure,
  evaluateTicketPolicy,
  marketFamily,
  suggestTicketStake,
} from '../../src/utils/ticketPolicy.ts';
import { TICKET_SHAPES } from '../../src/utils/ticketShapes.ts';
import { readArchivedSlate } from './slateArchive.ts';

/**
 * Shadow ticket ledger storage.
 *
 * One JSON file, written atomically, with all mutations serialised through a
 * module-level promise chain. The app is a single Node process, so this is
 * enough to prevent read-modify-write races without adding a database.
 */

// High-Yield is deliberately absent: 190 settled tickets lost 61.5% ROI
// (t = -5.7). Its history stays in the ledger; no new tickets are recorded.
const STRATEGIES: AccaStrategy[] = [
  'balanced',
  'favorites',
  'goals',
  'probability',
];
// Budgets inside the 2–5 leg policy are recorded so each shape can be graded
// side by side. A sixth leg is only ever built when average probability is
// 85%+, so there is no separate six-leg shadow budget to enumerate.
const LEG_BUDGETS = [2, 3, 4, 5] as const;
const OPEN_STATUSES: SettlementStatus[] = ['Pending', 'Live'];

function ledgerFile(): string {
  if (process.env.QWANTEJ_LEDGER_FILE) {
    return process.env.QWANTEJ_LEDGER_FILE;
  }
  const dir =
    process.env.QWANTEJ_LEDGER_DIR ??
    path.join(process.cwd(), 'data', 'ledger');
  return path.join(dir, 'tickets.json');
}

function emptyLedger(): LedgerFile {
  return { version: 1, updatedAt: new Date().toISOString(), tickets: [] };
}

async function readLedgerFile(): Promise<LedgerFile> {
  try {
    const raw = await fs.readFile(ledgerFile(), 'utf8');
    const parsed = JSON.parse(raw) as LedgerFile;
    if (!parsed || !Array.isArray(parsed.tickets)) return emptyLedger();
    return {
      version: 1,
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      tickets: parsed.tickets,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[ledger] could not read the ticket ledger', error);
    }
    return emptyLedger();
  }
}

async function writeLedgerFile(ledger: LedgerFile): Promise<void> {
  ledger.updatedAt = new Date().toISOString();
  const target = ledgerFile();
  await fs.mkdir(path.dirname(target), { recursive: true });
  await writeJsonAtomic(target, ledger);
}

let mutationQueue: Promise<unknown> = Promise.resolve();

function withLedger<T>(mutate: (ledger: LedgerFile) => T | Promise<T>): Promise<T> {
  const run = mutationQueue.then(async () => {
    const ledger = await readLedgerFile();
    const result = await mutate(ledger);
    await writeLedgerFile(ledger);
    return result;
  });
  mutationQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * Like `withLedger` but skips the file write when the mutation reports no
 * change. Closing-price refresh runs on a one-minute sweep across every
 * archived matchday; most passes observe no new quote and must not rewrite a
 * multi-megabyte ledger each time.
 */
function withLedgerIfChanged<T>(
  mutate: (ledger: LedgerFile) => { changed: boolean; result: T }
): Promise<T> {
  const run = mutationQueue.then(async () => {
    const ledger = await readLedgerFile();
    const { changed, result } = mutate(ledger);
    if (changed) await writeLedgerFile(ledger);
    return result;
  });
  mutationQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export async function readLedger(): Promise<LedgerFile> {
  return readLedgerFile();
}

export interface ClosingQuote {
  closingOdds: number;
  closingPricedAt?: string;
}

/**
 * Latest pre-kickoff quote per selection, keyed `fixtureId:marketId`.
 *
 * Closing lines live in the shadow ledger, not in the archived price block.
 * The slate joins them on read so a card can show CLV without mutating the
 * frozen archive. The newest recorded ticket wins for a repeated selection.
 */
export async function closingQuotesBySelection(): Promise<
  Map<string, ClosingQuote>
> {
  const ledger = await readLedgerFile();
  const quotes = new Map<string, ClosingQuote>();
  for (const ticket of ledger.tickets) {
    for (const leg of ticket.legs) {
      if (typeof leg.closingOdds !== 'number' || leg.closingOdds <= 1) continue;
      quotes.set(`${leg.fixtureId}:${leg.marketId}`, {
        closingOdds: leg.closingOdds,
        closingPricedAt: leg.closingPricedAt,
      });
    }
  }
  return quotes;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round1 = (value: number): number => Math.round(value * 10) / 10;

function ticketId(
  dateIso: string,
  kind: LedgerTicketKind,
  label: string,
  legs: AccaLeg[]
): string {
  const key = [
    dateIso,
    kind,
    label,
    ...legs.map((leg) => `${leg.fixtureId}:${leg.marketId}`),
  ].join('|');
  return `led-${createHash('sha1').update(key).digest('hex').slice(0, 16)}`;
}

function asLedgerLegs(
  legs: AccaLeg[],
  fixturesById: Map<string, Fixture>
): LedgerLeg[] {
  return legs.map((leg) => {
    const probability = accaLegProbability(leg);
    const noVig =
      typeof leg.fairProbability === 'number' &&
      Number.isFinite(leg.fairProbability)
        ? leg.fairProbability / 100
        : null;
    return {
      ...leg,
      priceQuality: fixturesById.has(leg.fixtureId)
        ? inferPriceQuality(fixturesById.get(leg.fixtureId) as Fixture)
        : 'unknown',
      placedPricedAt: fixturesById.get(leg.fixtureId)?.pricedAt,
      modelProbability: probability,
      noVigProbability: noVig,
      ev: accaLegEv(leg),
      marketFamily: marketFamily({
        marketType: leg.marketType,
        marketLabel: leg.marketLabel,
        selectionKey: leg.framework?.selectionKey,
      }),
    };
  });
}

/**
 * Framework gate verdict for a ticket, measured from the per-leg assessments
 * attached at build time. Recorded so the unfiltered ledger can later be
 * filtered to "what the gates would have allowed" without re-running them.
 */
export function ticketGates(legs: LedgerLeg[]): LedgerTicketGates {
  const assessed = legs.length > 0 && legs.every((leg) => leg.framework != null);
  const qualified =
    legs.length > 0 && legs.every((leg) => leg.framework?.status === 'QUALIFIED');
  const legCap = legs.length <= MAX_RECOMMENDED_LEGS;
  // Unknown never counts as passing: a leg without a value assessment (or
  // without an assessment at all) makes the value gate false, not vacuously
  // true.
  const value = legs.every(
    (leg) =>
      leg.framework?.value != null && leg.framework.value.hardFail.length === 0
  );
  const stressEv = legs.every((leg) => (leg.framework?.evStress ?? 0) > 0);
  const confidence = legs.every((leg) =>
    confidencePasses(leg.framework?.confidence ?? 'Insufficient evidence')
  );
  const fairProbability =
    legs.length > 0 &&
    legs.every((leg) => hasTicketFairProbability(leg.fairProbability));
  return {
    assessed,
    qualified,
    fairProbability,
    legCap,
    value,
    stressEv,
    confidence,
    pass:
      assessed &&
      qualified &&
      fairProbability &&
      legCap &&
      value &&
      stressEv &&
      confidence,
  };
}

/**
 * Adds current gate verdicts to legacy tickets without changing their bets,
 * prices or outcomes. Existing current-version verdicts are left untouched.
 */
export function backfillTicketGateVerdicts(ledger: LedgerFile): number {
  let updated = 0;
  for (const ticket of ledger.tickets) {
    if (ticket.gates?.qualified !== undefined && ticket.gates.fairProbability !== undefined) {
      continue;
    }
    ticket.gates = ticketGates(ticket.legs);
    updated += 1;
  }
  return updated;
}

/** Durable backfill entry point; skips the write when every ticket is current. */
export async function backfillLedgerGateVerdicts(): Promise<{
  updated: number;
  total: number;
}> {
  return withLedgerIfChanged((ledger) => {
    const updated = backfillTicketGateVerdicts(ledger);
    return {
      changed: updated > 0,
      result: { updated, total: ledger.tickets.length },
    };
  });
}

function makeTicket(
  dateIso: string,
  kind: LedgerTicketKind,
  strategy: AccaStrategy,
  label: string,
  targetOdds: number,
  maxLegs: number,
  legs: LedgerLeg[],
  fixtures: Fixture[],
  nowIso: string
): LedgerTicket {
  const settlement = evaluateTicketSettlement(legs, fixtures, 1);
  // The gate is measured, not enforced: the ledger must keep every leg budget
  // so the "more legs = worse" claim stays falsifiable.
  const guard = guardTicket(legs);
  const policy = evaluateTicketPolicy(
    legs.map((leg) => ({
      odds: leg.odds,
      probability: accaLegProbability(leg) ?? (leg.odds > 1 ? 1 / leg.odds : 0),
    }))
  );
  const stake = suggestTicketStake({
    probability: policy.jointProbability,
    odds: policy.totalOdds,
  });
  const exposure = checkTicketExposure(legs);
  return {
    id: ticketId(dateIso, kind, label, legs),
    dateIso,
    createdAt: nowIso,
    kind,
    strategy,
    label,
    targetOdds,
    maxLegs,
    priceQuality: combinePriceQuality(legs.map((leg) => leg.priceQuality)),
    legCount: legs.length,
    totalOdds: calculateTotalOdds(legs),
    fairProbability: combinedFairProbability(legs),
    stake: 1,
    status: settlement.status,
    settledReturn:
      settlement.status === 'Win' || settlement.status === 'Void'
        ? settlement.settledReturn
        : undefined,
    guardRecommended: guard.recommended,
    guardEdgePts: guard.economics.edgePts,
    guardLegCap: guard.legs.length,
    jointProbability: policy.jointProbability,
    fairOdds: policy.fairOdds,
    ticketEv: policy.ev,
    legEvGatePassed: guard.legEvGatePassed,
    exposureOk: exposure.ok,
    stakePct: stake.stakePct,
    kellyStakePct: stake.kellyPct,
    lottery: stake.lottery,
    gates: ticketGates(legs),
    legs,
  };
}

/**
 * Records the engine's own tickets for a matchday.
 *
 * Strategy variants use an unreachable target so each carries exactly its leg
 * budget — that isolates the effect of leg count from the effect of chasing a
 * headline price. Shape presets are recorded exactly as the UI would build
 * them. Any leg whose price was not captured before kickoff is rejected, so
 * the ledger never inherits the contaminated backfill.
 */
interface ShadowTicketResult {
  added: number;
  skipped: number;
  eligible: number;
}

/** Pure ledger mutation: callers own the read/write through `withLedger`. */
function addShadowTickets(
  ledger: LedgerFile,
  dateIso: string,
  fixtures: Fixture[],
  nowMs: number
): ShadowTicketResult {
  const eligible = fixtures.filter(
    (fixture) =>
      fixture.status === 'Scheduled' &&
      !fixture.awaitingResult &&
      fixture.markets.length > 0 &&
      inferPriceQuality(fixture) === 'prematch' &&
      (fixture.kickoffTimestamp === undefined ||
        fixture.kickoffTimestamp > nowMs)
  );

  if (eligible.length === 0) {
    return { added: 0, skipped: 0, eligible: 0 };
  }

  const fixturesById = new Map(eligible.map((fixture) => [fixture.id, fixture]));
  const nowIso = new Date(nowMs).toISOString();
  const drafts: Array<{
    kind: LedgerTicketKind;
    strategy: AccaStrategy;
    label: string;
    targetOdds: number;
    maxLegs: number;
    legs: AccaLeg[];
  }> = [];

  for (const strategy of STRATEGIES) {
    for (const budget of LEG_BUDGETS) {
      const legs = buildRecommendedAcca(
        eligible,
        Number.POSITIVE_INFINITY,
        strategy,
        budget
      );
      // A partial ticket would duplicate the next-smaller budget and muddy
      // the leg-count comparison, so only exact budgets are recorded.
      if (legs.length !== budget) continue;
      drafts.push({
        kind: 'strategy',
        strategy,
        label: `${STRATEGY_LABELS[strategy]} · ${budget} legs`,
        targetOdds: calculateTotalOdds(legs),
        maxLegs: budget,
        legs,
      });
    }
  }

  // Market-priced tier presets are built from de-vigged prices rather than
  // the model/edge builder, so they are not replayed as legacy shape rows.
  for (const shape of TICKET_SHAPES.filter((candidate) => !candidate.marketTier)) {
    const legs = buildRecommendedAcca(
      eligible,
      shape.targetOdds,
      shape.strategy,
      shape.maxLegs
    );
    if (legs.length === 0) continue;
    drafts.push({
      kind: 'shape',
      strategy: shape.strategy,
      label: shape.label,
      targetOdds: shape.targetOdds,
      maxLegs: shape.maxLegs ?? legs.length,
      legs,
    });
  }

  const existing = new Set(ledger.tickets.map((ticket) => ticket.id));
  let added = 0;
  let skipped = 0;

  for (const draft of drafts) {
    const legs = asLedgerLegs(draft.legs, fixturesById);
    if (legs.some((leg) => leg.priceQuality !== 'prematch')) {
      skipped++;
      continue;
    }

    const ticket = makeTicket(
      dateIso,
      draft.kind,
      draft.strategy,
      draft.label,
      draft.targetOdds,
      draft.maxLegs,
      legs,
      eligible,
      nowIso
    );

    // Keep the first observation: it is the actual opening price, not a
    // later quote that would flatter closing-line value.
    if (existing.has(ticket.id)) {
      skipped++;
      continue;
    }

    ledger.tickets.push(ticket);
    existing.add(ticket.id);
    added++;
  }

  return { added, skipped, eligible: eligible.length };
}

/** Backwards-compatible single-purpose mutation for direct callers and tests. */
export async function recordShadowTickets(
  dateIso: string,
  fixtures: Fixture[],
  nowMs = Date.now()
): Promise<ShadowTicketResult> {
  return withLedger((ledger) => addShadowTickets(ledger, dateIso, fixtures, nowMs));
}

export interface RoiShadowDraft {
  strategy: AccaStrategy;
  label: string;
  targetOdds: number;
  maxLegs: number;
  legs: AccaLeg[];
}

/**
 * Records promoted-ROI research tickets beside the existing strategy and shape
 * variants so their ROI and CLV can be compared honestly over 2-4 weeks before
 * anything is considered live. Same first-observation rule as the other kinds.
 */
export async function recordRoiShadowTickets(
  dateIso: string,
  fixtures: Fixture[],
  drafts: RoiShadowDraft[],
  nowMs = Date.now()
): Promise<ShadowTicketResult> {
  return withLedger((ledger) => {
    const eligible = fixtures.filter(
      (fixture) =>
        fixture.status === 'Scheduled' &&
        !fixture.awaitingResult &&
        fixture.markets.length > 0 &&
        inferPriceQuality(fixture) === 'prematch' &&
        (fixture.kickoffTimestamp === undefined ||
          fixture.kickoffTimestamp > nowMs)
    );
    if (eligible.length === 0 || drafts.length === 0) {
      return { added: 0, skipped: 0, eligible: eligible.length };
    }

    const fixturesById = new Map(eligible.map((fixture) => [fixture.id, fixture]));
    const nowIso = new Date(nowMs).toISOString();
    const existing = new Set(ledger.tickets.map((ticket) => ticket.id));
    let added = 0;
    let skipped = 0;

    for (const draft of drafts) {
      if (draft.legs.length === 0) {
        skipped++;
        continue;
      }
      const legs = asLedgerLegs(draft.legs, fixturesById);
      if (legs.some((leg) => leg.priceQuality !== 'prematch')) {
        skipped++;
        continue;
      }
      const ticket = makeTicket(
        dateIso,
        'roi',
        draft.strategy,
        draft.label,
        draft.targetOdds,
        draft.maxLegs,
        legs,
        eligible,
        nowIso
      );
      if (existing.has(ticket.id)) {
        skipped++;
        continue;
      }
      ledger.tickets.push(ticket);
      existing.add(ticket.id);
      added++;
    }

    return { added, skipped, eligible: eligible.length };
  });
}

function recomputeClosing(ticket: LedgerTicket): void {
  if (ticket.legs.length === 0) return;

  // A partial closing book would mix placed and closing prices, so CLV stays
  // unknown until every leg has a later pre-match quote. Falling back to the
  // placed price would silently report zero CLV for legs never re-observed.
  if (!ticket.legs.every((leg) => Number.isFinite(leg.closingOdds))) {
    ticket.closingTotalOdds = undefined;
    ticket.clvPct = undefined;
    return;
  }

  const closingTotal = ticket.legs.reduce(
    (product, leg) => product * (leg.closingOdds as number),
    1
  );

  ticket.closingTotalOdds = round2(closingTotal);
  ticket.clvPct = round1((ticket.totalOdds / closingTotal - 1) * 100);
}

/**
 * Moves each open ticket's closing price to the latest pre-kickoff quote.
 * Once a fixture is live or finished, the archived price block wins and the
 * closing quote is frozen.
 */
function applyClosingPrices(
  ledger: LedgerFile,
  fixtures: Fixture[],
  nowMs: number
): number {
  const byId = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  let updated = 0;

  for (const ticket of ledger.tickets) {
    if (!OPEN_STATUSES.includes(ticket.status)) continue;

    let changed = false;
    for (const leg of ticket.legs) {
      const fixture = byId.get(leg.fixtureId);
      if (!fixture || fixture.status !== 'Scheduled' || fixture.awaitingResult) {
        continue;
      }
      // A stale "Scheduled" status can arrive after kickoff. Any quote seen
      // once the match has started is an in-play price, not a closing price.
      if (
        fixture.kickoffTimestamp !== undefined &&
        fixture.kickoffTimestamp <= nowMs
      ) {
        continue;
      }
      if (inferPriceQuality(fixture) !== 'prematch') continue;
      const quoteMs = fixture.pricedAt ? Date.parse(fixture.pricedAt) : Number.NaN;
      if (!Number.isFinite(quoteMs)) continue;
      if (fixture.kickoffTimestamp !== undefined && quoteMs >= fixture.kickoffTimestamp) {
        continue;
      }
      // The quote must be newer than the placed capture. Legacy legs have no
      // placedPricedAt, so ticket.createdAt is their conservative observation
      // cutoff; it is never written back as a fabricated placed-price time.
      const placedMs = leg.placedPricedAt
        ? Date.parse(leg.placedPricedAt)
        : Number.NaN;
      const referenceMs = Number.isFinite(placedMs)
        ? placedMs
        : Date.parse(ticket.createdAt);
      if (Number.isFinite(referenceMs) && quoteMs <= referenceMs) continue;

      const market = (fixture.allMarkets ?? fixture.markets).find(
        (candidate) => candidate.id === leg.marketId
      );
      if (!market) continue;

      if (leg.closingOdds !== market.odds || leg.closingPricedAt !== fixture.pricedAt) {
        leg.closingOdds = market.odds;
        leg.closingPricedAt = fixture.pricedAt;
        changed = true;
      }
    }

    if (changed) {
      recomputeClosing(ticket);
      updated++;
    }
  }

  return updated;
}

/** Backwards-compatible single-purpose mutation for direct callers and tests. */
export async function updateClosingPrices(
  fixtures: Fixture[],
  nowMs = Date.now()
): Promise<number> {
  return withLedgerIfChanged((ledger) => {
    const changed = applyClosingPrices(ledger, fixtures, nowMs);
    return { changed: changed > 0, result: changed };
  });
}

/** A pre-kickoff quote observed directly from the odds feed. */
export interface ObservedClosingQuote {
  fixtureId: string;
  marketId: string;
  closingOdds: number;
  /** Capture timestamp of the observation (ISO). */
  closingPricedAt: string;
}

/**
 * Records closing quotes observed at capture time, without depending on the
 * archive still holding them.
 *
 * `updateClosingPrices` can only use whatever the archived price block happens
 * to contain. This path accepts a quote captured near kickoff and writes it
 * onto every open leg of that selection. The newest observation wins, a quote
 * must postdate the placed capture, and a leg without a placed timestamp is
 * skipped rather than guessed.
 */
export async function recordClosingQuotes(
  quotes: ObservedClosingQuote[]
): Promise<number> {
  if (quotes.length === 0) return 0;
  const byKey = new Map<string, ObservedClosingQuote>();
  for (const quote of quotes) {
    const key = `${quote.fixtureId}:${quote.marketId}`;
    const prior = byKey.get(key);
    // Newest observation wins even inside one batch.
    if (
      !prior ||
      Date.parse(quote.closingPricedAt) > Date.parse(prior.closingPricedAt)
    ) {
      byKey.set(key, quote);
    }
  }

  return withLedgerIfChanged((ledger) => {
    let tickets = 0;
    for (const ticket of ledger.tickets) {
      if (!OPEN_STATUSES.includes(ticket.status)) continue;
      let changed = false;
      for (const leg of ticket.legs) {
        const quote = byKey.get(`${leg.fixtureId}:${leg.marketId}`);
        if (!quote || !(quote.closingOdds > 1)) continue;
        const quoteMs = Date.parse(quote.closingPricedAt);
        if (!Number.isFinite(quoteMs)) continue;
        const placedMs = leg.placedPricedAt
          ? Date.parse(leg.placedPricedAt)
          : Number.NaN;
        if (!Number.isFinite(placedMs) || quoteMs <= placedMs) continue;
        const priorMs = leg.closingPricedAt
          ? Date.parse(leg.closingPricedAt)
          : Number.NaN;
        if (Number.isFinite(priorMs) && priorMs >= quoteMs) continue;

        leg.closingOdds = quote.closingOdds;
        leg.closingPricedAt = quote.closingPricedAt;
        changed = true;
      }
      if (changed) {
        recomputeClosing(ticket);
        tickets += 1;
      }
    }
    return { changed: tickets > 0, result: tickets };
  });
}

/**
 * Settles open tickets from a freshly loaded matchday. Tickets whose fixtures
 * are not all present are left untouched rather than partially settled.
 */
function applySettlements(
  ledger: LedgerFile,
  fixtures: Fixture[],
  dateIso?: string
): number {
  const byId = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  let changed = 0;

  for (const ticket of ledger.tickets) {
    if (!OPEN_STATUSES.includes(ticket.status)) continue;
    if (dateIso && ticket.dateIso !== dateIso) continue;
    if (!ticket.legs.every((leg) => byId.has(leg.fixtureId))) continue;

    const settlement = evaluateTicketSettlement(ticket.legs, fixtures, 1);
    if (
      settlement.status !== 'Win' &&
      settlement.status !== 'Lost' &&
      settlement.status !== 'Void'
    ) {
      continue;
    }

    ticket.status = settlement.status;
    ticket.settledReturn =
      settlement.status === 'Win' || settlement.status === 'Void'
        ? settlement.settledReturn
        : 0;
    ticket.settledAt = new Date().toISOString();
    for (const leg of ticket.legs) {
      const fixture = byId.get(leg.fixtureId);
      if (!fixture) continue;
      leg.result = evaluateMarketSettlement(fixture, {
        id: leg.marketId,
        label: leg.marketLabel,
        marketType: leg.marketType,
      });
    }

    // Never backfill a missing closing quote with the placed price: that
    // would make unobserved legs look like exactly zero CLV.
    recomputeClosing(ticket);
    changed++;
  }

  return changed;
}

/** Backwards-compatible single-purpose mutation for direct callers and tests. */
export async function settleTicketsWithFixtures(
  fixtures: Fixture[]
): Promise<number> {
  return withLedger((ledger) => applySettlements(ledger, fixtures));
}

export interface SlateLedgerUpdate extends ShadowTicketResult {
  closingPricesUpdated: number;
  settled: number;
}

/**
 * One read/write pass per slate delivery. `updateClosingPrices`,
 * `settleTicketsWithFixtures` and `recordShadowTickets` used to be called in
 * sequence by the slate handler, each rewriting the whole ledger. Keeping the
 * same order here preserves the behaviour while paying the I/O cost once.
 */
export async function applySlateToLedger(
  dateIso: string,
  fixtures: Fixture[],
  nowMs = Date.now()
): Promise<SlateLedgerUpdate> {
  return withLedger((ledger) => {
    const closingPricesUpdated = applyClosingPrices(ledger, fixtures, nowMs);
    const settled = applySettlements(ledger, fixtures);
    const recorded = addShadowTickets(ledger, dateIso, fixtures, nowMs);
    return { closingPricesUpdated, settled, ...recorded };
  });
}

/**
 * Local-only settlement pass over the archive. The summary endpoint calls
 * this so results land without the user re-opening every matchday.
 */
export async function settleLedgerFromArchives(
  dateIso?: string
): Promise<number> {
  const ledger = await readLedgerFile();
  const dates = new Set(
    ledger.tickets
      .filter((ticket) => OPEN_STATUSES.includes(ticket.status))
      .map((ticket) => ticket.dateIso)
  );

  if (dateIso) {
    return settleDateFromArchive(dateIso);
  }

  let changed = 0;
  for (const date of dates) {
    changed += await settleDateFromArchive(date);
  }
  return changed;
}

async function settleDateFromArchive(dateIso: string): Promise<number> {
  const archived = await readArchivedSlate(dateIso);
  if (!archived) return 0;
  return settleTicketsWithFixtures(archived.fixtures);
}

function emptyStats(): LedgerStats {
  return {
    tickets: 0,
    won: 0,
    lost: 0,
    voided: 0,
    live: 0,
    pending: 0,
    decided: 0,
    hitRate: null,
    breakEvenHitRate: null,
    settledStake: 0,
    returns: 0,
    netPnl: 0,
    roi: null,
    avgOdds: 0,
    avgLegs: 0,
    avgFairProbability: null,
    avgClv: null,
  };
}

function buildStats(tickets: LedgerTicket[]): LedgerStats {
  const stats = emptyStats();
  stats.tickets = tickets.length;

  let oddsSum = 0;
  let legsSum = 0;
  let fairSum = 0;
  let fairCount = 0;
  let clvSum = 0;
  let clvCount = 0;

  for (const ticket of tickets) {
    legsSum += ticket.legCount;
    if (ticket.fairProbability !== null) {
      fairSum += ticket.fairProbability;
      fairCount++;
    }
    if (Number.isFinite(ticket.clvPct)) {
      clvSum += ticket.clvPct as number;
      clvCount++;
    }

    if (ticket.status === 'Win') {
      stats.won++;
      stats.settledStake += ticket.stake;
      stats.returns += ticket.settledReturn ?? ticket.stake * ticket.totalOdds;
      oddsSum += ticket.totalOdds;
    } else if (ticket.status === 'Lost') {
      stats.lost++;
      stats.settledStake += ticket.stake;
      oddsSum += ticket.totalOdds;
    } else if (ticket.status === 'Void') {
      stats.voided++;
    } else if (ticket.status === 'Live') {
      stats.live++;
    } else {
      stats.pending++;
    }
  }

  stats.decided = stats.won + stats.lost;
  stats.netPnl = round2(stats.returns - stats.settledStake);
  stats.hitRate =
    stats.decided > 0 ? round1((stats.won / stats.decided) * 100) : null;
  stats.roi =
    stats.settledStake > 0
      ? round1((stats.netPnl / stats.settledStake) * 100)
      : null;
  stats.avgOdds = stats.decided > 0 ? round2(oddsSum / stats.decided) : 0;
  stats.breakEvenHitRate =
    stats.avgOdds > 1 ? round1(100 / stats.avgOdds) : null;
  stats.avgLegs = tickets.length > 0 ? round2(legsSum / tickets.length) : 0;
  stats.avgFairProbability =
    fairCount > 0 ? round1(fairSum / fairCount) : null;
  stats.avgClv = clvCount > 0 ? round1(clvSum / clvCount) : null;
  stats.settledStake = round2(stats.settledStake);
  stats.returns = round2(stats.returns);

  return stats;
}

function groupBy(
  tickets: LedgerTicket[],
  keyOf: (ticket: LedgerTicket) => string,
  labelOf: (key: string, ticket: LedgerTicket) => string = (key) => key
): LedgerBreakdownRow[] {
  const groups = new Map<string, LedgerTicket[]>();
  for (const ticket of tickets) {
    const key = keyOf(ticket);
    const bucket = groups.get(key);
    if (bucket) bucket.push(ticket);
    else groups.set(key, [ticket]);
  }

  return [...groups.entries()]
    .map(([key, bucket]) => ({
      key,
      label: labelOf(key, bucket[0]),
      ...buildStats(bucket),
    }))
    .sort((a, b) => b.tickets - a.tickets || a.label.localeCompare(b.label));
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function normaliseDateIso(value: unknown): string | null {
  return typeof value === 'string' && ISO_DATE.test(value) ? value : null;
}

/** Scope a ledger to one matchday without mutating the stored file. */
export function filterLedgerByDate(
  ledger: LedgerFile,
  dateIso?: string | null
): LedgerFile {
  const date = normaliseDateIso(dateIso);
  if (!date) return ledger;
  return {
    ...ledger,
    tickets: ledger.tickets.filter((ticket) => ticket.dateIso === date),
  };
}

/**
 * Build the scorecard for one day or for inception-to-date. `availableDates`
 * always comes from the unfiltered ledger so the UI's day-picker stays useful
 * when the current day has no tickets.
 */
export function summariseLedger(
  ledger: LedgerFile,
  dateIso?: string | null
): LedgerSummary {
  const scoped = filterLedgerByDate(ledger, dateIso);
  return {
    generatedAt: new Date().toISOString(),
    updatedAt: ledger.updatedAt,
    dateIso: normaliseDateIso(dateIso),
    availableDates: [
      ...new Set(ledger.tickets.map((ticket) => ticket.dateIso)),
    ].sort((a, b) => b.localeCompare(a)),
    ...buildStats(scoped.tickets),
    byVariant: groupBy(scoped.tickets, (ticket) => ticket.label),
    byLegCount: groupBy(
      scoped.tickets,
      (ticket) => String(ticket.legCount),
      (key) => `${key} legs`
    ),
    byPriceQuality: groupBy(
      scoped.tickets,
      (ticket) => ticket.priceQuality,
      (key) =>
        key === 'prematch'
          ? 'Pre-match prices'
          : key === 'live'
            ? 'Captured after kickoff'
            : 'Unknown capture time'
    ),
    recent: [...scoped.tickets]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 12),
  };
}

/** Settles from the archive, then returns the summary the UI renders. */
export async function getLedgerSummary(
  dateIso?: string | null
): Promise<LedgerSummary> {
  const date = normaliseDateIso(dateIso);
  await settleLedgerFromArchives(date ?? undefined);
  return summariseLedger(await readLedgerFile(), date);
}

export { ledgerFile };
