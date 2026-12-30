import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronRight,
  Copy,
  FlaskConical,
  Lock,
  RefreshCw,
  Shuffle,
  Target,
  Unlock,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AccaLeg,
  AccaStrategy,
  Fixture,
  FrameworkSlateSummary,
  MarketTicketTierId,
} from '../types/fixtures.ts';
import {
  calculatePotentialReturn,
  calculateTotalOdds,
  evaluateMarketSettlement,
  evaluateTicketSettlement,
  formatTicketForCopy,
  getFixtureMatchResultSummary,
} from '../utils/accaMath.ts';
import { fmtMwk } from '../utils/format.ts';
import {
  formatLeaguePosition,
  LEAGUE_POSITION_TITLE,
} from '../utils/leaguePosition.ts';
import { noQualifiedPicksCopy } from '../utils/frameworkAvailability.ts';
import { isPreMatchFixture } from '../utils/priceQuality.ts';
import {
  TICKET_STRATEGY_OPTIONS,
  TICKET_TARGET_ODDS_OPTIONS,
} from '../utils/ticketControls.ts';
import { guardTicket, MAX_RECOMMENDED_LEGS } from '../utils/ticketGuard.ts';
import { MATCH_METRIC_TONE } from '../utils/uiTone.ts';
import {
  TICKET_SHAPES,
  matchTicketShape,
  type TicketShape,
} from '../utils/ticketShapes.ts';
import { SettlementLabel } from './SettlementLabel.tsx';
import { MarketLabelText } from './ui/MarketLabel.tsx';
import { useMatchDetail } from './fixtures/MatchDetailProvider.tsx';

interface AccaTicketSlipProps {
  legs: AccaLeg[];
  fixtures: Fixture[];
  minOdds: number;
  strategy: AccaStrategy;
  /** Active market-priced tier, or null for the legacy model/edge builder. */
  marketTier?: MarketTicketTierId | null;
  /** Suggested ticket name shown as a preview before saving. */
  slipName?: string | null;
  displayDate: string;
  /** Matchday framework summary, used to explain an empty auto-built ticket. */
  framework?: FrameworkSlateSummary;
  stake: number;
  onChangeStake: (stake: number) => void;
  onChangeStrategy: (strategy: AccaStrategy) => void;
  onChangeMinOdds: (minOdds: number) => void;
  onApplyShape: (shape: TicketShape) => void;
  onRemoveLeg: (fixtureId: string) => void;
  onToggleLock: (fixtureId: string) => void;
  onAutoCompleteToTarget: () => void;
  onRebuildUnlocked: () => void;
  onResetRecommended: () => void;
  onClearAll: () => void;
  /** Resolves only once the ticket has actually been persisted. */
  onSaveTicket: (stake: number) => Promise<boolean>;
  /** True when this exact ticket (selections, matchday, stake) is already archived. */
  isTicketSaved: boolean;
  /** Non-null when localStorage could not persist one or more saved tickets. */
  storageWarning?: string | null;
  /**
   * How far the last auto-build got: `exhausted` means every qualified
   * pre-match selection is already on the ticket, `research-exhausted` means
   * even the non-qualified override has nothing left.
   */
  boostState?: 'idle' | 'exhausted' | 'research-exhausted';
  /** Explicit override that admits markets failing the framework gate. */
  onResearchBoost?: () => void;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

const STRATEGIES = TICKET_STRATEGY_OPTIONS;
const TARGET_ODDS_OPTIONS = TICKET_TARGET_ODDS_OPTIONS;

export function AccaTicketSlip({
  legs,
  fixtures,
  minOdds,
  strategy,
  marketTier = null,
  slipName = null,
  displayDate,
  framework,
  stake,
  onChangeStake,
  onChangeStrategy,
  onChangeMinOdds,
  onApplyShape,
  onRemoveLeg,
  onToggleLock,
  onAutoCompleteToTarget,
  onRebuildUnlocked,
  onResetRecommended,
  onClearAll,
  onSaveTicket,
  isTicketSaved,
  storageWarning = null,
  boostState = 'idle',
  onResearchBoost,
}: AccaTicketSlipProps) {
  const [copied, setCopied] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const { openFixture } = useMatchDetail();

  const totalOdds = calculateTotalOdds(legs);
  const isWideMarketSlip =
    marketTier !== null && legs.length > MAX_RECOMMENDED_LEGS;
  const guard = guardTicket(legs, {
    keepAllLegs: true,
    ...(marketTier && !isWideMarketSlip ? { marketTier } : {}),
    ...(isWideMarketSlip ? { wideResearchSlip: true } : {}),
  });
  const potentialReturn = calculatePotentialReturn(stake, totalOdds);
  const netProfit = Math.max(0, Math.round((potentialReturn - stake) * 100) / 100);
  const meetsTarget = legs.length > 0 && totalOdds >= minOdds;
  const fixtureMap = new Map(fixtures.map((f) => [f.id, f]));

  // AI decision support: identify the weakest leg (lowest fair/model probability)
  // so the user can improve ticket quality quickly.
  const weakestLeg = (() => {
    if (legs.length < 2) return null;
    let worst: AccaLeg | null = null;
    let worstScore = Number.POSITIVE_INFINITY;
    for (const leg of legs) {
      const p =
        typeof leg.fairProbability === 'number' && Number.isFinite(leg.fairProbability)
          ? leg.fairProbability
          : (1 / leg.odds) * 100;
      const edge = typeof leg.framework?.ev === 'number' ? leg.framework.ev : p / 100 * leg.odds - 1;
      const score = p + edge * 10; // prefer higher fair chance and positive EV
      if (score < worstScore) {
        worstScore = score;
        worst = leg;
      }
    }
    return worst;
  })();
  const suggestedStakePct = guard.stakePct ?? 0;
  const ticketEvPct = ((guard.ticketEv ?? guard.economics.expectedRoi / 100) * 100);
  const stressEvPct = (() => {
    // Approximate stress EV from leg framework values when available.
    const legsWithStress = legs.filter((l) => typeof l.framework?.evStress === 'number' && typeof l.framework?.pStress === 'number');
    if (legsWithStress.length !== legs.length || legs.length === 0) return null;
    const pStress = legsWithStress.reduce((acc, l) => acc * (l.framework!.pStress as number), 1);
    const odds = legs.reduce((acc, l) => acc * l.odds, 1);
    return (pStress * odds - 1) * 100;
  })();

  /** A ticket leg always opens the loaded slate fixture when one exists. */
  const openLegDetail = (leg: AccaLeg) => {
    const matched = fixtureMap.get(leg.fixtureId);
    if (matched) {
      openFixture?.(matched);
      return;
    }
    openFixture?.({
      id: leg.fixtureId,
      homeTeam: leg.homeTeam,
      awayTeam: leg.awayTeam,
      competition: leg.competition,
      country: '',
      matchDate: leg.matchDate ?? displayDate,
      matchDateIso: '',
      kickoffTime: leg.kickoffTime,
      status: 'Scheduled',
      venue: '',
      formHome: '',
      formAway: '',
      tacticalSummary: '',
      recommendedPickId: '',
      hasLiveOdds: false,
      markets: [],
    });
  };

  const ticketSettlement = evaluateTicketSettlement(legs, fixtures, stake);
  const hasSettledLegs =
    ticketSettlement.winCount +
      ticketSettlement.lostCount +
      ticketSettlement.voidCount +
      ticketSettlement.liveCount >
    0;
  const breakEvenProb = totalOdds > 1 ? 100 / totalOdds : null;
  const activeShape = matchTicketShape(strategy, minOdds, marketTier);
  const boostExhausted = boostState !== 'idle';
  const researchExhausted = boostState === 'research-exhausted';
  // Auto legs that never cleared the framework gate make this a research
  // ticket. Market-tier tickets carry no framework by design and are excluded.
  const unqualifiedAutoLegs = guard.marketPriced
    ? []
    : legs.filter(
        (leg) => !leg.manual && leg.framework?.status !== 'QUALIFIED'
      );
  const noQualifiedCopy = marketTier
    ? null
    : noQualifiedPicksCopy(framework, fixtures);
  const marketEmptyCopy =
    marketTier && legs.length === 0
      ? {
          headline: `No market-priced ${marketTier === 'conservative' ? 'Conservative' : 'Balanced'} ticket today`,
          detail:
            'The tier builder needs three pre-match legs inside its odds band with acceptable bookmaker margin and no correlation conflict. Pick odds manually from the fixture board, or choose another ticket shape.',
        }
      : null;
  const startedLeg =
    legs.find((leg) => {
      const fixture = fixtureMap.get(leg.fixtureId);
      return fixture ? !isPreMatchFixture(fixture) : false;
    }) ?? null;
  const canSave = legs.length > 0 && startedLeg === null;
  /**
   * Save stays truthful after the click: the archive holds this exact ticket,
   * so the confirmation must not time out back into an offering Save button.
   * When local storage is failing, keep the warning visible instead of a green
   * "Saved" confirmation.
   */
  const showSaved = (saveState === 'saved' || isTicketSaved) && !storageWarning;
  const showSavedNotStored =
    (saveState === 'saved' || isTicketSaved) && !!storageWarning;

  const handleCopy = async () => {
    if (legs.length === 0) return;
    const text = formatTicketForCopy(legs, stake, displayDate, fixtures);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard permissions restricted
    }
  };

  // Any change to the ticket invalidates a previous save confirmation.
  useEffect(() => {
    setSaveState('idle');
  }, [legs, stake]);

  useEffect(() => {
    if (saveState !== 'saved' && saveState !== 'failed') return;
    const timer = window.setTimeout(() => setSaveState('idle'), 2500);
    return () => window.clearTimeout(timer);
  }, [saveState]);

  const handleSave = async () => {
    if (!canSave || saveState === 'saving' || isTicketSaved) return;
    setSaveState('saving');
    try {
      const saved = await onSaveTicket(stake);
      setSaveState(saved ? 'saved' : 'failed');
    } catch {
      setSaveState('failed');
    }
  };

  return (
    <aside
      aria-label="Ticket builder"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      {/* Ticket Header */}
      <div className="p-4 sm:p-5 border-b border-slate-200 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Ticket
            </h2>
            {slipName && (
              <p
                title="Name saved with this ticket"
                className="mt-0.5 text-xs font-medium text-slate-500"
              >
                {slipName}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 text-sm">
            <button
              type="button"
              onClick={onResetRecommended}
              className="font-medium text-emerald-700 hover:text-emerald-800 whitespace-nowrap cursor-pointer"
            >
              Reset Pick
            </button>
            {legs.length > 0 && (
              <>
                <span className="text-slate-300" aria-hidden="true">
                  /
                </span>
                <button
                  type="button"
                  onClick={onClearAll}
                  className="font-medium text-slate-500 hover:text-red-600 whitespace-nowrap cursor-pointer"
                >
                  Clear
                </button>
              </>
            )}
          </div>
        </div>

        {/* Ticket shape: picks strategy and target together */}
        <div className="space-y-1">
          <span
            id="ticket-shape-label"
            className="text-sm font-medium text-slate-600"
          >
            Ticket shape
          </span>
          <div
            role="tablist"
            aria-labelledby="ticket-shape-label"
            className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-0.5"
          >
            {TICKET_SHAPES.map((shape) => {
              const active = activeShape?.id === shape.id;
              return (
                <button
                  key={shape.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onApplyShape(shape)}
                  title={shape.description}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {shape.label}
                </button>
              );
            })}
            {!activeShape && (
              <span
                role="tab"
                aria-selected="true"
                tabIndex={-1}
                title="The current strategy and target match no preset"
                className="rounded-md bg-white px-2.5 py-1 text-xs font-medium text-slate-900 shadow-xs"
              >
                Custom
              </span>
            )}
          </div>
          <p className="text-xs leading-snug text-slate-600">
            {activeShape?.description ??
              'Custom shape. The target decides how many legs are needed; the guard still grades the result.'}
          </p>
        </div>

        {/* Strategy & Minimum Odds Threshold */}
        <div className="space-y-2">
          <div className="space-y-1">
            <span className="text-sm font-medium text-slate-600">Strategy</span>
            <div className="flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
              {STRATEGIES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onChangeStrategy(s.id)}
                  className={`px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    strategy === s.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-slate-600">Min Odds</span>
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
              {TARGET_ODDS_OPTIONS.map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => onChangeMinOdds(val)}
                  className={`px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap tabular-nums cursor-pointer ${
                    minOdds === val
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {val.toFixed(2)}+
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Combined Odds & Target Qualification Strip */}
      <div className="px-4 sm:px-5 py-3.5 bg-slate-50 border-b border-slate-200">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-slate-500">Total Acca Odds</p>
            <p className="text-2xl font-bold font-mono text-slate-900 tabular-nums">
              {totalOdds > 0 ? totalOdds.toFixed(2) : '0.00'}
            </p>
          </div>
          <div
            className="text-right"
            title={
              guard.economics.basis === 'fair'
                ? 'Chance every leg lands, with the bookmaker margin removed from each price.'
                : 'Chance every leg lands at the quoted prices (includes bookmaker margin).'
            }
          >
            <p className="text-sm font-medium text-slate-500">
              {guard.economics.basis === 'fair'
                ? 'Win Chance (fair)'
                : 'Implied Hit Prob'}
            </p>
            <p className="text-sm font-semibold font-mono text-slate-700 tabular-nums">
              {guard.economics.fairChance > 0
                ? `${guard.economics.fairChance.toFixed(1)}%`
                : '0.0%'}
            </p>
            {guard.jointProbability !== undefined && legs.length > 0 && (
              <p
                className="text-[11px] font-mono text-slate-500 tabular-nums"
                title="Joint model probability and the fair odds that probability implies."
              >
                Model {guard.jointProbability.toFixed(1)}%
                {guard.fairOdds ? ` · fair odds ${guard.fairOdds.toFixed(2)}` : ''}
              </p>
            )}
          </div>
        </div>

        {legs.length > 0 && breakEvenProb !== null && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-slate-200/80 pt-2 text-xs">
            <span className="text-slate-500">Break-even hit rate</span>
            <span className="flex items-center gap-2 font-mono tabular-nums">
              <span className="font-semibold text-slate-700">
                {breakEvenProb.toFixed(1)}%
              </span>
              <span
                className={`font-semibold ${
                  guard.economics.edgePts >= 0
                    ? 'text-emerald-700'
                    : 'text-red-600'
                }`}
                title="The system's own de-vigged win chance minus the break-even rate"
              >
                {guard.economics.edgePts >= 0 ? '+' : ''}
                {guard.economics.edgePts.toFixed(1)} pp vs fair
              </span>
            </span>
          </div>
        )}

        {legs.length > 0 && (
          <div className="mt-2 space-y-2 border-t border-slate-200/80 pt-2">
            {/* One verdict for the current shape: cap, recommendation and any trim action. */}
            <div
              role="status"
              className={`rounded-lg border px-2.5 py-2 text-xs leading-snug ${
                guard.marketPriced
                  ? 'border-sky-200 bg-sky-50 text-sky-900'
                  : guard.recommended && guard.trimmedCount === 0
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-amber-300 bg-amber-50 text-amber-900'
              }`}
            >
              <p className="font-semibold">
                {guard.trimmedCount > 0
                  ? `${legs.length} legs is past the ${guard.legs.length}-leg structural cap.`
                  : guard.marketPriced
                    ? 'Market-priced likely-winners pick'
                    : guard.recommended
                      ? 'Ticket passes the structural guard.'
                      : guard.lottery
                        ? 'Small lottery ticket — not a recommendation'
                        : 'Not a recommended ticket'}
              </p>
              <p className="mt-0.5">
                {guard.trimmedCount > 0
                  ? 'Every extra leg multiplies the bookmaker margin, so the added price is paid for twice: once in stake, once in lost fair value.'
                  : guard.marketPriced
                    ? `No edge is claimed. Fair chance ${guard.economics.fairChance.toFixed(1)}% vs ${guard.economics.breakEvenChance.toFixed(1)}% break-even (${guard.economics.edgePts >= 0 ? '+' : ''}${guard.economics.edgePts.toFixed(1)} pp), expected return ${guard.economics.expectedRoi.toFixed(1)}%. Average bookmaker margin ${(guard.averageMargin ?? 0).toFixed(1)}% per leg.`
                    : guard.recommended
                      ? `Inside the 2–5 leg policy (6 only at 85%+ average), every leg clears the hard EV gate, and ticket EV is ${((guard.ticketEv ?? 0) * 100).toFixed(1)}%. Quarter-Kelly stake ${((guard.stakePct ?? 0) / 100).toFixed(2)}% of bankroll.`
                      : (
                          <>
                            {guard.economics.basis === 'fair' && (
                              <>Expected return {guard.economics.expectedRoi.toFixed(1)}%. </>
                            )}
                            {guard.reason}
                          </>
                        )}
              </p>
            </div>

            {legs.length > 0 && (
              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs leading-snug text-slate-700">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-slate-900">AI decision check</p>
                  {weakestLeg && (
                    <button
                      type="button"
                      onClick={() => onRemoveLeg(weakestLeg.fixtureId)}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                      title={`Remove weakest leg: ${weakestLeg.homeTeam} vs ${weakestLeg.awayTeam}`}
                    >
                      Drop weakest leg
                    </button>
                  )}
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono tabular-nums">
                  <div className="flex items-center justify-between gap-2"><span className="font-sans text-slate-500">Ticket EV</span><span className={ticketEvPct >= 0 ? 'font-semibold text-emerald-700' : 'font-semibold text-red-600'}>{ticketEvPct >= 0 ? '+' : ''}{ticketEvPct.toFixed(1)}%</span></div>
                  <div className="flex items-center justify-between gap-2"><span className="font-sans text-slate-500">Stress EV</span><span className={stressEvPct === null ? 'text-slate-500' : stressEvPct >= 0 ? 'font-semibold text-emerald-700' : 'font-semibold text-red-600'}>{stressEvPct === null ? 'n/a' : `${stressEvPct >= 0 ? '+' : ''}${stressEvPct.toFixed(1)}%`}</span></div>
                  <div className="flex items-center justify-between gap-2"><span className="font-sans text-slate-500">Win chance</span><span className="text-slate-800">{(guard.jointProbability ?? guard.economics.fairChance).toFixed(1)}%</span></div>
                  <div className="flex items-center justify-between gap-2"><span className="font-sans text-slate-500">Suggested stake</span><span className="text-slate-800">{suggestedStakePct > 0 ? `${(suggestedStakePct / 100).toFixed(2)}% bankroll` : '0% (no edge)'}</span></div>
                </div>
                <p className="mt-2 font-sans text-[11px] leading-relaxed text-slate-500">
                  {guard.recommended
                    ? 'Positive edge and risk gates pass. Use fractional staking; no pick is guaranteed.'
                    : `Not a recommended bet: ${guard.reason}`}
                </p>
                {guard.exposureViolations && guard.exposureViolations.length > 0 && (
                  <p className="mt-1 font-sans text-[11px] text-amber-700">
                    Exposure: {guard.exposureViolations.join(' ')}
                  </p>
                )}
              </div>
            )}

            {unqualifiedAutoLegs.length > 0 && (
              <div
                role="status"
                className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs leading-snug text-amber-900"
              >
                <p className="font-semibold">Research ticket</p>
                <p className="mt-0.5">
                  {unqualifiedAutoLegs.length} auto{' '}
                  {unqualifiedAutoLegs.length === 1 ? 'selection' : 'selections'}{' '}
                  did not clear the framework gate. Treat this ticket as research,
                  not a recommended bet.
                </p>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              {meetsTarget ? (
                <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700">
                  <Target className="w-4 h-4 shrink-0 text-slate-500" aria-hidden="true" />
                  <span>Odds target met ({minOdds.toFixed(2)}+)</span>
                </div>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-amber-700">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Below {minOdds.toFixed(2)} target</span>
                  </span>
                  <div className="flex items-center gap-2">
                    {onResearchBoost && (
                      <button
                        type="button"
                        onClick={onResearchBoost}
                        disabled={researchExhausted}
                        title={
                          researchExhausted
                            ? 'No further markets can be added, even with research selections'
                            : `Admit assessed markets that failed the framework gate to try to reach ${minOdds.toFixed(2)}+. Research only; the default Boost stays strict.`
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-sm font-semibold text-amber-800 transition-colors hover:bg-amber-100 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <FlaskConical className="w-3 h-3" aria-hidden="true" />
                        <span>Research boost</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onAutoCompleteToTarget}
                      disabled={boostExhausted}
                      title={
                        boostExhausted
                          ? 'Every qualified pre-match selection is already on this ticket'
                          : `Add selections until the ${minOdds.toFixed(2)}+ target is met`
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-sm font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                    >
                      <Wand2 className="w-3 h-3" aria-hidden="true" />
                      <span>Boost to {minOdds.toFixed(2)}+</span>
                    </button>
                  </div>
                </>
              )}
            </div>

            {!meetsTarget && boostExhausted && (
              <p className="text-xs leading-snug text-amber-800">
                {researchExhausted ? (
                  <>
                    No further markets can be added automatically, even with
                    research selections. Pick markets manually from the fixture
                    board.
                  </>
                ) : (
                  <>
                    The qualified pool is exhausted at {legs.length}{' '}
                    {legs.length === 1 ? 'selection' : 'selections'}: no more
                    pre-match picks can be added automatically. Try a Research
                    boost to admit markets that failed the framework gate, or
                    pick manually from the fixture board.
                  </>
                )}
              </p>
            )}

            {hasSettledLegs && (
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/80 text-sm">
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Ticket Status:</span>
                  <SettlementLabel status={ticketSettlement.status} />
                </div>
                <span className="font-mono text-xs text-slate-600 tabular-nums">
                  {ticketSettlement.winCount}W · {ticketSettlement.lostCount}L ·{' '}
                  {ticketSettlement.voidCount}V
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Selections List */}
      {legs.length === 0 ? (
        <div className="p-8 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-900">
            {marketEmptyCopy?.headline ??
              noQualifiedCopy?.headline ??
              'Your ticket is empty'}
          </p>
          <p className="text-sm text-slate-500 leading-relaxed">
            {marketEmptyCopy?.detail ??
              noQualifiedCopy?.detail ??
              `No value today: no auto leg cleared the hard EV, joint-probability and exposure gates. Click a pre-match market manually to research a ticket, or try a ${minOdds.toFixed(2)}+ ticket.`}
          </p>
          {marketTier ? null : noQualifiedCopy ? (
            <p
              role="status"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
            >
              Auto-build stays off until a market qualifies. Manual picks are
              unaffected.
            </p>
          ) : (
            <button
              type="button"
              onClick={onAutoCompleteToTarget}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors cursor-pointer"
            >
              <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Build {minOdds.toFixed(2)}+ Acca</span>
            </button>
          )}
        </div>
      ) : (
        <div className="divide-y divide-slate-200 max-h-[380px] overflow-y-auto">
          {legs.map((leg, index) => {
            const matchedFixture = fixtureMap.get(leg.fixtureId);
            const leaguePosition = matchedFixture
              ? formatLeaguePosition(matchedFixture, matchedFixture)
              : null;
            const legStatus = matchedFixture
              ? evaluateMarketSettlement(matchedFixture, {
                  id: leg.marketId,
                  label: leg.marketLabel,
                  marketType: leg.marketType,
                })
              : 'Pending';
            const dateDisplay = leg.matchDate || matchedFixture?.matchDate;
            const resultText =
              matchedFixture &&
              (matchedFixture.status !== 'Scheduled' ||
                matchedFixture.awaitingResult)
                ? getFixtureMatchResultSummary(matchedFixture)
                : null;

            return (
              <div key={leg.fixtureId} className="p-4 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-mono text-slate-600 tabular-nums">
                      {String(index + 1).padStart(2, '0')} ·{' '}
                      {dateDisplay ? `${dateDisplay} · ` : ''}
                      {leg.kickoffTime} · {leg.competition}
                      {leg.bookmaker ? ` · ${leg.bookmaker}` : ''}
                    </p>
                    {openFixture ? (
                      <button
                        type="button"
                        onClick={() => openLegDetail(leg)}
                        title="Open match detail"
                        aria-label={`Open match detail for ${leg.homeTeam} vs ${leg.awayTeam}`}
                        className="group flex max-w-full items-center gap-1 text-left text-sm font-semibold text-slate-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                      >
                        <span className="truncate underline decoration-slate-300 decoration-1 underline-offset-2 group-hover:text-emerald-800 group-hover:decoration-emerald-700">
                          {leg.homeTeam} vs {leg.awayTeam}
                        </span>
                        <ChevronRight
                          className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-emerald-700"
                          aria-hidden="true"
                        />
                      </button>
                    ) : (
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {leg.homeTeam} vs {leg.awayTeam}
                      </p>
                    )}
                    {leaguePosition && (
                      <p
                        className={`mt-0.5 font-mono text-xs ${MATCH_METRIC_TONE.position}`}
                        title={LEAGUE_POSITION_TITLE}
                      >
                        {leaguePosition}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleLock(leg.fixtureId)}
                      title={leg.locked ? 'Unlock selection' : 'Lock selection'}
                      aria-label={
                        leg.locked ? 'Unlock selection' : 'Lock selection'
                      }
                      className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                        leg.locked
                          ? 'text-emerald-700 bg-emerald-50'
                          : 'text-slate-600 hover:text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {leg.locked ? (
                        <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveLeg(leg.fixtureId)}
                      title="Remove from ticket"
                      aria-label={`Remove ${leg.homeTeam} vs ${leg.awayTeam}`}
                      className="p-1.5 text-slate-600 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="line-clamp-2 text-sm leading-snug">
                      <MarketLabelText
                        label={leg.marketLabel}
                        marketType={leg.marketType}
                      />
                    </span>
                    {matchedFixture && (
                      <SettlementLabel status={legStatus} />
                    )}
                  </div>
                  <span className="text-sm font-mono font-bold text-slate-900 tabular-nums shrink-0 text-right">
                    {leg.odds.toFixed(2)}
                    <span className="block text-xs font-medium text-slate-600">
                      {leg.fairProbability
                        ? `${leg.fairProbability.toFixed(1)}%`
                        : '—'}
                    </span>
                  </span>
                </div>
                {resultText && (
                  <p className="text-xs font-mono text-slate-600 tabular-nums">
                    Result: {resultText}
                  </p>
                )}
                <p className="text-sm text-slate-500 leading-snug">
                  {leg.rationale}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {/* Stake, Return & Ticket Actions */}
      <div className="p-4 sm:p-5 border-t border-slate-200 bg-slate-50/70 space-y-4">
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <label
              htmlFor="acca-stake-input"
              className="text-sm font-semibold text-slate-700 whitespace-nowrap"
            >
              Stake (MWK)
            </label>
            <span className="text-xs text-slate-600">
              Any amount · defaults to 1
            </span>
          </div>

          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-mono font-semibold text-slate-500">
              MK
            </span>
            <input
              id="acca-stake-input"
              type="number"
              inputMode="decimal"
              min={1}
              step={1}
              value={stake || ''}
              placeholder="Enter your stake"
              onChange={(e) => {
                const v = e.target.value === '' ? 0 : Number(e.target.value);
                onChangeStake(Number.isFinite(v) && v >= 0 ? v : 0);
              }}
              className="w-full h-10 pl-10 pr-3 text-sm font-mono font-semibold text-slate-900 bg-white border border-slate-200 rounded-lg tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-1 border-t border-slate-200">
          <div>
            <p className="text-sm text-slate-500">Potential Return</p>
            <p className="text-base sm:text-lg font-bold font-mono text-emerald-700 tabular-nums">
              {fmtMwk(potentialReturn)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-sm text-slate-500">Net Profit</p>
            <p className="text-base sm:text-lg font-bold font-mono text-slate-900 tabular-nums">
              +{fmtMwk(netProfit)}
            </p>
          </div>
        </div>

        {startedLeg && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs leading-snug text-amber-800">
            Save disabled — {startedLeg.homeTeam} vs {startedLeg.awayTeam} has
            already kicked off. Remove the started selection to save a
            pre-match ticket.
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            onClick={handleCopy}
            disabled={legs.length === 0}
            className="inline-flex min-w-0 flex-1 basis-0 items-center justify-center gap-1.5 px-3 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copied Ticket</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy Ticket</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={
              !canSave || saveState === 'saving' || isTicketSaved
            }
            title={
              startedLeg
                ? 'This ticket contains a match that has already started.'
                : isTicketSaved && storageWarning
                  ? 'This ticket is in this session, but browser storage could not persist it.'
                  : isTicketSaved
                    ? 'This exact ticket is already in Saved Tickets.'
                    : 'Save this ticket to your archive'
            }
            aria-live="polite"
            className="inline-flex min-w-0 flex-1 basis-0 items-center justify-center gap-1.5 px-3 py-2.5 text-sm font-semibold text-slate-800 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {saveState === 'saving' ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>Saving...</span>
              </>
            ) : showSavedNotStored ? (
              <>
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                <span>Saved in app ? storage full</span>
              </>
            ) : showSaved ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                <span>Saved</span>
              </>
            ) : saveState === 'failed' ? (
              <>
                <AlertTriangle className="w-3.5 h-3.5 text-red-600" aria-hidden="true" />
                <span>Save failed - retry</span>
              </>
            ) : (
              <>
                <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Save Ticket</span>
              </>
            )}
          </button>

          {legs.length > 0 && (
            <button
              type="button"
              onClick={onRebuildUnlocked}
              className="inline-flex min-w-0 flex-1 basis-0 items-center justify-center gap-1.5 px-3 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Shuffle className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Rebuild Unlocked Legs ({minOdds.toFixed(2)}+)</span>
            </button>
          )}
        </div>

        {storageWarning ? (
          <p
            role="alert"
            className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
          >
            <span className="font-semibold">Not stored on this device.</span>{' '}
            {storageWarning}
          </p>
        ) : null}
      </div>
    </aside>
  );
}
