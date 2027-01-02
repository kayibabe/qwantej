import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Fixture } from '../../src/types/fixtures.ts';
import type {
  PromotionReadiness,
  ResearchAuditEvent,
  ResearchAuditEventSummary,
  ResearchAuditSummary,
  ResearchCandidate,
  ResearchMarketFamily,
  ResearchPromotionDecision,
  ResearchReviewResponse,
  RulebookResearchReport,
  RulebookResearchSnapshotFile,
  ShadowBucketStats,
  ShadowSummary,
} from '../../src/types/rulebookResearch.ts';
import { evaluateMarketSettlement, marketSettlementMetrics } from '../../src/utils/accaMath.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';
import { writeJsonAtomic } from './atomicWrite.ts';
import {
  applyMarketContextToCandidate,
  buildPromotionReadiness,
  classifyMarketFamily,
  computeClvPct,
  computePriceShoppingPct,
  emptyShadowBucketStats,
  isSettledStatus,
  MARKET_FAMILY_LABELS,
  PREREGISTRATION_ID,
  RESEARCH_MARKET_FAMILIES,
  summarizeDatedCandidates,
  summarizePriceShopping,
  type DatedCandidate,
  type ResearchClosingQuote,
} from './rulebookResearch.ts';
import { readArchivedSlate } from './slateArchive.ts';
import { closingQuotesBySelection } from './ticketLedger.ts';

const SCHEMA_VERSION = '1.1' as const;
const AUDIT_SCHEMA_VERSION = '1.0' as const;
const AUDIT_FILE = 'audit.jsonl';

export function rulebookResearchDir(): string {
  return (
    process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR ??
    path.join(process.cwd(), 'data', 'rulebook-research')
  );
}

function snapshotPath(dateIso: string): string {
  return path.join(rulebookResearchDir(), `${dateIso}.json`);
}

function auditPath(): string {
  return path.join(rulebookResearchDir(), AUDIT_FILE);
}

function emptyShadowSummary(): ShadowSummary {
  const families = Object.fromEntries(
    RESEARCH_MARKET_FAMILIES.map((family) => [
      family,
      emptyShadowBucketStats(`shadow:${family}`, `Shadow ${MARKET_FAMILY_LABELS[family]}`),
    ])
  ) as Record<ResearchMarketFamily, ShadowBucketStats>;
  return {
    dates: [],
    snapshotCount: 0,
    latestRecordedAt: null,
    buckets: emptyShadowBucketStats(),
    families,
    priceShopping: { samples: 0, avgGapPct: null, atBestPct: null },
    audit: {
      eventCount: 0,
      snapshotEvents: 0,
      decisionEvents: 0,
      chainValid: true,
      latest: [],
    },
  };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry === undefined) continue;
      out[key] = canonicalize(entry);
    }
    return out;
  }
  return value;
}

/** Stable SHA-256 over a JSON-compatible value, independent of key order. */
export function researchContentHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

type AuditEventBody = Omit<ResearchAuditEvent, 'contentHash' | 'eventId'>;

function auditEventHash(body: AuditEventBody): string {
  return researchContentHash({
    schemaVersion: body.schemaVersion,
    type: body.type,
    recordedAt: body.recordedAt,
    dateIso: body.dateIso,
    prevHash: body.prevHash,
    candidates: body.candidates,
    promotion: body.promotion,
    decision: body.decision,
    note: body.note,
  });
}

function eventIdFor(type: ResearchAuditEvent['type'], contentHash: string): string {
  return `${type === 'snapshot' ? 'snap' : 'review'}-${contentHash.slice(0, 16)}`;
}

function summarizeAuditEvent(event: ResearchAuditEvent): ResearchAuditEventSummary {
  return {
    eventId: event.eventId,
    type: event.type,
    recordedAt: event.recordedAt,
    dateIso: event.dateIso,
    contentHash: event.contentHash,
    candidateCount: event.candidates ? event.candidates.length : null,
    decision: event.decision,
    note: event.note,
    promotionReady: event.promotion ? event.promotion.ready : null,
  };
}

async function readAuditLog(): Promise<{ events: ResearchAuditEvent[]; malformed: number }> {
  let raw: string;
  try {
    raw = await fs.readFile(auditPath(), 'utf8');
  } catch {
    return { events: [], malformed: 0 };
  }
  const events: ResearchAuditEvent[] = [];
  let malformed = 0;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as ResearchAuditEvent;
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.contentHash === 'string' &&
        (parsed.type === 'snapshot' || parsed.type === 'promotion_review')
      ) {
        events.push(parsed);
      } else {
        malformed += 1;
      }
    } catch {
      malformed += 1;
    }
  }
  return { events, malformed };
}

function verifyAuditEvents(events: ResearchAuditEvent[], malformed: number): boolean {
  let valid = malformed === 0;
  let previousHash: string | null = null;
  for (const event of events) {
    if (event.prevHash !== previousHash) valid = false;
    const expected = auditEventHash({
      schemaVersion: event.schemaVersion,
      type: event.type,
      recordedAt: event.recordedAt,
      dateIso: event.dateIso,
      prevHash: event.prevHash,
      candidates: event.candidates,
      promotion: event.promotion,
      decision: event.decision,
      note: event.note,
    });
    if (expected !== event.contentHash) valid = false;
    if (event.eventId !== eventIdFor(event.type, event.contentHash)) valid = false;
    previousHash = event.contentHash;
  }
  return valid;
}

/** Valid parsed audit events in append order. */
export async function readAuditEvents(): Promise<ResearchAuditEvent[]> {
  return (await readAuditLog()).events;
}

export async function verifyAuditChain(): Promise<boolean> {
  const log = await readAuditLog();
  return verifyAuditEvents(log.events, log.malformed);
}

async function readAuditSummary(): Promise<ResearchAuditSummary> {
  const { events, malformed } = await readAuditLog();
  return {
    eventCount: events.length,
    snapshotEvents: events.filter((event) => event.type === 'snapshot').length,
    decisionEvents: events.filter((event) => event.type === 'promotion_review').length,
    chainValid: verifyAuditEvents(events, malformed),
    latest: events.slice(-10).reverse().map(summarizeAuditEvent),
  };
}

let auditQueue: Promise<unknown> = Promise.resolve();

function enqueueAudit<T>(task: () => Promise<T>): Promise<T> {
  const run = auditQueue.then(task, task);
  auditQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export interface AppendAuditEventInput {
  type: ResearchAuditEvent['type'];
  recordedAt?: string;
  dateIso: string | null;
  candidates?: ResearchCandidate[] | null;
  promotion?: PromotionReadiness | null;
  decision?: ResearchPromotionDecision | null;
  note?: string | null;
}

/**
 * Appends one JSONL event, chained to the previous event's hash. Existing lines
 * are never rewritten; editing or removing an earlier line breaks chainValid.
 */
async function appendAuditEvent(input: AppendAuditEventInput): Promise<ResearchAuditEvent> {
  return enqueueAudit(async () => {
    const { events } = await readAuditLog();
    const prevHash = events.length > 0 ? events[events.length - 1].contentHash : null;
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    const body: AuditEventBody = {
      schemaVersion: AUDIT_SCHEMA_VERSION,
      type: input.type,
      recordedAt,
      dateIso: input.dateIso,
      prevHash,
      candidates: input.candidates ?? null,
      promotion: input.promotion ?? null,
      decision: input.decision ?? null,
      note: input.note ?? null,
    };
    const contentHash = auditEventHash(body);
    const event: ResearchAuditEvent = {
      ...body,
      contentHash,
      eventId: eventIdFor(body.type, contentHash),
    };
    await fs.mkdir(rulebookResearchDir(), { recursive: true });
    await fs.appendFile(auditPath(), `${JSON.stringify(event)}\n`, 'utf8');
    return event;
  });
}

const nullableNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const nullableString = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

/**
 * Fills fields introduced after schema 1.0 so older snapshots on disk stay
 * readable and keep their original outcomes.
 */
export function normalizeResearchCandidate(
  raw: unknown,
  fallbackDate: string
): ResearchCandidate {
  const input =
    raw && typeof raw === 'object' ? (raw as Partial<ResearchCandidate>) : {};
  const clean = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined)
  ) as Partial<ResearchCandidate>;
  const selectionKey = typeof clean.selectionKey === 'string' ? clean.selectionKey : '';
  const selectionLabel =
    typeof clean.selectionLabel === 'string' && clean.selectionLabel
      ? clean.selectionLabel
      : selectionKey;
  const marketType = clean.marketType ?? 'Goals';
  const odds = nullableNumber(clean.odds) ?? 0;
  const closingOdds =
    typeof clean.closingOdds === 'number' && clean.closingOdds > 1
      ? clean.closingOdds
      : null;
  const bestAvailableOdds =
    typeof clean.bestAvailableOdds === 'number' && clean.bestAvailableOdds > 1
      ? clean.bestAvailableOdds
      : odds > 1
        ? odds
        : null;
  const defaults: ResearchCandidate = {
    key: `${typeof clean.fixtureId === 'string' ? clean.fixtureId : ''}:${selectionKey}`,
    fixtureId: typeof clean.fixtureId === 'string' ? clean.fixtureId : '',
    homeTeam: typeof clean.homeTeam === 'string' ? clean.homeTeam : '',
    awayTeam: typeof clean.awayTeam === 'string' ? clean.awayTeam : '',
    competition: typeof clean.competition === 'string' ? clean.competition : '',
    matchDate: typeof clean.matchDate === 'string' ? clean.matchDate : fallbackDate,
    kickoffTime: typeof clean.kickoffTime === 'string' ? clean.kickoffTime : '',
    kickoffTimestamp: nullableNumber(clean.kickoffTimestamp),
    score: nullableString(clean.score),
    sources: Array.isArray(clean.sources)
      ? clean.sources.filter(
          (source): source is ResearchCandidate['sources'][number] =>
            source === 'Fixed rules' || source === 'Daily stats screen'
        )
      : [],
    selectionKey,
    selectionLabel,
    marketType,
    marketFamily: classifyMarketFamily({ selectionKey, selectionLabel, marketType }),
    marketId: nullableString(clean.marketId),
    bookmaker: nullableString(clean.bookmaker),
    odds,
    bestAvailableOdds,
    bestAvailableBookmaker: nullableString(clean.bestAvailableBookmaker),
    priceShoppingPct: computePriceShoppingPct(odds, bestAvailableOdds),
    closingOdds,
    closingPricedAt: nullableString(clean.closingPricedAt),
    clvPct: computeClvPct(odds, closingOdds),
    status: clean.status ?? 'Pending',
    payoutPerUnit: nullableNumber(clean.payoutPerUnit),
    resultDetail: typeof clean.resultDetail === 'string' ? clean.resultDetail : '',
    ruleId: nullableString(clean.ruleId),
    ruleVersion: nullableString(clean.ruleVersion),
    histHit: nullableNumber(clean.histHit),
    histPicks: nullableNumber(clean.histPicks),
    histAvgOdds: nullableNumber(clean.histAvgOdds),
    histRoi: nullableNumber(clean.histRoi),
    breakEvenHitRate: nullableNumber(clean.breakEvenHitRate),
    edgePts: nullableNumber(clean.edgePts),
    xgHome: nullableNumber(clean.xgHome),
    xgAway: nullableNumber(clean.xgAway),
    totalXg: nullableNumber(clean.totalXg),
    minXg: nullableNumber(clean.minXg),
    xgGap: nullableNumber(clean.xgGap),
    fwStatus: nullableString(clean.fwStatus),
    fwConfidence: nullableString(clean.fwConfidence),
    fwEdge: nullableNumber(clean.fwEdge),
    fwEv: nullableNumber(clean.fwEv),
    verdict:
      clean.verdict === 'approve' || clean.verdict === 'watch' || clean.verdict === 'veto'
        ? clean.verdict
        : 'watch',
    agentAssessments: Array.isArray(clean.agentAssessments) ? clean.agentAssessments : [],
    vetoReasons: Array.isArray(clean.vetoReasons) ? clean.vetoReasons : [],
    warnings: Array.isArray(clean.warnings) ? clean.warnings : [],
  };
  const merged = { ...defaults, ...clean } as ResearchCandidate;
  const mergedOdds = nullableNumber(merged.odds) ?? 0;
  const family = classifyMarketFamily({
    selectionKey: merged.selectionKey,
    selectionLabel: merged.selectionLabel,
    marketType: merged.marketType,
  });
  return {
    ...merged,
    odds: mergedOdds,
    status: merged.status ?? 'Pending',
    marketFamily: family,
    bestAvailableOdds,
    priceShoppingPct: computePriceShoppingPct(mergedOdds, bestAvailableOdds),
    closingOdds,
    clvPct: computeClvPct(mergedOdds, closingOdds),
  };
}

async function listSnapshotFiles(): Promise<string[]> {
  try {
    const names = await fs.readdir(rulebookResearchDir());
    return names
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort();
  } catch {
    return [];
  }
}

async function readSnapshot(fileName: string): Promise<RulebookResearchSnapshotFile | null> {
  try {
    const raw = await fs.readFile(path.join(rulebookResearchDir(), fileName), 'utf8');
    const parsed = JSON.parse(raw) as Partial<RulebookResearchSnapshotFile>;
    if (!parsed || !Array.isArray(parsed.candidates)) return null;
    const dateIso =
      typeof parsed.dateIso === 'string' ? parsed.dateIso : fileName.slice(0, 10);
    const schemaVersion =
      parsed.schemaVersion === '1.1' || parsed.schemaVersion === '1.0'
        ? parsed.schemaVersion
        : '1.0';
    return {
      schemaVersion,
      dateIso,
      recordedAt: typeof parsed.recordedAt === 'string' ? parsed.recordedAt : '',
      contentHash: nullableString(parsed.contentHash) ?? undefined,
      preregistrationId: nullableString(parsed.preregistrationId) ?? undefined,
      candidates: parsed.candidates.map((candidate) =>
        normalizeResearchCandidate(candidate, dateIso)
      ),
    };
  } catch {
    return null;
  }
}

/**
 * Re-grades a saved shadow snapshot against the archived slate when the match
 * has since settled, and joins closing quotes / market context. Already-settled
 * saved outcomes stay as a fallback if the archive has no matching market.
 */
function enrichAndRegrade(
  candidate: ResearchCandidate,
  fixture: Fixture | undefined,
  closingQuotes: Map<string, ResearchClosingQuote>
): ResearchCandidate {
  const enriched = applyMarketContextToCandidate(candidate, fixture, closingQuotes);
  if (!fixture || (fixture.status !== 'Finished' && fixture.status !== 'Void')) {
    return enriched;
  }
  const markets = fixture.allMarkets ?? fixture.markets ?? [];
  const market = markets.find((entry) => {
    if (entry.odds === null || entry.odds === undefined) return false;
    return resolveMarketSelection(entry, fixture).key === enriched.selectionKey;
  });
  if (!market) return enriched;
  const status = evaluateMarketSettlement(fixture, market);
  if (status === 'Pending' || status === 'Live') return enriched;
  const metrics = marketSettlementMetrics(status, enriched.odds, 1);
  const payoutPerUnit =
    isSettledStatus(status) || status === 'Void'
      ? Math.round(metrics.returns * 100) / 100
      : null;
  const score =
    fixture.score?.home !== null &&
    fixture.score?.home !== undefined &&
    fixture.score?.away !== null &&
    fixture.score?.away !== undefined
      ? `${fixture.score.home}-${fixture.score.away}`
      : enriched.score;
  return {
    ...enriched,
    status,
    payoutPerUnit,
    score,
    resultDetail: enriched.resultDetail || (score ? `FT ${score}` : ''),
  };
}

/** Aggregates every saved shadow snapshot into per-verdict and per-family records. */
export async function readShadowSummary(): Promise<ShadowSummary> {
  const files = await listSnapshotFiles();
  const audit = await readAuditSummary();
  if (files.length === 0) {
    return { ...emptyShadowSummary(), audit };
  }

  const closingQuotes = (await closingQuotesBySelection().catch(
    () => new Map<string, { closingOdds: number; closingPricedAt?: string }>()
  )) as Map<string, ResearchClosingQuote>;
  const dates: string[] = [];
  const dated: DatedCandidate[] = [];
  let latestRecordedAt: string | null = null;

  for (const file of files) {
    const snapshot = await readSnapshot(file);
    if (!snapshot) continue;
    dates.push(snapshot.dateIso);
    if (snapshot.recordedAt && (!latestRecordedAt || snapshot.recordedAt > latestRecordedAt)) {
      latestRecordedAt = snapshot.recordedAt;
    }
    const archived = await readArchivedSlate(snapshot.dateIso);
    const fixturesById = new Map(
      (archived?.fixtures ?? []).map((fixture) => [fixture.id, fixture])
    );
    for (const candidate of snapshot.candidates) {
      dated.push({
        dateIso: snapshot.dateIso,
        candidate: enrichAndRegrade(
          candidate,
          fixturesById.get(candidate.fixtureId),
          closingQuotes
        ),
      });
    }
  }

  const pickVerdict = (verdict: ResearchCandidate['verdict']) =>
    dated.filter((entry) => entry.candidate.verdict === verdict);

  const buckets: ShadowBucketStats = {
    approve: summarizeDatedCandidates(pickVerdict('approve'), 'approve', 'Shadow approved'),
    watch: summarizeDatedCandidates(pickVerdict('watch'), 'watch', 'Shadow watch'),
    veto: summarizeDatedCandidates(pickVerdict('veto'), 'veto', 'Shadow veto'),
    all: summarizeDatedCandidates(dated, 'all', 'Shadow all candidates'),
  };

  const families = Object.fromEntries(
    RESEARCH_MARKET_FAMILIES.map((family) => {
      const label = MARKET_FAMILY_LABELS[family];
      const familyDated = dated.filter((entry) => entry.candidate.marketFamily === family);
      const familyPick = (verdict: ResearchCandidate['verdict']) =>
        familyDated.filter((entry) => entry.candidate.verdict === verdict);
      const stats: ShadowBucketStats = {
        approve: summarizeDatedCandidates(
          familyPick('approve'),
          `${family}:approve`,
          `${label} · approved`
        ),
        watch: summarizeDatedCandidates(
          familyPick('watch'),
          `${family}:watch`,
          `${label} · watch`
        ),
        veto: summarizeDatedCandidates(
          familyPick('veto'),
          `${family}:veto`,
          `${label} · veto`
        ),
        all: summarizeDatedCandidates(
          familyDated,
          `${family}:all`,
          `${label} · all candidates`
        ),
      };
      return [family, stats];
    })
  ) as Record<ResearchMarketFamily, ShadowBucketStats>;

  return {
    dates: [...new Set(dates)].sort(),
    snapshotCount: files.length,
    latestRecordedAt,
    buckets,
    families,
    priceShopping: summarizePriceShopping(dated.map((entry) => entry.candidate)),
    audit,
  };
}

/** Upserts the selected date's snapshot, appends an audit event and re-reads. */
export async function saveShadowSnapshot(
  report: RulebookResearchReport
): Promise<ShadowSummary> {
  const recordedAt = new Date().toISOString();
  const preregistrationId = report.preregistration?.id ?? PREREGISTRATION_ID;
  const contentHash = researchContentHash({
    schemaVersion: SCHEMA_VERSION,
    dateIso: report.dateIso,
    recordedAt,
    preregistrationId,
    candidates: report.candidates,
  });
  const file: RulebookResearchSnapshotFile = {
    schemaVersion: SCHEMA_VERSION,
    dateIso: report.dateIso,
    recordedAt,
    contentHash,
    preregistrationId,
    candidates: report.candidates,
  };
  await writeJsonAtomic(snapshotPath(report.dateIso), file);
  await appendAuditEvent({
    type: 'snapshot',
    recordedAt,
    dateIso: report.dateIso,
    candidates: report.candidates,
    promotion: report.promotion ?? null,
    decision: null,
    note: null,
  });
  return readShadowSummary();
}

export class PromotionGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromotionGateError';
  }
}

export interface RecordPromotionReviewInput {
  decision: ResearchPromotionDecision;
  note?: string | null;
  dateIso?: string | null;
}

/**
 * Records a manual promotion decision in the immutable audit trail. Approval is
 * refused while pre-registered family criteria are not all passing; hold and
 * reject are always recordable.
 */
export async function recordPromotionReview(
  input: RecordPromotionReviewInput
): Promise<ResearchReviewResponse> {
  const shadowBefore = await readShadowSummary();
  const promotion = buildPromotionReadiness(shadowBefore);
  if (input.decision === 'approve' && !promotion.ready) {
    throw new PromotionGateError(
      'Promotion criteria are not all passing; only hold or reject can be recorded.'
    );
  }
  const event = await appendAuditEvent({
    type: 'promotion_review',
    dateIso: input.dateIso ?? null,
    candidates: null,
    promotion,
    decision: input.decision,
    note: input.note ?? null,
  });
  const shadow = await readShadowSummary();
  return {
    event: summarizeAuditEvent(event),
    shadow,
    promotion: buildPromotionReadiness(shadow),
  };
}
