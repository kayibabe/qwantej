import type {
  AiAccumulatorResponse,
  AiBriefingResponse,
  AiPerformanceResponse,
  AiRiskMode,
} from '../../src/types/ai.ts';
import type { AccaStrategy } from '../../src/types/fixtures.ts';
import { isAccaStrategy } from '../../src/utils/strategy.ts';
import {
  buildAiAccumulator,
  buildBriefing,
} from '../lib/aiBriefing.ts';
import {
  recordAiAccumulator,
  recordAiBriefing,
} from '../lib/aiDeskArchive.ts';
import { buildNarratives } from '../lib/aiNarrative.ts';
import { computeAiPerformance } from '../lib/aiPerformance.ts';
import { computeCombinationRoi } from '../lib/combinationRoi.ts';
import { computePickAnalytics } from '../lib/pickAnalytics.ts';
import { buildQualifiedPicksResponse } from '../lib/qualifiedPicks.ts';
import { readRoiRegistry } from '../lib/roiRegistry.ts';
import { createSingleFlight, createTtlCache } from '../lib/cache.ts';
import { attachFrameworkAssessments } from '../lib/frameworkAssessment.ts';
import {
  buildTeamKeyResolver,
  getFrameworkHistory,
} from '../lib/frameworkHistory.ts';
import { getMarketCalibration } from '../lib/marketCalibration.ts';
import { getProbabilityCalibration } from '../lib/probabilityCalibration.ts';
import { applyFrameworkSlateControls } from '../lib/frameworkSlate.ts';
import { hydrateFromDecisionLog } from '../lib/decisionReplay.ts';
import { getLedgerSummary } from '../lib/ticketLedger.ts';
import { formatDisplayDate, getTodayIsoDate } from '../lib/time.ts';
import {
  DEFAULT_TARGET_ODDS,
  SOURCE_LINKS,
  asDateIso,
  asRecord,
  errorMessage,
  fail,
  ok,
  parseMaxLegs,
  parseMinScore,
  parseTargetOdds,
  type ApiResult,
  type ErrorBody,
  type SlateLoader,
} from './shared.ts';

export function createAiHandlers(getSlate: SlateLoader) {
  /* ------------------------------------------------------------------ */
  /* AI desk: free local ensemble + optional free-tier narrative         */
  /* ------------------------------------------------------------------ */

  const AI_BRIEFING_TTL_MS = 2 * 60 * 1000;
  const aiBriefingCache = createTtlCache<AiBriefingResponse>(AI_BRIEFING_TTL_MS, 24);
  const aiBriefingFlight = createSingleFlight<ApiResult<AiBriefingResponse | ErrorBody>>();

  function parseAiRiskMode(value: unknown): AiRiskMode {
    return value === 'conservative' || value === 'aggressive' ? value : 'balanced';
  }

  function parseAiFilter(value: unknown, maxLength: number, pattern: RegExp): string {
    if (typeof value !== 'string') return 'all';
    const trimmed = value.trim();
    return trimmed.length <= maxLength && pattern.test(trimmed) ? trimmed : 'all';
  }

  interface AiSharedInput {
    dateIso: string;
    strategy: AccaStrategy;
    marketFilter: string;
    competitionFilter: string;
    riskMode: AiRiskMode;
  }

  function readAiRequest(body: unknown): AiSharedInput {
    const source = asRecord(body);
    const dateIso = asDateIso(source.dateIso ?? source.date) ?? getTodayIsoDate();
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    return {
      dateIso,
      strategy,
      marketFilter: parseAiFilter(source.marketFilter ?? source.market, 40, /^[A-Za-z0-9 .-]+$/),
      competitionFilter: parseAiFilter(
        source.competitionFilter ?? source.competition,
        80,
        /^[A-Za-z0-9 &'-]+$/
      ),
      riskMode: parseAiRiskMode(source.riskMode),
    };
  }

  function aiArchiveScope(request: AiSharedInput) {
    return {
      dateIso: request.dateIso,
      strategy: request.strategy,
      marketFilter: request.marketFilter,
      competitionFilter: request.competitionFilter,
    };
  }

  /** Archiving is a reference side-effect: a disk failure must not fail a briefing. */
  async function safelyArchiveAi(task: () => Promise<void>, label: string): Promise<void> {
    try {
      await task();
    } catch (error) {
      console.error(`Could not archive ${label}:`, error);
    }
  }

  /**
   * One archive-backed read across the whole workbench: slate, analytics, ROI
   * registry, daily qualified table, shadow ledger and provenance. The only
   * network hop is the optional free-tier narrative model, and it receives
   * computed numbers rather than raw user data.
   */
  function getAiBriefing(body: unknown): Promise<ApiResult<AiBriefingResponse | ErrorBody>> {
    const request = readAiRequest(body);
    const key = `${request.dateIso}|${request.strategy}|${request.marketFilter}|${request.competitionFilter}`;
    const cached = aiBriefingCache.get(key);
    if (cached) return Promise.resolve(ok(cached));

    return aiBriefingFlight.run(key, async () => {
      try {
        const loaded = await getSlate(request.dateIso, false);
        const frameworkHistory = await getFrameworkHistory();
        const [calibration, probabilityCalibration] = await Promise.all([
          getMarketCalibration(),
          getProbabilityCalibration(request.dateIso),
        ]);
        const resolveTeamKey = buildTeamKeyResolver(frameworkHistory);
        const decisionTime = Date.now();
        const assessed = attachFrameworkAssessments(
          loaded.fixtures,
          frameworkHistory,
          decisionTime,
          calibration,
          resolveTeamKey,
          probabilityCalibration
        );
        const controlled = await applyFrameworkSlateControls(
          assessed,
          request.dateIso,
          decisionTime
        );
        const fixtures = await hydrateFromDecisionLog(
          controlled.fixtures,
          request.dateIso,
          decisionTime
        );

        const [analytics, combination, registry, ledger] = await Promise.all([
          computePickAnalytics(request.strategy, false),
          computeCombinationRoi(request.strategy, false),
          readRoiRegistry(request.strategy),
          getLedgerSummary(),
        ]);
        const qualified = buildQualifiedPicksResponse(
          request.dateIso,
          fixtures,
          registry,
          request.strategy
        );

        const shared = {
          fixtures,
          dateIso: request.dateIso,
          displayDate: formatDisplayDate(request.dateIso),
          strategy: request.strategy,
          marketFilter: request.marketFilter,
          competitionFilter: request.competitionFilter,
          analytics,
          combination,
          registry,
          qualified,
          ledger,
          calibration,
          sources: SOURCE_LINKS(request.dateIso),
        };

        const result = buildBriefing(shared);
        const narrative = await buildNarratives(
          request.dateIso,
          request.marketFilter,
          result.picks
        );
        for (const pick of result.picks) {
          const text = narrative.narratives[`${pick.fixtureId}:${pick.marketId}`];
          if (text) pick.narrative = text;
        }
        result.narrativeProvider = narrative.provider;
        result.narrativeNote = narrative.note;
        await safelyArchiveAi(
          () => recordAiBriefing(aiArchiveScope(request), result),
          'AI briefing snapshot'
        );
        aiBriefingCache.set(key, result);
        return ok(result);
      } catch (error) {
        console.error('Error building AI briefing:', error);
        return fail(
          500,
          errorMessage(error, 'Could not build the AI football briefing.')
        );
      }
    });
  }

  /** Risk-controlled accumulator assembled from the same ranked picks. */
  async function getAiAccumulator(
    body: unknown
  ): Promise<ApiResult<AiAccumulatorResponse | ErrorBody>> {
    const request = readAiRequest(body);
    const source = asRecord(body);
    const targetOdds = parseTargetOdds(source.targetOdds ?? DEFAULT_TARGET_ODDS);
    const maxLegs = parseMaxLegs(source.maxLegs);
    const minScore = parseMinScore(source.minScore);

    try {
      const briefingResult = await getAiBriefing(body);
      if (briefingResult.status !== 200 || !('picks' in briefingResult.body)) {
        return fail(briefingResult.status, 'Could not load the picks needed for an accumulator.');
      }
      const briefing = briefingResult.body as AiBriefingResponse;
      const ticket: AiAccumulatorResponse = {
        ...buildAiAccumulator({
          dateIso: request.dateIso,
          picks: briefing.picks,
          targetOdds,
          maxLegs,
          riskMode: request.riskMode,
          minScore,
        }),
        minScore,
      };
      await safelyArchiveAi(
        () =>
          recordAiAccumulator(
            aiArchiveScope(request),
            briefing.modelVersion,
            { riskMode: request.riskMode, targetOdds, maxLegs, minScore },
            ticket
          ),
        'research slip snapshot'
      );
      return ok(ticket);
    } catch (error) {
      console.error('Error building research slip:', error);
      return fail(500, errorMessage(error, 'Could not build the research slip.'));
    }
  }

  /** Settled hit rate and flat-stake ROI for archived AI Desk picks. */
  async function getAiPerformance(
    query: unknown
  ): Promise<ApiResult<AiPerformanceResponse | ErrorBody>> {
    const source = asRecord(query);
    const singleDate = asDateIso(source.dateIso);
    const modelVersion =
      typeof source.modelVersion === 'string' && source.modelVersion.trim()
        ? source.modelVersion.trim().slice(0, 80)
        : undefined;
    try {
      return ok(
        await computeAiPerformance({
          fromDateIso: singleDate ?? asDateIso(source.from ?? source.fromDateIso),
          toDateIso: singleDate ?? asDateIso(source.to ?? source.toDateIso),
          modelVersion,
        })
      );
    } catch (error) {
      console.error('Error computing AI Desk performance:', error);
      return fail(500, errorMessage(error, 'Could not compute AI Desk performance.'));
    }
  }
  return {
    getAiBriefing,
    getAiAccumulator,
    getAiPerformance,
  };
}
