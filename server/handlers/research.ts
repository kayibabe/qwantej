import type {
  AnalyticsRefreshResult,
  CombinationRoiResponse,
  GradeFilterResponse,
  HitRateScreenResponse,
  MarketAnalyticsResponse,
  PickAnalyticsResponse,
  PositiveReadMatchesResponse,
  QualifiedPicksResponse,
  RoiAccaResponse,
  RoiRegistryEntry,
  SlateFilterPerformanceResponse,
  TicketReplayResponse,
} from '../../src/types/analytics.ts';
import type { PickRecordsResponse } from '../../src/types/fixtures.ts';
import type { LedgerSummary } from '../../src/types/ledger.ts';
import { isAccaStrategy } from '../../src/utils/strategy.ts';
import { normalizeTicketControls } from '../../src/utils/ticketControls.ts';
import { MAX_RECOMMENDED_LEGS } from '../../src/utils/ticketGuard.ts';
import {
  buildRoiAcca,
  guardRoiAcca,
  isLiveStakingRequest,
} from '../../src/utils/roiAcca.ts';
import {
  buildPositiveReadMatchesResponse,
  positiveCombosFromStudy,
} from '../lib/positiveReadMatches.ts';
import { refreshAnalyticsArchives } from '../lib/analyticsRefresh.ts';
import { computePickRecords } from '../lib/pickRecord.ts';
import {
  computeMarketAnalytics,
  computePickAnalytics,
} from '../lib/pickAnalytics.ts';
import { computeSlateFilterPerformance } from '../lib/slateFilterPerformance.ts';
import {
  buildHitRateScreenResponse,
  DEFAULT_HIT_RATE_CRITERIA,
  loadHitRateSamples,
} from '../lib/hitRateScreen.ts';
import {
  getLockedRulesMonitor,
  getLockedRulesForSlateDate,
} from '../lib/lockedRulesMonitor.ts';
import { buildAcca80ScreenResponse } from '../lib/acca80Screen.ts';
import { buildRulebookScreenResponse } from '../lib/rulebook.ts';
import {
  buildPromotionReadiness,
  buildRulebookResearchReport,
} from '../lib/rulebookResearch.ts';
import {
  PromotionGateError,
  readShadowSummary,
  recordPromotionReview,
  saveShadowSnapshot,
} from '../lib/rulebookResearchStore.ts';
import { closingQuotesBySelection } from '../lib/ticketLedger.ts';
import type {
  ResearchReviewResponse,
  RulebookResearchReport,
} from '../../src/types/rulebookResearch.ts';
import { computeTicketAnalytics } from '../lib/ticketAnalytics.ts';
import { computeCombinationRoi } from '../lib/combinationRoi.ts';
import { computeGradeFilter } from '../lib/gradeFilter.ts';
import { buildQualifiedPicksResponse } from '../lib/qualifiedPicks.ts';
import { readRoiRegistry } from '../lib/roiRegistry.ts';
import { attachFrameworkAssessments } from '../lib/frameworkAssessment.ts';
import {
  buildTeamKeyResolver,
  getFrameworkHistory,
} from '../lib/frameworkHistory.ts';
import { getMarketCalibration } from '../lib/marketCalibration.ts';
import { getProbabilityCalibration } from '../lib/probabilityCalibration.ts';
import { applyFrameworkSlateControls } from '../lib/frameworkSlate.ts';
import { hydrateFromDecisionLog } from '../lib/decisionReplay.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
} from '../lib/slateArchive.ts';
import { getLedgerSummary } from '../lib/ticketLedger.ts';
import { getTodayIsoDate } from '../lib/time.ts';
import {
  asDateIso,
  asRecord,
  errorMessage,
  fail,
  frameworkAccumulatorCheck,
  ok,
  parseMaxLegs,
  parseTargetOdds,
  type ApiResult,
  type ErrorBody,
  type SlateLoader,
} from './shared.ts';

export function createResearchHandlers(getSlate: SlateLoader) {
  /**
   * Historical hit rates for the three per-match picks. Archive-backed and
   * strategy-aware; deliberately does not require an API key or a live slate.
   */
  async function getPickRecords(
    body: unknown
  ): Promise<ApiResult<PickRecordsResponse | ErrorBody>> {
    const source =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    try {
      return ok(await computePickRecords(strategy));
    } catch (error) {
      console.error('Error computing pick records:', error);
      return fail(500, errorMessage(error, 'Failed to build pick records.'));
    }
  }

  /**
   * Inception-to-date hit rate, net P&L and ROI for featured picks and for every
   * individual market on the archived board. Same strategy awareness as the
   * board's pick records, but across the full archive and with flat-stake money.
   *
   * Prices are strict prematch quotes by default: an in-play price settled
   * against the final score is not a bet anyone could have placed, so it must
   * not move a performance figure. Pass `prematchOnly: false` for the raw slice.
   */
  async function getPickAnalytics(
    body: unknown
  ): Promise<ApiResult<PickAnalyticsResponse | ErrorBody>> {
    const source =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    const force = source.force === true;
    const prematchOnly = source.prematchOnly !== false;
    try {
      return ok(await computePickAnalytics(strategy, force, { prematchOnly }));
    } catch (error) {
      console.error('Error computing pick analytics:', error);
      return fail(500, errorMessage(error, 'Failed to build pick analytics.'));
    }
  }

  /**
   * Individual-markets table, optionally rebuilt for picks whose own archived
   * odds clear `minOdds`. Uses the same cached scan as `/api/analytics/picks`.
   */
  async function getMarketAnalytics(
    body: unknown
  ): Promise<ApiResult<MarketAnalyticsResponse | ErrorBody>> {
    const source =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    const force = source.force === true;
    const prematchOnly = source.prematchOnly !== false;
    const rawMinOdds = source.minOdds;
    const parsedMinOdds =
      typeof rawMinOdds === 'number'
        ? rawMinOdds
        : typeof rawMinOdds === 'string' && rawMinOdds.trim() !== ''
          ? Number(rawMinOdds)
          : null;
    const minOdds =
      parsedMinOdds !== null &&
      Number.isFinite(parsedMinOdds) &&
      parsedMinOdds > 0
        ? parsedMinOdds
        : null;
    try {
      return ok(
        await computeMarketAnalytics(strategy, {
          prematchOnly,
          minOdds,
          force,
        })
      );
    } catch (error) {
      console.error('Error computing market analytics:', error);
      return fail(500, errorMessage(error, 'Failed to build market analytics.'));
    }
  }

  /** Match Slate performance at the requested fair-probability filter floors. */
  async function getSlateFilterPerformance(
    body: unknown
  ): Promise<ApiResult<SlateFilterPerformanceResponse | ErrorBody>> {
    const source =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    try {
      return ok(await computeSlateFilterPerformance(source.force === true));
    } catch (error) {
      console.error('Error computing Match Slate filter performance:', error);
      return fail(
        500,
        errorMessage(error, 'Failed to build Match Slate filter performance.')
      );
    }
  }

  /**
   * Daily 80% hit-rate accumulator-rule screen. Uses per-market odds windows
   * (from the 80% study) and excludes the reviewed matchday from history.
   */
  async function getAcca80Screen(
    body: unknown
  ): Promise<ApiResult<import('../../src/types/analytics.ts').Acca80ScreenResponse | ErrorBody>> {
    const source = asRecord(body);
    const force = source.force === true;
    const live = source.live === true;
    const requestedDate = asDateIso(source.dateIso);
    try {
      const archiveDates = await listArchivedSlateDates();
      const availableDates = archiveDates.slice(0, 30);
      const dateIso = requestedDate ?? availableDates[0] ?? getTodayIsoDate();
      const fixtures = live
        ? (await getSlate(dateIso, force)).fixtures
        : (await readArchivedSlate(dateIso))?.fixtures ?? [];
      return ok(await buildAcca80ScreenResponse({ dateIso, source: live ? 'live' : 'archive', fixtures, force }));
    } catch (error) {
      console.error('Error building 80% acca screen:', error);
      return fail(500, errorMessage(error, 'Could not build the 80% acca screen.'));
    }
  }

  /**
   * Qualified Acca Rulebook: merged screen + monitor.
   * 80% acca odds windows + locked-rules context guards, qualified by
   * historical hit rate (reviewed day excluded). Includes break-even/ROI and
   * a retrospective monitor across archived slates.
   */
  async function getRulebookScreen(
    body: unknown
  ): Promise<ApiResult<import('../../src/types/analytics.ts').RulebookScreenResponse | ErrorBody>> {
    const source = asRecord(body);
    const force = source.force === true;
    const live = source.live === true;
    const requestedDate = asDateIso(source.dateIso);
    try {
      const archiveDates = await listArchivedSlateDates();
      const availableDates = archiveDates.slice(0, 30);
      const dateIso = requestedDate ?? availableDates[0] ?? getTodayIsoDate();
      const fixtures = live
        ? (await getSlate(dateIso, force)).fixtures
        : (await readArchivedSlate(dateIso))?.fixtures ?? [];
      return ok(await buildRulebookScreenResponse({ dateIso, source: live ? 'live' : 'archive', fixtures, force }));
    } catch (error) {
      console.error('Error building rulebook screen:', error);
      return fail(500, errorMessage(error, 'Could not build the rulebook screen.'));
    }
  }

  /**
   * Daily screen of matches that offer markets with a historically strong hit
   * rate at the configured odds floor. Uses all archived market parameters and
   * excludes the reviewed matchday from the study (out-of-sample labels).
   * Descriptive research, not a value/edge signal.
   */
  async function getHitRateScreen(
    body: unknown
  ): Promise<ApiResult<HitRateScreenResponse | ErrorBody>> {
    const source = asRecord(body);
    const force = source.force === true;
    const live = source.live === true;
    const requestedDate = asDateIso(source.dateIso);
    const minHitRate =
      typeof source.minHitRate === 'number' && Number.isFinite(source.minHitRate)
        ? Math.min(100, Math.max(0, source.minHitRate))
        : DEFAULT_HIT_RATE_CRITERIA.minHitRate;
    const minPicks =
      typeof source.minPicks === 'number' && Number.isFinite(source.minPicks)
        ? Math.max(1, Math.round(source.minPicks))
        : DEFAULT_HIT_RATE_CRITERIA.minPicks;
    const minOdds =
      typeof source.minOdds === 'number' && Number.isFinite(source.minOdds)
        ? Math.max(1.01, source.minOdds)
        : DEFAULT_HIT_RATE_CRITERIA.minOdds;
    try {
      const archiveDates = await listArchivedSlateDates();
      const availableDates = archiveDates.slice(0, 30);
      const dateIso = requestedDate ?? availableDates[0] ?? getTodayIsoDate();
      const samples = await loadHitRateSamples(force);
      const fixtures = live
        ? (await getSlate(dateIso, force)).fixtures
        : (await readArchivedSlate(dateIso))?.fixtures ?? [];
      return ok(
        buildHitRateScreenResponse({
          dateIso,
          source: live ? 'live' : 'archive',
          fixtures,
          samples,
          criteria: { minHitRate, minPicks, minOdds },
        })
      );
    } catch (error) {
      console.error('Error building hit-rate screen:', error);
      return fail(500, errorMessage(error, 'Could not build the hit-rate screen.'));
    }
  }

  /**
   * Section x confidence band x market ROI study, rebuilt from the same archived
   * slates the other analytics tables use. Read-only and strategy-aware.
   */
  async function getCombinationRoi(
    body: unknown
  ): Promise<ApiResult<CombinationRoiResponse | ErrorBody>> {
    const source =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    const force = source.force === true;
    try {
      return ok(await computeCombinationRoi(strategy, force));
    } catch (error) {
      console.error('Error computing combination ROI:', error);
      return fail(500, errorMessage(error, 'Failed to build the combination ROI study.'));
    }
  }

  /**
   * Archived High + Solid Recommended Angle cards with their settlement result,
   * plus one hypothetical accumulator replay per matchday built from that pool.
   * Prematch prices only; the filter is a risk screen, not an edge signal.
   */
  async function getGradeFilter(
    body: unknown
  ): Promise<ApiResult<GradeFilterResponse | ErrorBody>> {
    const source = asRecord(body);
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    const legs = typeof source.legs === 'number' ? source.legs : 2;
    const force = source.force === true;
    try {
      return ok(await computeGradeFilter(strategy, legs, force));
    } catch (error) {
      console.error('Error computing grade filter:', error);
      return fail(500, errorMessage(error, 'Failed to build the grade filter.'));
    }
  }

  /**
   * Matches for one matchday whose featured cards hit a historically positive
   * section x band x market read. The archive is the default; `live: true` opts
   * into the upstream slate for upcoming matches.
   *
   * An archived review excludes its own matchday from the display study, so the
   * label is out-of-sample. A second study, cut one contributing matchday
   * earlier, marks which cells stayed positive for the Confirmed badge.
   */
  async function getPositiveReadMatches(
    body: unknown
  ): Promise<ApiResult<PositiveReadMatchesResponse | ErrorBody>> {
    const source = asRecord(body);
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    const force = source.force === true;
    const live = source.live === true;
    const requestedDate = asDateIso(source.dateIso);

    try {
      const archiveDates = await listArchivedSlateDates();
      const availableDates = archiveDates.slice(0, 30);
      const dateIso = requestedDate ?? availableDates[0] ?? getTodayIsoDate();

      // An archived review must not let the reviewed day's results into the ROI
      // that labels it, otherwise the feed looks prescient by construction. Live
      // mode is forward-looking, so there is nothing to exclude.
      const displayExclusions = live ? [] : [dateIso];
      const study = await computeCombinationRoi(strategy, force, {
        excludeDates: displayExclusions,
      });

      // Confirmation needs a second cut: drop the latest matchday that contributed
      // to the display study and check the cell was still positive there. A cell
      // that only appears once never earns the badge.
      const priorExclusions = study.lastDateIso
        ? [...displayExclusions, study.lastDateIso]
        : displayExclusions;
      const priorStudy =
        priorExclusions.length > 0
          ? await computeCombinationRoi(strategy, force, {
              excludeDates: priorExclusions,
            })
          : study;

      const combos = positiveCombosFromStudy(study, priorStudy);

      const fixtures = live
        ? (await getSlate(dateIso, force)).fixtures
        : (await readArchivedSlate(dateIso))?.fixtures ?? [];

      return ok(
        buildPositiveReadMatchesResponse({
          strategy,
          dateIso,
          source: live ? 'live' : 'archive',
          fixtures,
          combos,
          availableDates,
          studyGeneratedAt: study.generatedAt,
          studyExcludedDateIso: live ? null : dateIso,
          minSample: study.minSample,
        })
      );
    } catch (error) {
      console.error('Error building positive-read matches:', error);
      return fail(500, errorMessage(error, 'Could not load matches for the positive reads.'));
    }
  }

  /**
   * Merges freshly published results into recent archived slates. The analytics
   * page calls this on load and while it is open, so a finished match reaches all
   * tables without waiting for the nightly job or a manual refresh.
   */
  async function refreshAnalytics(
    body: unknown = {}
  ): Promise<ApiResult<AnalyticsRefreshResult | ErrorBody>> {
    const source =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    try {
      return ok(
        await refreshAnalyticsArchives({
          lookbackDays: Number.isFinite(Number(source.lookbackDays))
            ? Number(source.lookbackDays)
            : undefined,
          maxDates: Number.isFinite(Number(source.maxDates))
            ? Number(source.maxDates)
            : undefined,
        })
      );
    } catch (error) {
      console.error('Error refreshing analytics results:', error);
      return fail(502, errorMessage(error, 'Failed to refresh archived results.'));
    }
  }

  /**
   * Inception-to-date replay of the accumulator slip: every ticket shape,
   * strategy, min-odds target and leg cap settled against clean pre-match prices.
   */
  async function getTicketAnalytics(
    body: unknown
  ): Promise<ApiResult<TicketReplayResponse | ErrorBody>> {
    const source = asRecord(body);
    const controls = normalizeTicketControls(source);
    const force = source.force === true;
    try {
      return ok(
        await computeTicketAnalytics(
          controls.strategy,
          controls.minOdds,
          controls.maxLegs,
          force
        )
      );
    } catch (error) {
      console.error('Error computing ticket analytics:', error);
      return fail(500, errorMessage(error, 'Failed to build ticket analytics.'));
    }
  }

  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

  function asDateIso(value: unknown): string | undefined {
    return typeof value === 'string' && ISO_DATE.test(value) ? value : undefined;
  }

  function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  async function getLedgerSummaryResult(query?: unknown): Promise<
    ApiResult<LedgerSummary | ErrorBody>
  > {
    try {
      return ok(await getLedgerSummary(asDateIso(asRecord(query).dateIso)));
    } catch (error) {
      console.error('Error reading ledger summary:', error);
      return fail(500, 'Could not read the shadow ticket ledger.');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Positive-ROI research flow                                          */
  /* ------------------------------------------------------------------ */

  function requestedRoiDate(source: Record<string, unknown>): string {
    const value = source.dateIso ?? source.date;
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? value
      : getTodayIsoDate();
  }

  /** Read-only view of the persisted promotion registry. */
  async function getRoiRegistry(body: unknown): Promise<
    ApiResult<{ strategy: string; entries: RoiRegistryEntry[]; generatedAt: string } | ErrorBody>
  > {
    const source = asRecord(body);
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    try {
      return ok({
        strategy,
        entries: await readRoiRegistry(strategy),
        generatedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error('Error reading ROI registry:', error);
      return fail(500, 'Could not read the ROI registry.');
    }
  }

  /** Daily qualified-matches table: whitelist joined to the board's three cards. */
  async function getQualifiedPicks(body: unknown): Promise<
    ApiResult<QualifiedPicksResponse | ErrorBody>
  > {
    const source = asRecord(body);
    const dateIso = requestedRoiDate(source);
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    try {
      const [loaded, registry] = await Promise.all([
        getSlate(dateIso, source.forceRefresh === true),
        readRoiRegistry(strategy),
      ]);
      const frameworkHistory = await getFrameworkHistory();
      const [calibration, probabilityCalibration] = await Promise.all([
        getMarketCalibration(),
        getProbabilityCalibration(dateIso),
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
        dateIso,
        decisionTime
      );
      const fixtures = await hydrateFromDecisionLog(
        controlled.fixtures,
        dateIso,
        decisionTime
      );
      const response = buildQualifiedPicksResponse(
        dateIso,
        fixtures,
        registry,
        strategy
      );
      return ok(response);
    } catch (error) {
      console.error('Error building qualified picks:', error);
      return fail(500, errorMessage(error, 'Could not build the qualified-picks table.'));
    }
  }

  /** Research accumulator: 5.00+ odds from promoted markets only. */
  async function buildRoiAccaTicket(body: unknown): Promise<
    ApiResult<RoiAccaResponse | ErrorBody>
  > {
    if (isLiveStakingRequest(body)) {
      return fail(
        400,
        'Generated ROI tickets are research/shadow-only; live staking is not supported.'
      );
    }
    const source = asRecord(body);
    const dateIso = requestedRoiDate(source);
    const strategy = isAccaStrategy(source.strategy) ? source.strategy : 'balanced';
    const targetOdds = source.targetOdds === undefined
      ? 5
      : parseTargetOdds(source.targetOdds);
    const maxLegs =
      source.maxLegs === undefined
        ? MAX_RECOMMENDED_LEGS
        : parseMaxLegs(source.maxLegs);
    try {
      const [loaded, registry] = await Promise.all([
        getSlate(dateIso, source.forceRefresh === true),
        readRoiRegistry(strategy),
      ]);
      const frameworkHistory = await getFrameworkHistory();
      const [calibration, probabilityCalibration] = await Promise.all([
        getMarketCalibration(),
        getProbabilityCalibration(dateIso),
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
        dateIso,
        decisionTime
      );
      const fixtures = await hydrateFromDecisionLog(
        controlled.fixtures,
        dateIso,
        decisionTime
      );
      const built = buildRoiAcca(fixtures, registry, strategy, {
        targetOdds,
        maxLegs,
      });
      const graded = guardRoiAcca(built.legs);
      const accaCheck = frameworkAccumulatorCheck(built.legs);
      const frameworkReason =
        accaCheck && accaCheck.status !== 'QUALIFIED'
          ? ` Framework: ${accaCheck.reasonCodes.join(', ')}.`
          : '';
      return ok({
        ...built,
        dateIso,
        economics: graded.economics,
        recommended: false,
        mode: 'research-shadow',
        stake: 1,
        reason: `${graded.reason}${frameworkReason}`,
        riskWarning: graded.riskWarning,
      });
    } catch (error) {
      console.error('Error building ROI accumulator:', error);
      return fail(500, errorMessage(error, 'Could not build the ROI accumulator.'));
    }
  }
  async function getLockedRulesMonitorResult(
    body: unknown
  ): Promise<ApiResult<any>> {
    const source = asRecord(body);
    const fromDate = asDateIso(source.fromDate) ?? asDateIso(source.from);
    const toDate = asDateIso(source.toDate) ?? asDateIso(source.to);
    const includeLegs = source.includeLegs !== false;
    const live = source.live === true;
    const dateIso = asDateIso(source.dateIso) ?? (fromDate && fromDate === toDate ? fromDate : null);
    try {
      if (live && dateIso) {
        const slate = await getSlate(dateIso, source.force === true);
        return ok(await getLockedRulesForSlateDate({ dateIso, fixtures: slate.fixtures }));
      }
      return ok(await getLockedRulesMonitor({ fromDate, toDate, includeLegs }));
    } catch (error) {
      console.error('Error building locked-rules monitor:', error);
      return fail(500, errorMessage(error, 'Could not build the locked-rules monitor.'));
    }
  }

  /**
   * Admin-only shadow copy of the Picks page. It runs the price-aware agent
   * gates and promotion checks away from daily users; nothing here feeds the
   * Matchday Slate, Pro pick surfaces or ticket builders.
   */
  async function computeRulebookResearchReport(body: unknown): Promise<RulebookResearchReport> {
    const source = asRecord(body);
    const force = source.force === true;
    const live = source.live === true;
    const requestedDate = asDateIso(source.dateIso);
    const archiveDates = await listArchivedSlateDates();
    const availableDates = archiveDates.slice(0, 30);
    const dateIso = requestedDate ?? availableDates[0] ?? getTodayIsoDate();
    const archivedFixtures = live ? null : (await readArchivedSlate(dateIso))?.fixtures ?? [];
    const fixtures = live ? (await getSlate(dateIso, force)).fixtures : archivedFixtures ?? [];
    const rulebook = await buildRulebookScreenResponse({
      dateIso,
      source: live ? 'live' : 'archive',
      fixtures,
      force,
    });
    const lockedDay = await getLockedRulesForSlateDate({ dateIso, fixtures });
    const fixedRulesLifetime = await getLockedRulesMonitor({ includeLegs: false });
    const shadow = await readShadowSummary();
    const closingQuotes = await closingQuotesBySelection().catch(
      () => new Map<string, { closingOdds: number; closingPricedAt?: string }>()
    );
    return buildRulebookResearchReport({
      dateIso,
      rulebook,
      lockedDay,
      fixedRulesLifetime,
      shadow,
      fixtures,
      closingQuotes,
    });
  }

  async function getRulebookResearch(
    body: unknown
  ): Promise<ApiResult<RulebookResearchReport | ErrorBody>> {
    try {
      return ok(await computeRulebookResearchReport(body));
    } catch (error) {
      console.error('Error building rulebook research report:', error);
      return fail(500, errorMessage(error, 'Could not build the picks research report.'));
    }
  }

  async function saveRulebookResearchSnapshot(
    body: unknown
  ): Promise<ApiResult<RulebookResearchReport | ErrorBody>> {
    try {
      const report = await computeRulebookResearchReport(body);
      const shadow = await saveShadowSnapshot(report);
      return ok({
        ...report,
        shadow,
        promotion: buildPromotionReadiness(shadow),
      });
    } catch (error) {
      console.error('Error saving rulebook research snapshot:', error);
      return fail(500, errorMessage(error, 'Could not save the shadow snapshot.'));
    }
  }

  /** Appends a manual hold/approve/reject decision to the research audit trail. */
  async function reviewRulebookResearchPromotion(
    body: unknown
  ): Promise<ApiResult<ResearchReviewResponse | ErrorBody>> {
    const source = asRecord(body);
    const decision =
      source.decision === 'hold' || source.decision === 'approve' || source.decision === 'reject'
        ? source.decision
        : null;
    if (!decision) {
      return fail(400, 'Decision must be hold, approve or reject.');
    }
    const note = typeof source.note === 'string' ? source.note.trim() : '';
    if (note.length > 500) {
      return fail(400, 'Review note must be 500 characters or fewer.');
    }
    const dateIso = asDateIso(source.dateIso);
    try {
      return ok(
        await recordPromotionReview({
          decision,
          note: note || null,
          dateIso,
        })
      );
    } catch (error) {
      if (error instanceof PromotionGateError) {
        return fail(409, error.message);
      }
      console.error('Error recording promotion review:', error);
      return fail(500, errorMessage(error, 'Could not record the promotion review.'));
    }
  }

  return {
    getPickRecords,
    getPickAnalytics,
    getMarketAnalytics,
    getSlateFilterPerformance,
    getHitRateScreen,
    getLockedRulesMonitorResult,
    getAcca80Screen,
    getRulebookScreen,
    getRulebookResearch,
    saveRulebookResearchSnapshot,
    reviewRulebookResearchPromotion,
    getCombinationRoi,
    getGradeFilter,
    getPositiveReadMatches,
    refreshAnalytics,
    getTicketAnalytics,
    getLedgerSummaryResult,
    getRoiRegistry,
    getQualifiedPicks,
    buildRoiAccaTicket,
  };
}
