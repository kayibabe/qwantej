import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Clipboard,
  Filter,
  Info,
  Layers3,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Ticket,
} from 'lucide-react';
import type { AccaStrategy, AiDeskTicketFilters } from '../types/fixtures.ts';
import { AI_MAX_ACCUMULATOR_LEGS } from '../types/ai.ts';
import type {
  AiAccumulatorResponse,
  AiBriefingResponse,
  AiPerformanceResponse,
  AiPerformanceRow,
  AiPick,
  AiRiskMode,
  AiTicketLeg,
} from '../types/ai.ts';
import { apiFetch } from '../utils/api.ts';
import { fmtClockTime, fmtSignedPercent, fmtUnits } from '../utils/format.ts';
import {
  makeSortHandler,
  sortRows,
  type SortState,
} from '../utils/tableSort.ts';
import { DataCard, InfoHint, MetricCard, MetricGrid } from './ui/DataCard.tsx';
import { MarketLabelText } from './ui/MarketLabel.tsx';
import { PageHeader } from './ui/PageHeader.tsx';
import { EmptyState, ErrorState, InlineLoading, LoadingState } from './ui/States.tsx';
import { SortableTh } from './SortableTh.tsx';
import { useMatchDetail } from './fixtures/MatchDetailProvider.tsx';
import { AiAgentPanel } from './ai/AiAgentPanel.tsx';
import { frameworkTone, pnlTone } from '../utils/uiTone.ts';
import { aiPicksSummary } from '../utils/aiPicksSummary.ts';
import { researchCopy } from '../utils/researchCopy.ts';

interface AiViewProps {
  selectedDate: string;
  displayDate: string;
  strategy: AccaStrategy;
  minOdds: number;
  maxLegs: number;
  canApplyTicket: boolean;
  onGoToSlate: () => void;
  onGoToSaved?: () => void;
  onApplyTicket: (legs: AiTicketLeg[], filters?: AiDeskTicketFilters) => void;
}

const MARKET_OPTIONS = [
  { value: 'all', label: 'All markets' },
  { value: '1X2', label: '1X2 · Match result' },
  { value: 'Goals', label: 'Goals · Over / Under' },
  { value: 'BTTS', label: 'Both teams to score' },
  { value: 'Double Chance', label: 'Double chance' },
  { value: 'Draw No Bet', label: 'Draw no bet' },
];

const RISK_OPTIONS: Array<{ value: AiRiskMode; label: string }> = [
  { value: 'conservative', label: 'Conservative · High/Solid only · 1 per league' },
  { value: 'balanced', label: 'Balanced · Moderate allowed · 2–5 legs' },
  { value: 'aggressive', label: 'Wide · Speculative allowed · hard EV gate still applies' },
];

const pct = (value: number, digits = 1): string => `${(value * 100).toFixed(digits)}%`;

/** Actual contributing signals, not a fixed count: the book is not a model. */
function signalCount(pick: AiPick): number {
  const models = [
    pick.signals.framework,
    pick.signals.poisson,
    pick.signals.provider,
    pick.signals.bookFair,
  ].filter((signal) => signal !== null).length;
  return models + (pick.signals.historySample > 0 ? 1 : 0);
}

function toLeg(pick: AiPick): AiTicketLeg {
  return {
    fixtureId: pick.fixtureId,
    marketId: pick.marketId,
    homeTeam: pick.homeTeam,
    awayTeam: pick.awayTeam,
    competition: pick.competition,
    country: pick.country,
    kickoffTime: pick.kickoffTime,
    kickoffTimestamp: pick.kickoffTimestamp,
    label: pick.label,
    marketType: pick.marketType,
    odds: pick.odds,
    pModel: pick.pModel,
    pStress: pick.pStress,
    aiScore: pick.aiScore,
    band: pick.band,
  };
}

/** The six numbers behind one estimate, kept together instead of scattered. */
function DecisionChain({ pick }: { pick: AiPick | null }) {
  const calibration = pick?.calibration ?? null;
  const calibrationStatus = !calibration
    ? 'Unavailable'
    : calibration.status === 'verified'
      ? 'Verified'
      : calibration.status === 'thin'
        ? 'Thin'
        : 'Weak';
  const cells = [
    {
      key: 'price',
      label: 'Price',
      value: pick ? pick.odds.toFixed(2) : '—',
      detail: pick ? `${pick.label} @ ${pick.bookmaker ?? 'book'}` : undefined,
      tone: 'text-slate-900',
    },
    {
      key: 'market',
      label: 'Market chance',
      value: pick ? pct(pick.pFair) : '—',
      detail: 'de-vigged book baseline',
      tone: 'text-slate-900',
      infoKey: 'fairProbability',
    },
    {
      key: 'model',
      label: 'Model view',
      value: pick ? pct(pick.pModel) : '—',
      detail: pick ? `${pct(pick.pStress)} stressed` : undefined,
      tone: 'text-slate-900',
    },
    {
      key: 'edge',
      label: 'Model − market',
      value: pick
        ? `${pick.edge >= 0 ? '+' : ''}${(pick.edge * 100).toFixed(1)} pp`
        : '—',
      detail: 'model view vs de-vigged book',
      tone: 'text-slate-900',
      infoKey: 'modelEdge',
    },
    {
      key: 'calibration',
      label: 'Calibration',
      value: calibrationStatus,
      detail: calibration
        ? `${calibration.settled} settled · Brier ${calibration.brier.toFixed(2)}`
        : 'no settled history yet',
      tone: calibration?.status === 'poor' ? 'text-amber-700' : 'text-slate-900',
      infoKey: 'calibration',
    },
    {
      key: 'stake',
      label: 'Stake',
      value: pick ? pct(pick.stakePct, 2) : '—',
      detail: 'quarter-Kelly · capped 1%',
      tone: 'text-slate-900',
      infoKey: 'stake',
    },
  ];

  return (
    <DataCard
      title="Decision chain"
      subtitle="Price → market chance → model view → edge → calibration → stake, for the top-ranked pick"
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {cells.map((cell) => (
          <div
            key={cell.key}
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
          >
            <p className="flex items-center text-xs font-semibold uppercase tracking-wide text-slate-500">
              {cell.label}
              {cell.infoKey && <InfoHint infoKey={cell.infoKey} />}
            </p>
            <p className={`mt-1 font-mono text-sm font-bold tabular-nums ${cell.tone}`}>
              {cell.value}
            </p>
            {cell.detail && (
              <p className="mt-0.5 truncate text-xs text-slate-500" title={cell.detail}>
                {cell.detail}
              </p>
            )}
          </div>
        ))}
      </div>
      {!pick ? (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm leading-relaxed text-slate-700">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
          <span>
            <strong>No bet.</strong> No priced selection cleared the score bar; an empty shortlist is a valid result.
          </span>
        </div>
      ) : (
        <p className="mt-3 text-xs leading-relaxed text-slate-500">
          Market chance is the baseline; model view is an adjustment. Calibration needs
          settled legs — unavailable is not a pass.
        </p>
      )}
    </DataCard>
  );
}

/**
 * Settled AI Desk record by model-score band. Every column sorts, including
 * the overall row, which stays first until the user asks for another order.
 */
function AiPerformanceTable({ rows }: { rows: AiPerformanceRow[] }) {
  const [sort, setSort] = useState<SortState>({ key: null, direction: 'asc' });
  const onSort = makeSortHandler(setSort);
  const sortedRows = useMemo(
    () =>
      sortRows([...rows], sort, {
        label: (row) => row.label,
        settled: (row) => row.settled,
        hitRate: (row) => row.hitRate,
        roi: (row) => row.roiPct,
        profit: (row) => row.profitUnits,
        avgScore: (row) => row.avgAiScore,
        brier: (row) => row.brierModel,
      }),
    [rows, sort]
  );

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[620px] text-left text-sm">
        <caption className="sr-only">
          Archived AI Desk performance by model-score band
        </caption>
        <thead>
          <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            <SortableTh
              label="Model score"
              columnKey="label"
              sort={sort}
              onSort={onSort}
              className="py-2 pr-3 font-semibold"
            />
            <SortableTh
              label="Settled"
              columnKey="settled"
              sort={sort}
              onSort={onSort}
              defaultDirection="desc"
              align="right"
              className="py-2 pr-3 font-semibold"
            />
            <SortableTh
              label="Hit rate"
              columnKey="hitRate"
              sort={sort}
              onSort={onSort}
              defaultDirection="desc"
              align="right"
              className="py-2 pr-3 font-semibold"
            />
            <SortableTh
              label="ROI"
              columnKey="roi"
              sort={sort}
              onSort={onSort}
              defaultDirection="desc"
              align="right"
              className="py-2 pr-3 font-semibold"
            />
            <SortableTh
              label="Profit"
              columnKey="profit"
              sort={sort}
              onSort={onSort}
              defaultDirection="desc"
              align="right"
              className="py-2 pr-3 font-semibold"
            />
            <SortableTh
              label="Avg score"
              columnKey="avgScore"
              sort={sort}
              onSort={onSort}
              defaultDirection="desc"
              align="right"
              className="py-2 pr-3 font-semibold"
            />
            <SortableTh
              label="Brier model / market"
              columnKey="brier"
              sort={sort}
              onSort={onSort}
              defaultDirection="asc"
              align="right"
              className="py-2 font-semibold"
            />
          </tr>
        </thead>
        <tbody>
          {sortedRows.map((row) => (
            <tr key={row.key} className="border-b border-slate-100 last:border-0">
              <td
                className={`py-2 pr-3 ${
                  row.key === 'overall'
                    ? 'font-semibold text-slate-800'
                    : 'text-slate-600'
                }`}
              >
                {row.label}
              </td>
              <td className="py-2 pr-3 text-right font-mono text-slate-700">
                {row.settled}
              </td>
              <td className="py-2 pr-3 text-right font-mono text-slate-700">
                {row.hitRate === null ? '—' : `${row.hitRate.toFixed(1)}%`}
              </td>
              <td
                className={`py-2 pr-3 text-right font-mono ${pnlTone(
                  row.roiPct ?? 0
                )}`}
              >
                {fmtSignedPercent(row.roiPct)}
              </td>
              <td
                className={`py-2 pr-3 text-right font-mono ${pnlTone(
                  row.profitUnits
                )}`}
              >
                {fmtUnits(row.profitUnits)}
              </td>
              <td className="py-2 pr-3 text-right font-mono text-slate-700">
                {row.avgAiScore === null ? '—' : row.avgAiScore.toFixed(1)}
              </td>
              <td className="py-2 text-right font-mono text-slate-700">
                {row.brierModel === null || row.brierFair === null
                  ? '—'
                  : `${row.brierModel.toFixed(3)} / ${row.brierFair.toFixed(3)}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Free AI football desk. All numbers come from the server's local ensemble;
 * an optional free-tier language model only adds short explanations.
 */
export function AiView({
  selectedDate,
  displayDate,
  strategy,
  minOdds,
  maxLegs,
  canApplyTicket,
  onGoToSlate,
  onGoToSaved,
  onApplyTicket,
}: AiViewProps) {
  const [marketFilter, setMarketFilter] = useState('all');
  const [competitionFilter, setCompetitionFilter] = useState('all');
  const [riskMode, setRiskMode] = useState<AiRiskMode>('balanced');
  const [minScore, setMinScore] = useState(60);
  const [minEvPct, setMinEvPct] = useState(0);
  const [briefing, setBriefing] = useState<AiBriefingResponse | null>(null);
  const [ticket, setTicket] = useState<AiAccumulatorResponse | null>(null);
  const [ticketScore, setTicketScore] = useState<number | null>(null);
  const [ticketRisk, setTicketRisk] = useState<AiRiskMode | null>(null);
  const [performance, setPerformance] = useState<AiPerformanceResponse | null>(null);
  const [performanceLoading, setPerformanceLoading] = useState(false);
  const [performanceError, setPerformanceError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [building, setBuilding] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<{
    scope: 'load' | 'generate';
    message: string;
  } | null>(null);
  const { openFixture } = useMatchDetail();

  /**
   * The AI rows carry only a pick summary. Build the thin fixture shell and
   * let the archived matchday package supply identity and prices.
   */
  const openFixtureSummary = (summary: {
    fixtureId: string;
    homeTeam: string;
    awayTeam: string;
    competition: string;
    kickoffTime: string;
    country?: string;
    kickoffTimestamp?: number | null;
  }) => {
    openFixture?.({
      id: summary.fixtureId,
      homeTeam: summary.homeTeam,
      awayTeam: summary.awayTeam,
      competition: summary.competition,
      country: summary.country ?? '',
      matchDate: displayDate,
      matchDateIso: selectedDate,
      kickoffTime: summary.kickoffTime,
      kickoffTimestamp: summary.kickoffTimestamp ?? undefined,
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

  // Rapid date/strategy/filter changes can leave older requests in flight.
  const loadRequestRef = useRef(0);
  const generateRequestRef = useRef(0);
  /** Config key of the last automatic build, so a failure cannot retry forever. */
  const autoAttemptRef = useRef<string | null>(null);
  useEffect(
    () => () => {
      loadRequestRef.current += 1;
      generateRequestRef.current += 1;
    },
    []
  );

  // Risk mode only shapes the ticket, so it stays out of the briefing key:
  // changing it must not refetch the analysis or discard the ranked list.
  const briefingPayload = useMemo(
    () => ({
      dateIso: selectedDate,
      strategy,
      marketFilter,
      competitionFilter,
    }),
    [selectedDate, strategy, marketFilter, competitionFilter]
  );

  const load = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    // A ticket built from an older briefing is no longer valid.
    generateRequestRef.current += 1;
    autoAttemptRef.current = null;
    setBuilding(false);
    setLoading(true);
    setError(null);
    setTicket(null);
    setTicketScore(null);
    setTicketRisk(null);
    try {
      const result = await apiFetch<AiBriefingResponse>('/api/ai/briefing', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(briefingPayload),
      });
      if (requestId !== loadRequestRef.current) return;
      setBriefing(result);
    } catch (err) {
      if (requestId !== loadRequestRef.current) return;
      setError({
        scope: 'load',
        message: err instanceof Error ? err.message : 'Could not build the AI briefing.',
      });
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false);
    }
  }, [briefingPayload]);

  useEffect(() => {
    void load();
  }, [load]);

  const generate = useCallback(async () => {
    const bar = minScore;
    const mode = riskMode;
    const requestId = ++generateRequestRef.current;
    setBuilding(true);
    setError(null);
    try {
      const built = await apiFetch<AiAccumulatorResponse>('/api/ai/accumulator', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...briefingPayload,
          riskMode: mode,
          minScore: bar,
          targetOdds: minOdds,
          // The ticket control can hold a saved shape wider than the AI ceiling.
          maxLegs: Math.min(maxLegs, AI_MAX_ACCUMULATOR_LEGS),
        }),
      });
      if (requestId !== generateRequestRef.current) return;
      setTicketScore(bar);
      setTicketRisk(mode);
      setTicket(built);
    } catch (err) {
      if (requestId !== generateRequestRef.current) return;
      setError({
        scope: 'generate',
        message: err instanceof Error ? err.message : 'Could not build the research ticket.',
      });
    } finally {
      if (requestId === generateRequestRef.current) setBuilding(false);
    }
  }, [briefingPayload, riskMode, minScore, minOdds, maxLegs]);

  const loadPerformance = useCallback(async () => {
    setPerformanceLoading(true);
    setPerformanceError(null);
    try {
      setPerformance(await apiFetch<AiPerformanceResponse>('/api/ai/performance'));
    } catch (err) {
      setPerformanceError(
        err instanceof Error ? err.message : 'Could not load AI Desk history.'
      );
    } finally {
      setPerformanceLoading(false);
    }
  }, []);

  // The settled record is the page's own grade, so it loads with the page.
  useEffect(() => {
    void loadPerformance();
  }, [loadPerformance]);

  const competitions = useMemo(() => {
    const names = new Set((briefing?.picks ?? []).map((pick) => pick.competition));
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [briefing]);

  const picks = useMemo(
    () =>
      (briefing?.picks ?? []).filter(
        (pick) => pick.aiScore >= minScore && pick.ev * 100 >= minEvPct
      ),
    [briefing, minScore, minEvPct]
  );

  // A ticket built under a previous score bar or risk mode is stale, even if
  // it arrived after the control moved, so it stays hidden until regenerated.
  const visibleTicket =
    ticket !== null && ticketScore === minScore && ticketRisk === riskMode
      ? ticket
      : null;

  const currentAiFilters = (): AiDeskTicketFilters => ({
    market: marketFilter,
    competition: competitionFilter,
    riskMode,
    minScore,
  });

  // The desk builds its own ticket once per loaded briefing: the buttons are the
  // retry, not the only path. Control changes do not auto-rebuild, so dragging
  // the score bar cannot fire a request (and an archive write) per step.
  useEffect(() => {
    if (!briefing || loading || building || picks.length === 0 || visibleTicket) return;
    if (autoAttemptRef.current !== null) return;
    autoAttemptRef.current = 'attempted';
    void generate();
  }, [briefing, loading, building, picks.length, visibleTicket, generate]);

  const metrics = useMemo(() => {
    if (picks.length === 0) return { marketChance: 0, avgEdge: 0, strong: 0 };
    return {
      marketChance:
        picks.reduce((sum, pick) => sum + pick.pFair, 0) / picks.length,
      avgEdge:
        picks.reduce((sum, pick) => sum + pick.edge, 0) / picks.length,
      strong: picks.filter((pick) => pick.band === 'High' || pick.band === 'Solid').length,
    };
  }, [picks]);

  const picksSummary = useMemo(
    () => aiPicksSummary(picks, displayDate, minScore),
    [picks, displayDate, minScore]
  );

  const copyTicket = async () => {
    if (!visibleTicket) return;
    const lines = [
      `QwantEj AI DESK · ${displayDate}`,
      `${visibleTicket.legs.length} legs · ${visibleTicket.totalOdds.toFixed(2)} odds · ` +
        `${pct(visibleTicket.hitProbability)} stressed hit chance`,
      ...visibleTicket.legs.map(
        (leg, index) =>
          `${index + 1}. ${leg.homeTeam} v ${leg.awayTeam} — ${leg.label} @ ${leg.odds.toFixed(2)}`
      ),
      `${researchCopy.notRecommendation} ${researchCopy.verifyPrices}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section aria-label="AI football analytics" className="space-y-6">
      <PageHeader
        eyebrow="Free local models"
        title="AI Desk"
        scope="research"
        description="Local models rank today's priced selections by stressed win probability. An optional free language model adds notes only; the desk is research, not a recommendation."
        meta={<span className="font-mono">{displayDate} · {strategy}</span>}
        actions={
          <>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh analysis
            </button>
            <button
              type="button"
              onClick={onGoToSlate}
              className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer"
            >
              Back to Today&apos;s Slate
            </button>
          </>
        }
      />

      <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900">
        <ShieldAlert className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
        <p>
          <strong>Estimates, not certainty.</strong> Ticket hit chances assume independent
          outcomes and run optimistic; the archive has not shown this ensemble beating the
          market. {researchCopy.wideSlip}
        </p>
      </div>

      <AiAgentPanel dateIso={selectedDate} legs={ticket?.legs ?? []} />

      <DataCard
        title="Pick filters"
        subtitle="Filter the ranked shortlist (does not change the ticket risk mode)"
        actions={
          loading ? <InlineLoading label="Recomputing…" /> : null
        }
        bodyClassName="px-4 py-3"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Market
            </span>
            <select
              value={marketFilter}
              onChange={(event) => setMarketFilter(event.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800"
            >
              {MARKET_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Competition
            </span>
            <select
              value={competitionFilter}
              onChange={(event) => setCompetitionFilter(event.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800"
            >
              <option value="all">All competitions</option>
              {competitions.map((competition) => (
                <option key={competition} value={competition}>{competition}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Min model score · {minScore}
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={minScore}
              onChange={(event) => setMinScore(Number(event.target.value))}
              className="w-full accent-emerald-700"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Min stressed EV · {minEvPct.toFixed(1)}%
            </span>
            <input
              type="range"
              min={-10}
              max={20}
              step={0.5}
              value={minEvPct}
              onChange={(event) => setMinEvPct(Number(event.target.value))}
              className="w-full accent-emerald-700"
            />
          </label>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Next step: review the ranked picks, then use the gated research ticket on the right (2-5 legs, policy-checked).
        </p>
      </DataCard>

      {error && (
        <ErrorState
          title={
            error.scope === 'generate'
              ? 'Research ticket could not be built'
              : 'AI briefing could not be loaded'
          }
          description={error.message}
          onRetry={() => void (error.scope === 'generate' ? generate() : load())}
          retryLabel={error.scope === 'generate' ? 'Retry building ticket' : 'Retry analysis'}
        />
      )}

      {loading && !briefing && error?.scope !== 'load' ? (
        <LoadingState label="Scoring today's priced markets…" count={5} />
      ) : briefing ? (
        <>
          <MetricGrid>
            <MetricCard label="Picks above bar" value={String(picks.length)} detail={`of ${briefing.picks.length} eligible`} />
            <MetricCard
              label="Avg market chance"
              value={pct(metrics.marketChance)}
              detail="mean de-vigged fair %"
              infoKey="fairProbability"
            />
            <MetricCard
              label="Avg model − market"
              value={`${metrics.avgEdge >= 0 ? '+' : ''}${(metrics.avgEdge * 100).toFixed(1)} pp`}
              detail="mean edge on above-bar picks"
              infoKey="modelEdge"
            />
            <MetricCard label="Quality bands" value={String(metrics.strong)} detail="high / solid" />
          </MetricGrid>

          <DecisionChain pick={picks[0] ?? null} />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
            <div className="lg:col-span-7 min-w-0 space-y-3">
              <DataCard
                title={`Ranked picks · ${marketFilter === 'all' ? 'all markets' : marketFilter}`}
                subtitle={picksSummary}
                actions={
                  picks.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const eligible = picks.filter((p) => (p.calibration?.status ?? 'unavailable') !== 'poor');
                          const blocked = picks.length - eligible.length;
                          const legs = eligible.slice(0, AI_MAX_ACCUMULATOR_LEGS).map(toLeg);
                          if (legs.length === 0) {
                            window.alert('All visible picks are blocked because calibration is poor.');
                            return;
                          }
                          if (blocked > 0) {
                            const ok = window.confirm(
                              `Add ${legs.length} pick(s) to a research ticket.\n\n${blocked} poor-calibration pick(s) were excluded (hard-blocked). Thin/unavailable picks are allowed but shown as unverified.`
                            );
                            if (!ok) return;
                          }
                          onApplyTicket(legs, currentAiFilters());
                        }}
                        disabled={!canApplyTicket}
                        title={
                          canApplyTicket
                            ? `Add the top ${Math.min(picks.length, AI_MAX_ACCUMULATOR_LEGS)} visible picks (poor calibration excluded, unverified warned).`
                            : 'Load the matchday slate first'
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        {picks.length > AI_MAX_ACCUMULATOR_LEGS ? `Add top ${AI_MAX_ACCUMULATOR_LEGS} to ticket` : 'Add all visible to ticket'}
                      </button>
                      {picks.length > AI_MAX_ACCUMULATOR_LEGS && (
                        <button
                          type="button"
                          onClick={() => {
                            const ok = window.confirm(
                              `Add all ${picks.length} visible picks to one wide research ticket?\n\nThis bypasses the ${AI_MAX_ACCUMULATOR_LEGS}-leg default cap and the 2-5 leg policy gate. It can create a noisy, low-coherence slip.`
                            );
                            if (!ok) return;
                            onApplyTicket(picks.map(toLeg), currentAiFilters());
                          }}
                          disabled={!canApplyTicket}
                          className="text-xs font-medium text-slate-500 underline-offset-2 hover:text-slate-700 hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          Add all {picks.length} (wide)
                        </button>
                      )}
                    </div>
                  ) : null
                }
              >
                {picks.length === 0 ? (
                  <EmptyState
                    title="No picks clear this bar"
                    description="Lower the score bar or widen the market filter; an empty shortlist is a valid no-bet result."
                    action={
                      <button
                        type="button"
                        onClick={() => setMinScore(40)}
                        className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Lower threshold to 40
                      </button>
                    }
                  />
                ) : (
                  <ol className="space-y-3">
                    {picks.map((pick, index) => (
                      <li
                        key={`${pick.fixtureId}:${pick.marketId}`}
                        className="rounded-xl border border-slate-200 bg-white p-3.5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                              #{index + 1} · {pick.competition} · {pick.kickoffTime}
                            </p>
                            {openFixture ? (
                              <button
                                type="button"
                                onClick={() => openFixtureSummary(pick)}
                                title="Open match detail"
                                className="block max-w-full truncate text-left text-sm font-bold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                              >
                                {pick.homeTeam}{' '}
                                <span className="text-slate-600">vs</span>{' '}
                                {pick.awayTeam}
                              </button>
                            ) : (
                              <p className="truncate text-sm font-bold text-slate-900">
                                {pick.homeTeam}{' '}
                                <span className="text-slate-600">vs</span>{' '}
                                {pick.awayTeam}
                              </p>
                            )}
                            <p className="mt-0.5 text-sm text-slate-600">
                              <MarketLabelText label={pick.label} marketType={pick.marketType} />{' '}
                              <span className="font-mono font-semibold text-slate-900">@ {pick.odds.toFixed(2)}</span>
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {pick.frameworkStatus && pick.frameworkStatus !== 'QUALIFIED' && (
                              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-bold uppercase text-amber-800">
                                Framework {pick.frameworkStatus.toLowerCase().replace(/_/g, ' ')}
                              </span>
                            )}
                            {(() => {
                              const status = pick.calibration?.status ?? 'unavailable';
                              const tone = status === 'verified'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : status === 'thin'
                                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                                  : 'border-rose-200 bg-rose-50 text-rose-700';
                              const label = status === 'unavailable' ? 'Uncalibrated' : `Calibration ${status}`;
                              return (
                                <span className={`rounded-full border px-2 py-0.5 text-xs font-bold uppercase ${tone}`} title={pick.calibration ? `${pick.calibration.settled} settled picks · Brier ${pick.calibration.brier.toFixed(3)}` : 'No settled calibration history for this selection'}>
                                  {label}
                                </span>
                              );
                            })()}
                            <span className={`rounded-full border px-2 py-0.5 text-xs font-bold uppercase ${frameworkTone(pick.frameworkStatus)}`}>
                              {pick.band}
                            </span>
                            <span className="rounded-lg bg-slate-900 px-2.5 py-1 font-mono text-sm font-bold text-white">
                              {pick.aiScore}
                            </span>
                          </div>
                        </div>

                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <div className="rounded-lg bg-slate-50 px-2.5 py-2">
                            <p className="text-xs text-slate-500">Market chance</p>
                            <p className="font-mono text-sm font-bold text-slate-900">{pct(pick.pFair)}</p>
                          </div>
                          <div className="rounded-lg bg-slate-50 px-2.5 py-2">
                            <p className="text-xs text-slate-500">Model view</p>
                            <p className="font-mono text-sm font-bold text-slate-900">{pct(pick.pModel)}</p>
                          </div>
                          <div className="rounded-lg bg-slate-50 px-2.5 py-2">
                            <p className="text-xs text-slate-500">Model − market</p>
                            <p className="font-mono text-sm font-bold text-slate-900">
                              {pick.edge >= 0 ? '+' : ''}
                              {(pick.edge * 100).toFixed(1)} pp
                            </p>
                          </div>
                          <div className="rounded-lg bg-slate-50 px-2.5 py-2">
                            <p className="text-xs text-slate-500">Stressed EV</p>
                            <p className={`font-mono text-sm font-bold ${pnlTone(pick.evStress)}`}>{fmtSignedPercent(pick.evStress * 100)}</p>
                          </div>
                        </div>

                        <ul className="mt-3 space-y-1 text-xs leading-relaxed text-slate-600">
                          {pick.narrative && (
                            <li className="flex gap-1.5 font-medium text-slate-800">
                              <Bot className="mt-0.5 h-3 w-3 shrink-0 text-indigo-500" aria-hidden="true" />
                              {pick.narrative}
                            </li>
                          )}
                          {pick.reasons.slice(0, 3).map((reason) => (
                            <li key={reason} className="flex gap-1.5">
                              <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600" aria-hidden="true" />
                              {reason}
                            </li>
                          ))}
                        </ul>

                        {pick.risks.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {pick.risks.slice(0, 4).map((risk) => (
                              <span
                                key={risk}
                                className="rounded bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800"
                              >
                                {risk}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                          <span className="text-xs text-slate-500">
                            Stake {pct(pick.stakePct, 2)} · {signalCount(pick)} signals
                            {pick.calibration ? ` · calibration ${pick.calibration.status} (${pick.calibration.settled} settled, Brier ${pick.calibration.brier.toFixed(3)})` : ' · calibration unavailable (no settled history)'}
                          </span>
                          {(() => {
                            const calStatus = pick.calibration?.status ?? 'unavailable';
                            const blocked = calStatus === 'poor';
                            const warn = calStatus === 'unavailable' || calStatus === 'thin';
                            return (
                              <button
                                type="button"
                                onClick={() => {
                                  if (blocked) return;
                                  onApplyTicket([toLeg(pick)]);
                                }}
                                disabled={!canApplyTicket || blocked}
                                title={
                                  !canApplyTicket
                                    ? 'Load the matchday slate first'
                                    : blocked
                                      ? `Blocked: calibration is poor (${pick.calibration?.settled ?? 0} settled, Brier ${pick.calibration?.brier.toFixed(3) ?? 'n/a'}). Not enough reliable evidence.`
                                      : warn
                                        ? `Calibration is ${calStatus} - limited evidence (shown as warning). You can still add it for research.`
                                        : 'Add this single pick to a research ticket (one leg per match). Prefer the gated ticket for a policy-checked slip.'
                                }
                                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                              >
                                {blocked ? 'Blocked (poor calibration)' : 'Add pick to ticket'}
                              </button>
                            );
                          })()}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
                {picks.length > 0 && (
                  <p className="mt-3 text-xs leading-relaxed text-slate-500">
                    Includes framework-rejected value picks when the ensemble disagrees; they
                    are haircut and stay flagged. Hard data and price failures are excluded.
                  </p>
                )}
              </DataCard>
            </div>

            <div className="lg:col-span-5 min-w-0 space-y-3">
              <DataCard
                title="Gated research ticket"
                subtitle="Policy-checked 2-5 legs · separate matches · EV/stress-EV, joint probability and exposure gates"
                actions={
                  visibleTicket ? (
                    <button
                      type="button"
                      onClick={() => void generate()}
                      disabled={building}
                      className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                    >
                      Regenerate
                    </button>
                  ) : null
                }
              >
                <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <label className="block">
                    <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Ticket risk mode (affects ticket only)
                    </span>
                    <select
                      value={riskMode}
                      onChange={(event) => setRiskMode(event.target.value as AiRiskMode)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800"
                    >
                      {RISK_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  <p className="mt-2 text-xs text-slate-500">
                    Changes the ticket builder rules. It does not refetch or rerank the pick list.
                  </p>
                  {!visibleTicket && (
                    <button
                      type="button"
                      onClick={() => void generate()}
                      disabled={building || picks.length === 0}
                      className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      {building ? 'Building…' : 'Build research ticket'}
                    </button>
                  )}
                </div>
                {!visibleTicket ? (
                  <EmptyState
                    title="No research ticket yet"
                    description={
                      picks.length === 0
                        ? 'No pick clears the score bar, so there is nothing to combine. Lower the bar or widen the market filter.'
                        : 'The desk builds this automatically from picks above the bar, searching small leg combinations and penalising shared competitions.'
                    }
                    action={
                      <button
                        type="button"
                        onClick={() => void generate()}
                        disabled={building || picks.length === 0}
                        className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                      >
                        {building ? 'Building…' : 'Build now'}
                      </button>
                    }
                  />
                ) : visibleTicket.legs.length === 0 ? (
                  <EmptyState
                    title="The builder declined to make a ticket"
                    description={visibleTicket.reason}
                  />
                ) : (
                  <div className="space-y-4">
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5">
                      <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">
                        Combined quote
                      </p>
                      <p className="mt-1 font-mono text-3xl font-bold tabular-nums text-emerald-900">
                        {visibleTicket.totalOdds.toFixed(2)}
                      </p>
                      <p className="mt-1 text-xs text-emerald-800">
                        {visibleTicket.legs.length} legs · {visibleTicket.targetReached ? 'target reached' : 'below target'}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-lg border border-slate-200 p-2.5">
                        <p className="text-xs text-slate-500">Joint model chance</p>
                        <p className="font-mono text-lg font-bold text-slate-900">
                          {pct(visibleTicket.jointProbability ?? visibleTicket.hitProbability)}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          fair odds {visibleTicket.fairOdds ? visibleTicket.fairOdds.toFixed(2) : '-'} · stressed {pct(visibleTicket.hitProbability)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-2.5">
                        <p className="text-xs text-slate-500">Break-even</p>
                        <p className="font-mono text-lg font-bold text-slate-900">{pct(visibleTicket.breakEvenProbability)}</p>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-2.5">
                        <p className="text-xs text-slate-500">Ticket EV · stressed {pct(visibleTicket.evStress)}</p>
                        <p className="font-mono text-lg font-bold text-slate-900">
                          {pct(visibleTicket.ticketEv ?? visibleTicket.evStress)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-2.5">
                        <p className="text-xs text-slate-500">Quarter-Kelly stake</p>
                        <p className="font-mono text-lg font-bold text-slate-900">{pct(visibleTicket.stakePct, 2)}</p>
                      </div>
                    </div>

                    <ol className="space-y-2">
                      {visibleTicket.legs.map((leg, index) => (
                        <li key={`${leg.fixtureId}:${leg.marketId}`} className="flex gap-2 rounded-lg border border-slate-200 p-2.5">
                          <span className="font-mono text-xs font-bold text-slate-600">{index + 1}</span>
                          <div className="min-w-0 flex-1">
                            {openFixture ? (
                              <button
                                type="button"
                                onClick={() => openFixtureSummary(leg)}
                                title="Open match detail"
                                className="block max-w-full truncate text-left text-sm font-semibold text-slate-800 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                              >
                                {leg.homeTeam} v {leg.awayTeam}
                              </button>
                            ) : (
                              <p className="truncate text-sm font-semibold text-slate-800">
                                {leg.homeTeam} v {leg.awayTeam}
                              </p>
                            )}
                            <p className="text-xs text-slate-500">
                              <MarketLabelText label={leg.label} marketType={leg.marketType} /> · <span className="font-mono">{leg.odds.toFixed(2)}</span> · {leg.band}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ol>

                    <p className="text-xs leading-relaxed text-slate-600">{visibleTicket.reason}</p>

                    {visibleTicket.risks.length > 0 && (
                      <ul className="space-y-1 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900">
                        {visibleTicket.risks.map((risk) => (
                          <li key={risk}>· {risk}</li>
                        ))}
                      </ul>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const overall = performance?.accumulators?.rows?.find((row) => row.key === 'overall');
                          const avgClv = overall?.avgClvPct ?? null;
                          const clvSample = overall?.clvSample ?? 0;
                          if (avgClv !== null && avgClv < 0 && clvSample >= 20) {
                            const ok = window.confirm(
                              `Archived AI Desk accumulators show negative average CLV (${avgClv.toFixed(2)}% over ${clvSample} tickets).\n\nThis is a warning sign, not proof of value. Load this gated ticket anyway?`
                            );
                            if (!ok) return;
                          }
                          onApplyTicket(visibleTicket.legs);
                        }}
                        disabled={!canApplyTicket}
                        title={canApplyTicket ? 'Load this policy-checked 2-5 leg ticket into Ticket Review (research only; not a recommendation)' : 'Load the matchday slate first'}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                      >
                        <Ticket className="h-3.5 w-3.5" aria-hidden="true" />
                        Load gated ticket
                      </button>
                      <button
                        type="button"
                        onClick={() => void copyTicket()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Clipboard className="h-3.5 w-3.5" aria-hidden="true" />}
                        {copied ? 'Copied' : 'Copy ticket'}
                      </button>
                    </div>
                  </div>
                )}
                <p className="mt-4 border-t border-slate-100 pt-3 text-xs leading-relaxed text-slate-500">
                  Construction only — a research object, not a recommendation.
                </p>
              </DataCard>

              <DataCard title="How the free models work" subtitle="Ranking and ticket rules (reference)" collapsible defaultOpen={false}>
                <div className="space-y-2 text-xs leading-relaxed text-slate-600">
                  <p className="flex gap-2">
                    <Filter className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
                    <span>
                      Disagreement pulls estimates toward the market and lowers the confidence
                      band. The score is led by <strong>stressed win probability</strong>, with
                      confidence and agreement as tie-breakers; stressed EV is a price check,
                      not the ranking.
                    </span>
                  </p>
                  <p className="flex gap-2">
                    <Layers3 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
                    <span>
                      Tickets use 2-5 legs from separate matches (one per match, max two per
                      league, three market types preferred), with a per-leg EV gate (≥4%, or
                      +7% below 1.25), ~20% joint probability and +5% ticket EV. Stakes use
                      quarter-Kelly capped at 1% per ticket (0.25% for small lottery tickets;
                      3% daily total).
                    </span>
                  </p>
                  {briefing.narrativeNote && (
                    <p className="flex gap-2">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
                      <span>{briefing.narrativeNote}</span>
                    </p>
                  )}
                </div>
              </DataCard>
            </div>
          </div>
        </>
      ) : null}

      {briefing && (
        <DataCard
          title="What the models read"
          subtitle="Existing workbench sources · no paid feed or extra upstream calls (reference)"
          collapsible
          defaultOpen={false}
        >
          {(briefing.inputs ?? []).length > 0 && (
            <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {briefing.inputs.map((input) => (
                <div
                  key={input.page}
                  title={input.detail}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                >
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                    {input.page}
                  </p>
                  <p className="mt-0.5 text-xs font-semibold text-slate-800">{input.label}</p>
                  <p className="font-mono text-xs text-slate-500">{input.records} records</p>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-xs text-slate-500 first:border-0 first:pt-0">
            <span>
              <strong className="text-slate-700">{briefing.diagnostics.fixturesScanned}</strong>{' '}
              fixtures
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-slate-700">{briefing.diagnostics.marketsScanned}</strong>{' '}
              priced selections
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-slate-700">{briefing.diagnostics.eligibleMarkets}</strong>{' '}
              cleared the gates
            </span>
            <span aria-hidden="true">·</span>
            <span>
              excluded: {briefing.diagnostics.excludedStarted} started ·{' '}
              {briefing.diagnostics.excludedNoModel} no model
            </span>
            <span className="w-full font-mono text-slate-400 sm:ml-auto sm:w-auto">
              {briefing.modelVersion} · generated {fmtClockTime(briefing.generatedAt)}
            </span>
          </div>
          {briefing.diagnostics.cacheNote && (
            <p className="mt-1 text-xs text-slate-500">{briefing.diagnostics.cacheNote}</p>
          )}
        </DataCard>
      )}

      <DataCard
        title="Historical performance"
        subtitle="Archived picks and tickets graded flat 1u · live vs replayed (audit record)"
        collapsible
        defaultOpen={false}
        actions={
          <button
            type="button"
            onClick={() => void loadPerformance()}
            disabled={performanceLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${performanceLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            {performance ? 'Refresh history' : 'Load history'}
          </button>
        }
      >
        {onGoToSaved && (
          <p className="mb-3 text-xs text-slate-500">
            Your own saved AI Desk ticket outcomes are in{' '}
            <button type="button" onClick={onGoToSaved} className="font-semibold text-emerald-800 underline-offset-2 hover:underline cursor-pointer">Saved Tickets → Performance</button>.
          </p>
        )}
        {performanceError ? (
          <p className="text-sm text-rose-700">{performanceError}</p>
        ) : performanceLoading ? (
          <InlineLoading label="Grading archived picks…" />
        ) : !performance ? (
          <p className="text-sm text-slate-600">
            Load the archive to see hit rate and flat-stake ROI by score band.
          </p>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              {performance.modelVersion ?? 'all model versions'} · {performance.sample.dates} dates ·{' '}
              {performance.sample.dedupedPicks} graded picks ·{' '}
              {performance.sample.settled} settled · {performance.sample.pending} pending ·{' '}
              {performance.sample.voids} void · {performance.sample.reconstructed} replayed
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {performance.bySource.map((row) => (
                <div
                  key={row.key}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                >
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {row.label}
                  </p>
                  <p className="mt-1 font-mono text-sm font-bold text-slate-900">
                    {row.settled} settled ·{' '}
                    {row.hitRate === null ? '—' : `${row.hitRate.toFixed(1)}% hit`}
                  </p>
                  <p className={`font-mono text-xs ${pnlTone(row.roiPct ?? 0)}`}>
                    {fmtSignedPercent(row.roiPct)} ROI · {fmtUnits(row.profitUnits)}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-slate-500">
                    Brier {row.brierModel === null ? '—' : row.brierModel.toFixed(3)} /{' '}
                    {row.brierFair === null ? '—' : row.brierFair.toFixed(3)} · edge AUC{' '}
                    {row.residualAuc === null ? '—' : row.residualAuc.toFixed(3)}
                  </p>
                </div>
              ))}
            </div>
            {performance.sample.dedupedPicks === 0 ? (
              <p className="text-sm text-slate-500">
                No AI Desk snapshots archived yet. Generate a briefing to start the record.
              </p>
            ) : (
              <AiPerformanceTable rows={performance.rows} />
            )}
            <p className="text-xs leading-relaxed text-slate-500">
              One snapshot per fixture/market per matchday. Voids are excluded from hit rate
              and ROI. Lower Brier is better; replayed snapshots are backfilled, not live.
            </p>

            {performance.accumulators && (
              <div className="mt-4 border-t border-slate-200 pt-4 space-y-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Accumulator ticket record</p>
                  <p className="mt-1 text-sm text-slate-600">
                    {performance.accumulators.sample.dedupedTickets} archived tickets · {performance.accumulators.sample.settled} settled · {performance.accumulators.sample.pending} pending · {performance.accumulators.sample.clvTickets} with CLV
                  </p>
                </div>
                {performance.accumulators.rows.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[620px] text-left text-sm">
                      <caption className="sr-only">Archived AI Desk accumulator performance</caption>
                      <thead>
                        <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                          <th className="py-2 pr-3 font-semibold">Segment</th>
                          <th className="py-2 pr-3 text-right font-semibold">Settled</th>
                          <th className="py-2 pr-3 text-right font-semibold">Hit rate</th>
                          <th className="py-2 pr-3 text-right font-semibold">ROI</th>
                          <th className="py-2 pr-3 text-right font-semibold">Profit</th>
                          <th className="py-2 pr-3 text-right font-semibold">Avg odds</th>
                          <th className="py-2 text-right font-semibold">Avg CLV</th>
                        </tr>
                      </thead>
                      <tbody>
                        {performance.accumulators.rows.map((row) => (
                          <tr key={row.key} className="border-b border-slate-100 last:border-0">
                            <td className={`py-2 pr-3 ${row.key === 'overall' ? 'font-semibold text-slate-800' : 'text-slate-600'}`}>{row.label}</td>
                            <td className="py-2 pr-3 text-right font-mono text-slate-700">{row.settled}</td>
                            <td className="py-2 pr-3 text-right font-mono text-slate-700">{row.hitRate === null ? '—' : `${row.hitRate.toFixed(1)}%`}</td>
                            <td className={`py-2 pr-3 text-right font-mono ${pnlTone(row.roiPct ?? 0)}`}>{fmtSignedPercent(row.roiPct)}</td>
                            <td className={`py-2 pr-3 text-right font-mono ${pnlTone(row.profitUnits)}`}>{fmtUnits(row.profitUnits)}</td>
                            <td className="py-2 pr-3 text-right font-mono text-slate-700">{row.avgOdds === null ? '—' : row.avgOdds.toFixed(2)}</td>
                            <td className={`py-2 text-right font-mono ${pnlTone(row.avgClvPct ?? 0)}`}>
                              {row.avgClvPct === null ? '—' : `${row.avgClvPct >= 0 ? '+' : ''}${row.avgClvPct.toFixed(2)}%`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {performance.accumulators.flaggedSegments.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <strong>Flagged segments (negative CLV, review before auto-use):</strong>{' '}
                    {performance.accumulators.flaggedSegments.join(', ')}
                  </div>
                )}
                <p className="text-xs leading-relaxed text-slate-500">
                  Ticket CLV compares the ticket price to closing price. Negative CLV over a meaningful sample is a warning sign, not proof of value.
                </p>
              </div>
            )}
          </div>
        )}
      </DataCard>

      {briefing && (
        <p className="text-xs leading-relaxed text-slate-500">{briefing.disclaimer}</p>
      )}
    </section>
  );
}
