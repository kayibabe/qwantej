import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import './Analytics.css'
import { fmtUnits, fmtUnitPnl } from '../utils/currency'
import { handleArrowTab } from '../utils/tabs'
import { formatMarket, formatResult, formatSelection, formatTicketType, selectionRepeatsMarket, ticketTierBadgeClass } from '../lib/api'
import GradeBadge from '../components/GradeBadge'
import { SortableTh, bandSortValue, compareSortValues, useSortableRows } from '../components/SortableTable'


interface ResearchBreakdown { ticket_type: string; tickets: number; wins: number; hit_rate: number; roi: number; profit_loss: number; counted_in_portfolio?: boolean; observation_only?: boolean }
interface ResearchSummary {
  current_model_version: string
  published_tickets: number; settled_tickets: number; wins: number; losses: number
  hit_rate: number; hit_rate_confidence_interval_95: [number, number]
  stake: number; return: number; profit_loss: number; roi: number; yield: number
  max_drawdown_units: number; brier_score: number | null; calibration_error: number | null
  selection_sample_size: number; by_ticket_type: ResearchBreakdown[]; my_accumulators: ResearchBreakdown
}
interface IndividualRow { label: string; selections: number; settled: number; wins: number; losses: number; voids: number; staked: number; returned: number; pnl: number; roi: number; hit_rate: number }
interface IndividualSummary { stake: number; unique_selections: number; settled_selections: number; eligible_predictions?: number; settled_predictions?: number; excluded_missing_odds?: number; excluded_post_kickoff_information?: number; excluded_post_kickoff_odds?: number; overall: IndividualRow; by_date: IndividualRow[]; by_month: IndividualRow[]; by_year: IndividualRow[]; by_market: IndividualRow[]; by_competition: IndividualRow[]; by_odds_band?: IndividualRow[]; by_probability_band?: IndividualRow[]; by_grade?: IndividualRow[] }
interface ReliabilityRow { market: string; q_band: string; spread_band: string; selections: number; settled: number; wins: number; losses: number; hit_rate: number | null; roi: number | null; confidence: string }
interface ClvRow { legs: number; avg_clv_pct: number | null; beat_close_rate: number | null; avg_edge: number | null }
interface ClvBreakdown extends ClvRow { q_grade?: string; market?: string; month?: string }
interface ClvSummaryData { overall: ClvRow; by_q_grade: ClvBreakdown[]; by_market: ClvBreakdown[]; by_month: ClvBreakdown[] }
interface PickMetric { unique_picks: number; settled: number; pending: number; wins: number; losses: number; voids: number; settlement_coverage: number; hit_rate: number | null; priced_settled: number; missing_odds: number; staked: number; returned: number; profit_loss: number; roi: number | null }
interface PickRoiCombination extends PickMetric { source: 'all' | 'published' | 'strongest' | 'overlap'; market: string; model_version: string }
interface WalkForwardAccumulatorSet {
  rows: RecommendationPick[]
  qualifying_markets?: Array<{ market: string; first_qualified_date: string }>
  qualifying_combinations?: Array<{ market: string; model_version: string; first_qualified_date: string }>
}
interface WalkForwardAccumulators {
  thresholds: { min_picks: number; all_unique_roi: number; published_roi: number }
  all_unique: WalkForwardAccumulatorSet
  published: WalkForwardAccumulatorSet
}
export interface DailyLedgerSnapshot { rows: RecommendationPick[]; roi_combinations: PickRoiCombination[]; walk_forward?: WalkForwardAccumulators | null }
interface MarketGateStatus {
  market: string
  status: 'qualifying' | 'decayed' | 'below_threshold'
  unique_picks: number
  priced_settled: number
  roi: number | null
  recent_picks: number | null
  recent_roi: number | null
}
export interface DailyUniquePicks {
  date: string
  metrics: PickMetric
  qualifies: boolean
  qualifying_markets: Array<{ market: string; metrics: PickMetric }>
  rows: RecommendationPick[]
  ungated?: { rows: RecommendationPick[]; market_status: MarketGateStatus[] }
  published_simulation: {
    qualifies: boolean
    qualifying_combinations: Array<{ market: string; model_version: string; metrics: PickMetric }>
    rows: RecommendationPick[]
  }
}
export interface RecommendationPick {
  pick_id: string; target_date: string; match_id: number; home_team: string; away_team: string; competition: string; kickoff_at: string
  market: string; selection: string; sources: Array<'published' | 'strongest'>; published_tiers: string[]; published_ticket_count: number
  strongest_rank: number | null; strongest_capture_sources: string[]; prediction_ids: number[]; model_run_ids: number[]; model_version: string; model_versions: string[]
  q_score: number; q_grade: string; model_probability: number; edge: number | null; model_spread: number | null; odds: number | null; odds_source: string | null
  source_odds_at: string | null; first_picked_at: string; selection_settled_at: string | null; match_status: string; home_goals: number | null; away_goals: number | null
  result: 'pending' | 'won' | 'lost' | 'void'; profit_loss: number | null; reconstructed: boolean; revised_pick: boolean; revision_count: number
}
interface PickLedgerData {
  stake: number; total_rows: number; returned_rows: number
  metrics: Record<'all' | 'published' | 'strongest' | 'overlap', PickMetric>
  roi_combinations: PickRoiCombination[]
  filters: { markets: string[]; competitions: string[]; model_versions: string[]; date_min: string | null; date_max: string | null }
  rows: RecommendationPick[]
}
interface BacktestMetrics {
  sample_size: number; candidate_rows: number; leakage_rows_rejected: number; missing_closing_odds_rows: number
  ending_bankroll: number; profit_loss: number; roi: number; yield: number; hit_rate: number
  hit_rate_confidence_interval_95: [number, number]; brier_score: number | null; calibration_error: number | null; max_drawdown: number
  monte_carlo: { simulations: number; roi_p05: number | null; roi_median: number | null; roi_p95: number | null; probability_positive_roi?: number }
  by_market: Array<{ market: string; sample_size: number; hit_rate: number; roi: number }>
}
interface BacktestResult { backtest_run_id: number; status: string; leakage_checks_passed: boolean; error_details: string | null; metrics: BacktestMetrics }
interface PipelineRun { id: number; target_date: string; status: string; current_stage: string | null; completed_at: string | null; started_at: string | null }
type View = 'daily' | 'performance' | 'ledger' | 'methods'
type ResearchView = 'calibration' | 'market' | 'backtest'

interface ProbabilityBucketRow { band: string; sample_size: number; wins: number; losses: number; hit_rate: number | null; roi: number | null; avg_probability: number; calibration_gap: number }
interface CombinedMatrixRow { qwantej_band: string; market_band: string; sample_size: number; wins: number; losses: number; hit_rate: number | null; roi: number | null; avg_qwantej_probability: number; avg_market_probability: number }
interface EdgeBucketRow { edge_band: string; sample_size: number; wins: number; losses: number; hit_rate: number | null; roi: number | null }
interface MarketBreakdownRow { market_family: string; sample_size: number; wins: number; losses: number; hit_rate: number | null; roi: number | null; qwantej_brier_score: number | null; market_brier_score: number | null; qwantej_calibration_error: number | null; market_calibration_error: number | null; edge_buckets: EdgeBucketRow[] }
interface ProbabilityCalibrationData {
  model_version: string
  summary: { sample_size: number; voids_excluded: number; unsupported_markets_excluded: number; qwantej_brier_score: number | null; market_brier_score: number | null; qwantej_calibration_error: number | null; market_calibration_error: number | null }
  qwantej_buckets: ProbabilityBucketRow[]
  market_buckets: ProbabilityBucketRow[]
  combined_matrix: CombinedMatrixRow[]
  best_combinations: CombinedMatrixRow[]
  edge_buckets: EdgeBucketRow[]
  by_market: MarketBreakdownRow[]
  note: string
}

const pct = (value: number | null | undefined, digits = 1) => value == null ? '—' : `${(value * 100).toFixed(digits)}%`
const score = (value: number | null | undefined) => value == null ? '—' : value.toFixed(3)
const isoDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
function initialBacktestDates(modelVersion: string) { const end = new Date(); const start = new Date(end); start.setFullYear(start.getFullYear() - 1); return { period_start: isoDate(start), period_end: isoDate(end), model_version: modelVersion, simulations: '10000' } }

/** Shared 44px control and focus treatment for every analytics action. */
const analyticsButtonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700'
const analyticsInputClass = 'min-h-11 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-900 normal-case tracking-normal focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700'

export default function AnalyticsPage() {
  const [view, setView] = useState<View>('daily')
  const [researchView, setResearchView] = useState<ResearchView>('calibration')
  const [research, setResearch] = useState<ResearchSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [latestRun, setLatestRun] = useState<PipelineRun | null>(null)
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [modelVersion, setModelVersion] = useState('')
  const firstLoad = useRef(true)
  const requestSeq = useRef(0)

  useEffect(() => {
    let active = true
    const requestId = ++requestSeq.current
    const params = new URLSearchParams({ ...(dateFrom ? { date_from: dateFrom } : {}), ...(dateTo ? { date_to: dateTo } : {}), ...(modelVersion ? { model_version: modelVersion } : {}) })
    const timer = window.setTimeout(() => {
      fetch(`/api/v1/performance/summary?${params}`).then(async response => response.ok ? response.json() : null)
        .then(paper => {
          if (!active || requestId !== requestSeq.current) return
          if (paper) { setResearch(paper); setError(false) }
          else setError(true)
        })
        .catch(() => { if (active && requestId === requestSeq.current) setError(true) })
        .finally(() => { if (active && requestId === requestSeq.current) { setLoading(false); firstLoad.current = false } })
    }, firstLoad.current ? 0 : 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [dateFrom, dateTo, modelVersion])

  useEffect(() => {
    let active = true
    fetch('/api/v1/admin/pipeline/status').then(response => response.ok ? response.json() : null)
      .then(status => { if (active) setLatestRun(status?.runs?.[0] ?? null) })
      .catch(() => { if (active) setLatestRun(null) })
    return () => { active = false }
  }, [])

  const tabClass = (active: boolean) => `inline-flex min-h-11 items-center justify-center rounded-md px-3 py-2 text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${active ? 'bg-white text-emerald-800 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`
  const filterLabelClass = 'flex flex-col gap-1 text-sm font-semibold text-slate-600'
  const filterInputClass = analyticsInputClass
  const scopeLabel = [
    dateFrom ? `from ${dateFrom}` : null,
    dateTo ? `to ${dateTo}` : null,
    modelVersion ? `model ${modelVersion === 'all' ? 'all versions' : modelVersion}` : 'current model',
  ].filter(Boolean).join(' · ')
  const researchStatus = error
    ? research ? 'Performance refresh failed. Showing the last successful snapshot for this scope.' : 'Performance data is unavailable for this scope.'
    : loading ? 'Loading performance evidence for this scope…'
      : `Performance evidence loaded · ${scopeLabel}.`

  return (
    <div className="page-content space-y-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div><span className="text-sm font-semibold text-slate-600">Evidence, not promises</span><h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">Performance</h1><p className="mt-1 max-w-3xl text-base leading-relaxed text-slate-600">Model performance, calibration, drawdown, and strict closing-odds backtests. Published-ticket performance uses the selected scope below; the methods views use their own filters.</p></div>
        <span className="inline-flex shrink-0 items-center gap-2 self-start whitespace-nowrap rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-600 shadow-sm"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" /> Immutable pick record</span>
      </div>
      <DataFreshness run={latestRun} />
      {view === 'performance' && <p className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-base leading-relaxed text-slate-600" aria-live="polite" role={error ? 'status' : undefined}>{researchStatus}</p>}
      <div className="inline-flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1" role="tablist" aria-label="Analytics views">
        {([['daily', 'Ledger picks'], ['performance', 'Performance'], ['ledger', 'Recommendation ledger'], ['methods', 'Methods']] as [View, string][]).map(([id, label]) => <button type="button" key={id} id={`analytics-tab-${id}`} aria-controls="analytics-panel" tabIndex={view === id ? 0 : -1} role="tab" aria-selected={view === id} className={tabClass(view === id)} onKeyDown={event => handleArrowTab(event, ['daily', 'performance', 'ledger', 'methods'] as const, view, setView, 'analytics-tab-')} onClick={() => setView(id)}>{label}</button>)}
      </div>
      <section id="analytics-panel" role="tabpanel" aria-labelledby={`analytics-tab-${view}`} tabIndex={0} className="space-y-4">
      {view === 'daily' && <DailyQualifyingMatches />}
      {view === 'methods' && <div className="inline-flex flex-wrap gap-1 rounded-lg border border-dashed border-slate-200 bg-white p-1" role="tablist" aria-label="Methods">
        {([['calibration', 'Probability calibration'], ['market', 'Market scan'], ['backtest', 'Backtest lab']] as [ResearchView, string][]).map(([id, label]) => <button type="button" key={id} id={`analytics-method-tab-${id}`} aria-controls="analytics-method-panel" tabIndex={researchView === id ? 0 : -1} role="tab" aria-selected={researchView === id} className={tabClass(researchView === id)} onKeyDown={event => handleArrowTab(event, ['calibration', 'market', 'backtest'] as const, researchView, setResearchView, 'analytics-method-tab-')} onClick={() => setResearchView(id)}>{label}</button>)}
      </div>}
      {view === 'performance' && <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3" role="group" aria-label="Analytics scope filters"><span className="text-sm font-semibold text-slate-600">Scope</span><label className={filterLabelClass}>From<input className={filterInputClass} type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} /></label><label className={filterLabelClass}>To<input className={filterInputClass} type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} /></label><label className={filterLabelClass}>Model version<input className={`${filterInputClass} min-w-[220px]`} aria-describedby="analytics-model-scope" placeholder={`Current model${research?.current_model_version ? ` · ${research.current_model_version}` : ''}`} value={modelVersion} onChange={e => setModelVersion(e.target.value)} /></label>{(dateFrom || dateTo || modelVersion) && <button type="button" className={analyticsButtonClass} onClick={() => { setDateFrom(''); setDateTo(''); setModelVersion('') }}>Reset scope</button>}<span id="analytics-model-scope" className="basis-full text-base leading-relaxed text-slate-600">Applied scope: {scopeLabel}. Blank model uses the current model; enter “all” for every version. Scope applies to immutable published-ticket performance.</span></div>}
      {loading && !research && <AnalyticsSkeleton />}
      {!loading && error && view === 'performance' && <AnalyticsEmpty title={research ? 'Performance refresh failed' : 'Performance data is unavailable'} body={research ? 'Showing the last successful snapshot. Check the connection and adjust the scope to retry.' : 'Check the API connection. Other views may still be available.'} />}
      {!loading && view === 'performance' && <ResearchPerformance data={research} />}
      {!loading && view === 'ledger' && <PickLedger />}
      {view === 'methods' && <section id="analytics-method-panel" role="tabpanel" aria-labelledby={`analytics-method-tab-${researchView}`} tabIndex={0} className="space-y-4">
        {!loading && researchView === 'market' && <AutoMarketResearch />}
        {!loading && researchView === 'calibration' && <ProbabilityCalibration />}
        {!loading && researchView === 'backtest' && <BacktestPanel currentModelVersion={research?.current_model_version ?? ''} />}
      </section>}
      </section>
    </div>
  )
}

function AutoMarketResearch() {
  const [data, setData] = useState<IndividualSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setFailed(false)
    const params = new URLSearchParams({ stake: '1' })
    if (dateFrom) params.set('date_from', dateFrom)
    if (dateTo) params.set('date_to', dateTo)
    fetch(`/api/v1/performance/all-markets?${params}`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject(new Error(`API ${response.status}`)))
      .then(value => { if (!controller.signal.aborted) { setData(value); setFailed(false) } })
      .catch(error => { if (error.name !== 'AbortError') setFailed(true) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [dateFrom, dateTo, retry])
  const stale = failed && data != null
  const status = stale
    ? 'Market scan refresh failed. Showing the last successful snapshot; retry to update.'
    : failed ? 'Market scan is unavailable. No snapshot has loaded yet.'
      : loading ? 'Loading all-market scan…'
        : `All-market scan loaded · ${dateFrom ? `from ${dateFrom}` : 'all dates'}${dateTo ? ` to ${dateTo}` : ''}.`
  if (loading && !data) return <AnalyticsSkeleton />
  if (failed && !data) return <div aria-live="polite"><AnalyticsEmpty title="Market scan unavailable" body="The all-market scan request failed. No snapshot is available. Check the API connection and retry." /><button type="button" className={analyticsButtonClass} onClick={() => setRetry(value => value + 1)}>Retry market scan</button></div>
  if (!data) return <AnalyticsEmpty title="No automatic scan data" body="Eligible predictions with frozen odds will appear after model and result ingestion." />
  const excluded = (data.excluded_missing_odds ?? 0) + (data.excluded_post_kickoff_information ?? 0) + (data.excluded_post_kickoff_odds ?? 0)
  return <><p className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-base leading-relaxed text-slate-600" aria-live="polite">{status}</p><div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-base leading-relaxed text-sky-900"><strong>Automatic all-market scan</strong><span>Every latest prediction with a valid pre-kickoff information timestamp and odds snapshot is evaluated. This does not create bets or alter the published record.</span></div><div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3" role="group" aria-label="Automatic scan date scope"><span className="text-sm font-semibold text-slate-600">Scope</span><label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">From<input className={analyticsInputClass} type="date" value={dateFrom} onChange={event => setDateFrom(event.target.value)} /></label><label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">To<input className={analyticsInputClass} type="date" value={dateTo} onChange={event => setDateTo(event.target.value)} /></label>{(dateFrom || dateTo) && <button type="button" className={analyticsButtonClass} onClick={() => { setDateFrom(''); setDateTo('') }}>Reset scope</button>}<span className="basis-full text-base leading-relaxed text-slate-600">Only predictions and prices available before kickoff are eligible.</span>{stale && <button type="button" className={analyticsButtonClass} onClick={() => setRetry(value => value + 1)}>Retry market scan</button>}</div><div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6"><MetricCard label="Eligible predictions" value={data.eligible_predictions?.toString() ?? '—'} /><MetricCard label="Settled" value={data.settled_predictions?.toString() ?? '—'} /><MetricCard label="Model P&amp;L (units)" value={fmtUnitPnl(data.overall.pnl)} tone={data.overall.pnl >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'} /><MetricCard label="ROI" value={pct(data.overall.roi)} tone={data.overall.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'} /></div>{excluded > 0 && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-base leading-relaxed text-amber-800">Evidence exclusions: {excluded} rows omitted ({data.excluded_post_kickoff_information ?? 0} post-kickoff predictions, {data.excluded_post_kickoff_odds ?? 0} post-kickoff quotes, {data.excluded_missing_odds ?? 0} missing/invalid odds).</div>}<SortableIndividualTable title="By day" rows={data.by_date} /><SortableIndividualTable title="By month" rows={data.by_month} /><SortableIndividualTable title="By year" rows={data.by_year} /><SortableIndividualTable title="By market" rows={data.by_market} market /><SortableIndividualTable title="By league" rows={data.by_competition} /><SortableIndividualTable title="By odds band" rows={data.by_odds_band ?? []} /><SortableIndividualTable title="By probability band" rows={data.by_probability_band ?? []} /><SortableIndividualTable title="By grade" rows={data.by_grade ?? []} /><ClvPanel /></>
}

function ClvPanel() {
  const [data, setData] = useState<ClvSummaryData | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    fetch('/api/v1/performance/clv')
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`API ${r.status}`)))
      .then(value => { if (active) { setData(value); setFailed(false) } })
      .catch(() => { if (active) setFailed(true) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])
  if (loading) return <section className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-base text-slate-600" aria-busy="true" aria-live="polite">Loading closing-line value evidence…</section>
  if (failed || !data || data.overall.legs === 0) return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden" aria-live="polite"><div className="card-header"><div><span className="eyebrow">Beating the market, not just the scoreboard</span><h2 className="section-title">Closing-line value</h2></div></div><AnalyticsEmpty title={failed ? 'Closing-line value unavailable' : 'No CLV data yet'} body={failed ? 'The closing-price request did not return data. This is a loading failure, not an empty record.' : 'Closing prices are captured automatically once a match’s kickoff passes. Check back after today’s fixtures kick off.'} compact /></section>
  const beatTone = (data.overall.beat_close_rate ?? 0) >= 0.5 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'
  return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
    <div className="card-header"><div><span className="eyebrow">Beating the market, not just the scoreboard</span><h2 className="section-title">Closing-line value</h2></div><span className="section-subtitle">Entry price vs. the market's price at kickoff — the standard signal of real model edge</span></div>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <MetricCard label="Legs with known CLV" value={data.overall.legs.toString()} />
      <MetricCard label="Avg CLV" value={data.overall.avg_clv_pct == null ? '—' : pct(data.overall.avg_clv_pct)} note="Entry odds vs. closing odds" tone={data.overall.avg_clv_pct != null && data.overall.avg_clv_pct >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'} />
      <MetricCard label="Beat the close" value={pct(data.overall.beat_close_rate)} note="Share of legs priced better than closing" tone={beatTone} />
      <MetricCard label="Avg edge (vig-inclusive)" value={data.overall.avg_edge == null ? '—' : pct(data.overall.avg_edge)} />
    </div>
    <ClvTable title="By Q-grade" rows={data.by_q_grade} labelKey="q_grade" />
    <ClvTable title="By market" rows={data.by_market} labelKey="market" />
    <ClvTable title="By month" rows={data.by_month} labelKey="month" />
    <p className="px-4 py-3 text-base leading-relaxed text-slate-600">Positive CLV means our entry price was consistently better than where the market closed — the clearest sign the model is finding real value, independent of short-run win/loss variance.</p>
  </section>
}

function ClvTable({ title, rows, labelKey }: { title: string; rows: ClvBreakdown[]; labelKey: 'q_grade' | 'market' | 'month' }) {
  const { sorted, header } = useSortableRows(rows, { label: row => String(row[labelKey] ?? ''), legs: row => row.legs, clv: row => row.avg_clv_pct, beat: row => row.beat_close_rate })
  if (rows.length === 0) return null
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70"><thead><tr>{header('label', title)}{header('legs', 'Legs')}{header('clv', 'Avg CLV')}{header('beat', 'Beat close')}</tr></thead><tbody>{sorted.map(row => <tr key={String(row[labelKey])}><td><strong>{labelKey === 'market' ? formatMarket(String(row[labelKey])) : row[labelKey]}</strong></td><td>{row.legs}</td><td className={row.avg_clv_pct != null && row.avg_clv_pct >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{row.avg_clv_pct == null ? '—' : pct(row.avg_clv_pct)}</td><td>{pct(row.beat_close_rate)}</td></tr>)}</tbody></table></div>
}

function ProbabilityCalibration() {
  const [data, setData] = useState<ProbabilityCalibrationData | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [modelVersion, setModelVersion] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState(false)
  const requestSeq = useRef(0)

  const exportToExcel = () => {
    setExporting(true)
    setExportError(false)
    const params = new URLSearchParams()
    if (from) params.set('date_from', from)
    if (to) params.set('date_to', to)
    if (modelVersion) params.set('model_version', modelVersion)
    fetch(`/api/v1/performance/probability-calibration/export?${params}`)
      .then(response => response.ok ? response.blob() : Promise.reject(new Error(`API ${response.status}`)))
      .then(blob => {
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `probability-calibration-${new Date().toISOString().slice(0, 10)}.xlsx`
        document.body.appendChild(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)
      })
      .catch(() => setExportError(true))
      .finally(() => setExporting(false))
  }

  useEffect(() => {
    let active = true
    const requestId = ++requestSeq.current
    setLoading(true)
    const params = new URLSearchParams()
    if (from) params.set('date_from', from)
    if (to) params.set('date_to', to)
    if (modelVersion) params.set('model_version', modelVersion)
    fetch(`/api/v1/performance/probability-calibration?${params}`)
      .then(response => response.ok ? response.json() : Promise.reject(new Error(`API ${response.status}`)))
      .then(value => { if (active && requestId === requestSeq.current) { setData(value); setFailed(false) } })
      .catch(() => { if (active && requestId === requestSeq.current) setFailed(true) })
      .finally(() => { if (active && requestId === requestSeq.current) setLoading(false) })
    return () => { active = false }
  }, [from, to, modelVersion])

  if (loading && !data) return <AnalyticsSkeleton />
  if (failed && !data) return <div aria-live="polite"><AnalyticsEmpty title="Probability calibration unavailable" body="The probability-calibration endpoint did not return data. No snapshot is available." /></div>
  if (!data) return <AnalyticsEmpty title="No calibration data" body="Calibration bands appear once predictions have pre-kickoff prices and settled outcomes." />

  const s = data.summary
  const betterModel = (s.qwantej_brier_score ?? 1) <= (s.market_brier_score ?? 1) ? 'QwantEj' : 'Market'
  const stale = failed && data != null
  const scopeText = `${from ? `from ${from}` : 'all dates'} · ${to ? `to ${to}` : 'no end date'} · ${modelVersion || 'all models'}`
  const status = stale
    ? 'Calibration refresh failed. Showing the last successful snapshot.'
    : loading ? 'Loading probability calibration…'
      : `Calibration evidence loaded · ${scopeText}.`

  return <>
    <p className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-base leading-relaxed text-slate-600" aria-live="polite">{status}</p>
    <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-base leading-relaxed text-sky-900"><strong>Whole-system probability calibration</strong><span>Every latest prediction — accepted or rejected — with a pre-kickoff price and a settled outcome. Voids are excluded from hit rate and ROI.</span></div>
    <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3" aria-label="Calibration scope filters">
      <span className="text-sm font-semibold text-slate-600">Scope</span>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">From<input className={analyticsInputClass} type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">To<input className={analyticsInputClass} type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">Model<input className={analyticsInputClass} placeholder="All models" value={modelVersion} onChange={e => setModelVersion(e.target.value)} /></label>
      {(from || to || modelVersion) && <button type="button" className={analyticsButtonClass} onClick={() => { setFrom(''); setTo(''); setModelVersion('') }}>Reset scope</button>}
      <button type="button" className={analyticsButtonClass} onClick={exportToExcel} disabled={exporting}>{exporting ? 'Exporting…' : 'Export to Excel'}</button>
    </div>
    {exportError && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-base leading-relaxed text-amber-800" role="alert">Export failed. Check the API connection and try again. The on-screen analysis is unchanged.</div>}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <MetricCard label="Sample size" value={s.sample_size.toString()} note={`${s.voids_excluded} void · ${s.unsupported_markets_excluded} unsupported excluded`} />
      <MetricCard label="QwantEj Brier score" value={score(s.qwantej_brier_score)} note="Lower is better" />
      <MetricCard label="Market Brier score" value={score(s.market_brier_score)} note="Lower is better" />
      <MetricCard label="Better calibrated" value={betterModel} note={`QwantEj ${score(s.qwantej_calibration_error)} vs Market ${score(s.market_calibration_error)} calibration error`} tone={betterModel === 'QwantEj' ? 'text-emerald-700 font-mono tabular-nums' : 'warning'} />
    </div>
    {s.sample_size < 30 && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-base leading-relaxed text-amber-800">Small sample: only {s.sample_size} settled predictions in this scope. Treat bucket results as directional.</div>}
    <div className="grid gap-4">
      <ProbabilityBucketTable title="QwantEj model probability" subtitle="Bucketed by predicted win probability, 5pp bands" rows={data.qwantej_buckets} />
      <ProbabilityBucketTable title="Market implied probability" subtitle="Bucketed by 1/odds at pick time, 5pp bands" rows={data.market_buckets} />
    </div>
    <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="card-header"><div><span className="eyebrow">Where the two views agree or diverge</span><h2 className="section-title">QwantEj × Market combined matrix</h2></div><span className="section-subtitle">Every observed band pairing, sorted by probability band</span></div>
      <CombinedMatrixTable rows={data.combined_matrix} />
    </section>
    <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="card-header"><div><span className="eyebrow">Best-performing mixes</span><h2 className="section-title">Top combined bands by ROI</h2></div><span className="section-subtitle">Sample size ≥ 8, sorted by ROI</span></div>
      {data.best_combinations.length === 0 ? <AnalyticsEmpty title="No qualifying combinations yet" body="Combinations need at least 8 settled predictions to appear here." compact /> : <CombinedMatrixTable rows={data.best_combinations} />}
    </section>
    <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="card-header"><div><span className="eyebrow">Value-betting signal</span><h2 className="section-title">Performance by edge (QwantEj minus market)</h2></div><span className="section-subtitle">Positive edge should correlate with positive ROI if the model has real edge</span></div>
      <EdgeBucketTable rows={data.edge_buckets} />
    </section>
    <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="card-header"><div><span className="eyebrow">Is the pattern uniform or concentrated?</span><h2 className="section-title">By market type</h2></div><span className="section-subtitle">Same calibration and edge signal, split by market family</span></div>
      <MarketBreakdownTable rows={data.by_market} />
    </section>
    <p className="px-4 py-3 text-base leading-relaxed text-slate-600">{data.note}</p>
  </>
}

function ProbabilityBucketTable({ title, subtitle, rows }: { title: string; subtitle: string; rows: ProbabilityBucketRow[] }) {
  const { sorted, header } = useSortableRows(rows, { band: row => bandSortValue(row.band), n: row => row.sample_size, wins: row => row.wins, hit: row => row.hit_rate, avg: row => row.avg_probability, gap: row => row.calibration_gap, roi: row => row.roi })
  return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
    <div className="card-header"><h2 className="section-title">{title}</h2><span className="section-subtitle">{subtitle}</span></div>
    {rows.length === 0 ? <AnalyticsEmpty title="No settled bands" body="No settled predictions fall into a probability band yet." compact /> : <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70"><thead><tr>{header('band', 'Band')}{header('n', 'N')}{header('wins', 'Won / lost')}{header('hit', 'Hit rate')}{header('avg', 'Avg probability')}{header('gap', 'Calibration gap')}{header('roi', 'ROI')}</tr></thead><tbody>{sorted.map(row => <tr key={row.band}><td><strong>{row.band}%</strong></td><td>{row.sample_size}</td><td>{row.wins} / {row.losses}</td><td>{pct(row.hit_rate)}</td><td>{pct(row.avg_probability)}</td><td className={Math.abs(row.calibration_gap) <= 0.03 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{row.calibration_gap >= 0 ? '+' : ''}{(row.calibration_gap * 100).toFixed(1)}pp</td><td className={row.roi != null && row.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{row.roi == null ? '—' : pct(row.roi)}</td></tr>)}</tbody></table></div>}
  </section>
}

function CombinedMatrixTable({ rows }: { rows: CombinedMatrixRow[] }) {
  const { sorted, header } = useSortableRows(rows, { qwantej: row => bandSortValue(row.qwantej_band), market: row => bandSortValue(row.market_band), n: row => row.sample_size, wins: row => row.wins, hit: row => row.hit_rate, roi: row => row.roi })
  if (rows.length === 0) return <AnalyticsEmpty title="No combined bands yet" body="Combinations appear once both probability sources have settled outcomes." compact />
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70"><thead><tr>{header('qwantej', 'QwantEj band')}{header('market', 'Market band')}{header('n', 'N')}{header('wins', 'Won / lost')}{header('hit', 'Hit rate')}{header('roi', 'ROI')}</tr></thead><tbody>{sorted.map((row, index) => <tr key={`${row.qwantej_band}-${row.market_band}-${index}`}><td><strong>{row.qwantej_band}%</strong></td><td>{row.market_band}%</td><td>{row.sample_size}</td><td>{row.wins} / {row.losses}</td><td>{pct(row.hit_rate)}</td><td className={row.roi != null && row.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{row.roi == null ? '—' : pct(row.roi)}</td></tr>)}</tbody></table></div>
}

function MarketBreakdownTable({ rows }: { rows: MarketBreakdownRow[] }) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const { sorted, header } = useSortableRows(rows, { family: row => formatMarket(row.market_family), n: row => row.sample_size, wins: row => row.wins, hit: row => row.hit_rate, roi: row => row.roi, qwantejBrier: row => row.qwantej_brier_score, marketBrier: row => row.market_brier_score, qwantejError: row => row.qwantej_calibration_error, marketError: row => row.market_calibration_error })
  if (rows.length === 0) return <AnalyticsEmpty title="No market breakdown yet" body="Market families appear once predictions have settled outcomes." compact />
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70"><thead><tr>{header('family', 'Market family')}{header('n', 'N')}{header('wins', 'Won / lost')}{header('hit', 'Hit rate')}{header('roi', 'ROI')}{header('qwantejBrier', 'QwantEj Brier')}{header('marketBrier', 'Market Brier')}{header('qwantejError', 'QwantEj calib. error')}{header('marketError', 'Market calib. error')}<th scope="col"><span className="sr-only">Actions</span></th></tr></thead><tbody>{sorted.map(row => <Fragment key={row.market_family}>
    <tr><td><strong>{formatMarket(row.market_family)}</strong></td><td>{row.sample_size}</td><td>{row.wins} / {row.losses}</td><td>{pct(row.hit_rate)}</td><td className={row.roi != null && row.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{row.roi == null ? '—' : pct(row.roi)}</td><td>{score(row.qwantej_brier_score)}</td><td>{score(row.market_brier_score)}</td><td>{score(row.qwantej_calibration_error)}</td><td>{score(row.market_calibration_error)}</td><td><button type="button" className={analyticsButtonClass} onClick={() => setExpanded(current => current === row.market_family ? null : row.market_family)}>{expanded === row.market_family ? 'Hide edge' : 'Edge bands'}</button></td></tr>
    {expanded === row.market_family && <tr><td colSpan={10}><EdgeBucketTable rows={row.edge_buckets} /></td></tr>}
  </Fragment>)}</tbody></table></div>
}

function EdgeBucketTable({ rows }: { rows: EdgeBucketRow[] }) {
  const { sorted, header } = useSortableRows(rows, { band: row => bandSortValue(row.edge_band), n: row => row.sample_size, wins: row => row.wins, hit: row => row.hit_rate, roi: row => row.roi })
  if (rows.length === 0) return <AnalyticsEmpty title="No edge data yet" body="Edge bands appear once predictions have both a model and market probability." compact />
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70"><thead><tr>{header('band', 'Edge band')}{header('n', 'N')}{header('wins', 'Won / lost')}{header('hit', 'Hit rate')}{header('roi', 'ROI')}</tr></thead><tbody>{sorted.map(row => <tr key={row.edge_band}><td><strong>{row.edge_band}</strong></td><td>{row.sample_size}</td><td>{row.wins} / {row.losses}</td><td>{pct(row.hit_rate)}</td><td className={row.roi != null && row.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{row.roi == null ? '—' : pct(row.roi)}</td></tr>)}</tbody></table></div>
}

function DataFreshness({ run }: { run: PipelineRun | null }) {
  const cardClass = (tone: 'complete' | 'incomplete') => `grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 rounded-xl border px-4 py-3 text-sm leading-relaxed ${tone === 'complete' ? 'border-emerald-200 bg-emerald-50/50 text-emerald-900' : 'border-amber-200 bg-amber-50/50 text-amber-900'}`
  if (!run) return <div className={cardClass('incomplete')}>
    <span className="mt-1.5 h-2 w-2 rounded-full bg-slate-300" aria-hidden="true" />
    <div className="min-w-0"><strong className="block font-semibold">Pipeline freshness unavailable</strong><span className="block text-slate-600">Results may not reflect the latest completed run.</span></div>
  </div>
  const complete = ['completed', 'success', 'succeeded'].includes(run.status.toLowerCase())
  const when = run.completed_at ?? run.started_at
  return <div className={cardClass(complete ? 'complete' : 'incomplete')}>
    <span className={`mt-1.5 h-2 w-2 rounded-full ${complete ? 'bg-emerald-500' : 'bg-amber-500'}`} aria-hidden="true" />
    <div className="min-w-0">
      <strong className="block font-semibold">{complete ? 'Data current through completed pipeline' : 'Pipeline not yet complete'}</strong>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-600">
        <span>Target date <span className="font-mono tabular-nums">{run.target_date}</span></span>
        {when && <small>{complete ? 'Completed' : 'Started'} {new Date(when).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</small>}
        {run.current_stage && !complete && <small>Stage: {run.current_stage}</small>}
      </div>
    </div>
  </div>
}

function PickLedger() {
  const [data, setData] = useState<PickLedgerData | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [source, setSource] = useState<'all' | 'published' | 'strongest' | 'overlap'>('all')
  const [result, setResult] = useState('all')
  const [market, setMarket] = useState('all')
  const [competition, setCompetition] = useState('all')
  const [modelVersion, setModelVersion] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [stake, setStake] = useState('1')
  const [search, setSearch] = useState('')
  const [reliability, setReliability] = useState<ReliabilityRow[]>([])
  const requestSeq = useRef(0)
  // The reliability matrix has its own sequence so its request cannot cancel
  // an in-flight recommendation-picks response.
  const reliabilityRequestSeq = useRef(0)

  useEffect(() => {
    let active = true
    let lastRefreshAt = 0
    const refresh = () => {
      const requestId = ++requestSeq.current
      lastRefreshAt = Date.now()
      const params = new URLSearchParams({ stake: stake || '1', source, limit: '2000' })
      if (from) params.set('date_from', from)
      if (to) params.set('date_to', to)
      if (result !== 'all') params.set('result', result)
      if (market !== 'all') params.set('market', market)
      if (competition !== 'all') params.set('competition', competition)
      if (modelVersion !== 'all') params.set('model_version', modelVersion)
      fetch(`/api/v1/performance/recommendation-picks?${params}`)
        .then(response => response.ok ? response.json() : Promise.reject(new Error(`API ${response.status}`)))
        .then(value => { if (active && requestId === requestSeq.current) { setData(value); setFailed(false) } })
        .catch(() => { if (active && requestId === requestSeq.current) setFailed(true) })
        .finally(() => { if (active && requestId === requestSeq.current) setLoading(false) })
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRefreshAt > 30_000) refresh()
    }
    setLoading(true)
    refresh()
    const timer = window.setInterval(refreshWhenVisible, 60_000)
    window.addEventListener('focus', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [stake, source, result, market, competition, modelVersion, from, to])

  useEffect(() => {
    let active = true
    const requestId = ++reliabilityRequestSeq.current
    const params = new URLSearchParams()
    if (from) params.set('date_from', from)
    if (to) params.set('date_to', to)
    params.set('model_version', modelVersion)
    fetch(`/api/v1/performance/market-reliability?${params}`)
      .then(response => response.ok ? response.json() : [])
      .then(rows => { if (active && requestId === reliabilityRequestSeq.current) setReliability(rows) })
      .catch(() => { if (active && requestId === reliabilityRequestSeq.current) setReliability([]) })
    return () => { active = false }
  }, [from, to, modelVersion])

  if (loading && !data) return <AnalyticsSkeleton />
  if (failed && !data) return <div aria-live="polite"><AnalyticsEmpty title="Pick ledger unavailable" body="The recommendation ledger endpoint did not return data. No ledger snapshot is available." /></div>
  if (!data) return <AnalyticsEmpty title="No recommendation picks" body="Published and Strongest picks will appear after a completed model run." />

  const focused = data.metrics[source]
  const query = search.trim().toLowerCase()
  const visibleRows = query ? data.rows.filter(row => [row.home_team, row.away_team, row.competition, row.market, row.selection, ...row.sources].join(' ').toLowerCase().includes(query)) : data.rows
  const reconstructed = data.rows.filter(row => row.reconstructed).length
  const hasFilters = source !== 'all' || result !== 'all' || market !== 'all' || competition !== 'all' || modelVersion !== 'all' || from || to || search
  const reset = () => { setSource('all'); setResult('all'); setMarket('all'); setCompetition('all'); setModelVersion('all'); setFrom(''); setTo(''); setSearch('') }
  const stale = failed && data != null
  const status = stale
    ? 'Recommendation ledger refresh failed. Showing the last successful snapshot; settled results may be stale.'
    : loading ? 'Loading recommendation ledger…'
      : `Showing ${visibleRows.length} of ${data.total_rows} deduplicated picks · ${source === 'all' ? 'all sources' : source === 'overlap' ? 'Published + Strongest overlap' : source} · ${fmtUnits(data.stake)} flat stake.`

  return <>
    <p className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-base leading-relaxed text-slate-600" aria-live="polite">{status}</p>
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-base leading-relaxed text-sky-900"><strong>Deduplicated system picks</strong><span>Published recommendations and Strongest selections are merged once per date, match, market, and selected outcome. Flat-stake simulations never alter the immutable ticket ledger.</span><label className="flex items-center gap-2 text-sm font-semibold text-sky-900">Stake per pick <input className={`${analyticsInputClass} w-24`} type="number" min="0.01" step="0.01" value={stake} onChange={event => setStake(event.target.value)} /></label></div>
    <div className="pick-source-grid" aria-label="Recommendation source comparison">
      {([['all', 'All unique'], ['published', 'Published'], ['strongest', 'Strongest'], ['overlap', 'Published + Strongest']] as Array<[typeof source, string]>).map(([id, label]) => <button type="button" key={id} className={`pick-source-card min-h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700${source === id ? ' active' : ''}`} aria-pressed={source === id} onClick={() => setSource(id)}><span>{label}</span><strong>{data.metrics[id].unique_picks}</strong><small>{data.metrics[id].settled} settled · {pct(data.metrics[id].hit_rate)} hit · {pct(data.metrics[id].roi)} ROI</small></button>)}
    </div>
    <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3" role="group" aria-label="Pick ledger filters">
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">Source<select className={analyticsInputClass} value={source} onChange={event => setSource(event.target.value as typeof source)}><option value="all">All sources</option><option value="published">Published</option><option value="strongest">Strongest</option><option value="overlap">Published + Strongest</option></select></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">Result<select className={analyticsInputClass} value={result} onChange={event => setResult(event.target.value)}><option value="all">All results</option><option value="pending">Pending</option><option value="won">Won</option><option value="lost">Lost</option><option value="void">Void</option></select></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">From<input className={analyticsInputClass} type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">To<input className={analyticsInputClass} type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">Market<select className={analyticsInputClass} value={market} onChange={event => setMarket(event.target.value)}><option value="all">All markets</option>{data.filters.markets.map(value => <option key={value} value={value}>{formatMarket(value)}</option>)}</select></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">League<select className={analyticsInputClass} value={competition} onChange={event => setCompetition(event.target.value)}><option value="all">All leagues</option>{data.filters.competitions.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">Model<select className={analyticsInputClass} value={modelVersion} onChange={event => setModelVersion(event.target.value)}><option value="all">All models</option>{data.filters.model_versions.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">Find match<input className={analyticsInputClass} type="search" placeholder="Team or league" value={search} onChange={event => setSearch(event.target.value)} /></label>
      {hasFilters && <button type="button" className={analyticsButtonClass} onClick={reset}>Reset filters</button>}
    </div>
    <details className="rounded-xl border border-slate-200 bg-white overflow-hidden pick-roi-combinations">
      <summary className="section-header pick-roi-summary min-h-11 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"><div><span className="eyebrow">Same date range</span><h2 className="section-title">ROI by combination</h2></div><span className="section-subtitle pick-roi-toggle-label text-sm text-slate-600"><span className="pick-roi-label-closed">Updates every minute · click to view all combinations</span><span className="pick-roi-label-open">Updates every minute · click to collapse</span></span></summary>
      <p className="px-4 py-3 text-base leading-relaxed text-slate-600">Uses the selected dates and compares all source and result groups. Refreshes every minute and when you return to this tab; newly settled matches are included. ROI includes settled picks with frozen odds, and small samples are directional.</p>
      <PickRoiCombinationTable rows={data.roi_combinations ?? []} />
    </details>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <MetricCard label="Unique picks" value={focused.unique_picks.toString()} note={`${focused.settled} settled · ${focused.pending} pending`} />
      <MetricCard label="Settlement coverage" value={pct(focused.settlement_coverage)} note="Final results attached" />
      <MetricCard label="Won / lost / void" value={`${focused.wins} / ${focused.losses} / ${focused.voids}`} note={`${focused.priced_settled} priced outcomes`} />
      <MetricCard label="Hit rate" value={pct(focused.hit_rate)} note="Voids excluded" />
      <MetricCard label="Model P&L (units)" value={fmtUnitPnl(focused.profit_loss)} note={`${fmtUnits(focused.staked)} simulated stake`} tone={focused.profit_loss >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'} />
      <MetricCard label="ROI" value={pct(focused.roi)} note={focused.missing_odds ? `${focused.missing_odds} outcomes excluded: no frozen odds` : 'Frozen pick-time odds'} tone={(focused.roi ?? 0) >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'} />
    </div>
    {focused.priced_settled < 30 && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-base leading-relaxed text-amber-800">Small sample: only {focused.priced_settled} priced settled picks in this scope. Treat hit rate and ROI as directional evidence.</div>}
    {reconstructed > 0 && <div className="pick-backfill-note"><strong>{reconstructed} historical Strongest picks reconstructed</strong><span>Future lists are snapshotted immutably at model-run completion; reconstructed rows remain labelled in the table.</span></div>}
    <RecommendationPickTable rows={visibleRows} stake={data.stake} />
    <ReliabilityMatrix rows={reliability} />
  </>
}

export function todayInBlantyre() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Blantyre', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

function shiftIsoDate(value: string, days: number) {
  const [year, month, day] = value.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, month - 1, day + days))
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`
}

function dateAtBlantyreNoon(value: string) {
  return new Date(`${value}T12:00:00+02:00`)
}

export function emptyDayCopy(ungatedCount: number) {
  return ungatedCount > 0
    ? {
        title: `${ungatedCount} picks on this date, none in qualifying markets`,
        body: 'Today’s picks are in markets that have not cleared the 10% ROI rule. They are listed under today’s system picks below; the accumulator simulation keeps using only qualifying markets.',
      }
    : {
        title: 'No matches from qualifying markets on this date',
        body: 'The ledger markets meet the all-time thresholds, but none have a pick on the selected date.',
      }
}

export interface DailyRecommendationPicksState {
  daily: DailyUniquePicks | null
  ledgerSnapshot: DailyLedgerSnapshot | null
  loadedDate: string | null
  loading: boolean
  failed: boolean
  dateLabel: string
}

/**
 * Fetches the recommendation-picks payload for one date. Keeps the last
 * successful snapshot visible while a new date or refresh loads, so the
 * ledger views never flash empty between refetches.
 */
export function useDailyRecommendationPicks(date: string): DailyRecommendationPicksState {
  const [daily, setDaily] = useState<DailyUniquePicks | null>(null)
  const [ledgerSnapshot, setLedgerSnapshot] = useState<DailyLedgerSnapshot | null>(null)
  const [loadedDate, setLoadedDate] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const requestSeq = useRef(0)
  const dateLabel = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'full', timeZone: 'Africa/Blantyre',
  }).format(dateAtBlantyreNoon(date))

  useEffect(() => {
    let active = true
    let lastRefreshAt = 0
    const refresh = () => {
      const requestId = ++requestSeq.current
      lastRefreshAt = Date.now()
      const params = new URLSearchParams({ daily_date: date, source: 'all', limit: '2000' })
      fetch(`/api/v1/performance/recommendation-picks?${params}`)
        .then(response => response.ok ? response.json() : Promise.reject(new Error(`API ${response.status}`)))
        .then(value => { if (active && requestId === requestSeq.current) {
          setDaily(value.daily_unique ?? null)
          setLedgerSnapshot({ rows: value.rows ?? [], roi_combinations: value.roi_combinations ?? [], walk_forward: value.walk_forward ?? null })
          setLoadedDate(value.daily_unique?.date ?? date)
          setFailed(false)
        } })
        .catch(() => { if (active && requestId === requestSeq.current) setFailed(true) })
        .finally(() => { if (active && requestId === requestSeq.current) setLoading(false) })
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRefreshAt > 30_000) refresh()
    }
    // Keep the last successful snapshot visible while a new date or refresh loads.
    setLoading(true)
    refresh()
    const timer = window.setInterval(refreshWhenVisible, 60_000)
    window.addEventListener('focus', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [date])

  return { daily, ledgerSnapshot, loadedDate, loading, failed, dateLabel }
}

export interface DailyUniquePicksFetch { daily: DailyUniquePicks | null; loadedDate: string | null }

/**
 * One-shot fetch of the recommendation-picks payload for a date, for callers
 * that manage their own refresh loop (the Today page preloads the Published
 * picks tab alongside its other headline tabs). Returns null on any failure.
 */
export async function fetchDailyUniquePicks(date: string): Promise<DailyUniquePicksFetch | null> {
  try {
    const params = new URLSearchParams({ daily_date: date, source: 'all', limit: '2000' })
    const response = await fetch(`/api/v1/performance/recommendation-picks?${params}`)
    if (!response.ok) return null
    const value = await response.json()
    return { daily: value.daily_unique ?? null, loadedDate: value.daily_unique?.date ?? date }
  } catch {
    return null
  }
}

/** Shared date stepper for the daily ledger views (±2 day strip, calendar, arrows). */
export function DailyDateNav({ date, setDate, today }: { date: string; setDate: (value: string) => void; today: string }) {
  const focusClass = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700'
  const dateOptions = [-2, -1, 0, 1, 2].map(offset => shiftIsoDate(date, offset))
  return <div className="daily-date-nav" role="group" aria-label="Choose qualifying match date">
    <button type="button" className={`daily-date-arrow min-h-11 min-w-11 ${focusClass}`} aria-label="Previous day" onClick={() => setDate(shiftIsoDate(date, -1))}>‹</button>
    <div className="daily-date-strip">{dateOptions.map(option => {
      const optionDate = dateAtBlantyreNoon(option)
      const weekday = option === today ? 'Today' : new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'Africa/Blantyre' }).format(optionDate)
      const day = new Intl.DateTimeFormat(undefined, { day: '2-digit', timeZone: 'Africa/Blantyre' }).format(optionDate)
      return <button type="button" key={option} className={`daily-date-option min-h-11 ${focusClass}${option === date ? ' selected' : ''}`} aria-pressed={option === date} aria-label={new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'Africa/Blantyre' }).format(optionDate)} onClick={() => setDate(option)}><span>{weekday}</span><strong>{day}</strong></button>
    })}</div>
    {date !== today && <button type="button" className={`daily-date-today min-h-11 ${focusClass}`} aria-label="Go to today" onClick={() => setDate(today)}>Today</button>}
    <label className="daily-date-calendar" title="Choose date"><span aria-hidden="true">▦</span><input className={analyticsInputClass} type="date" aria-label="Choose date" value={date} onChange={event => event.target.value && setDate(event.target.value)} /></label>
    <button type="button" className={`daily-date-arrow min-h-11 min-w-11 ${focusClass}`} aria-label="Next day" onClick={() => setDate(shiftIsoDate(date, 1))}>›</button>
  </div>
}

function DailyQualifyingMatches() {
  const [date, setDate] = useState(todayInBlantyre)
  const today = todayInBlantyre()
  const { daily, ledgerSnapshot, loadedDate, loading, failed, dateLabel } = useDailyRecommendationPicks(date)
  const [flatStake, setFlatStake] = useState(1)
  const ungatedCount = daily?.ungated?.rows.length ?? 0
  const stale = failed && (daily != null || ledgerSnapshot != null)
  const snapshotIsOtherDate = daily != null && loadedDate != null && loadedDate !== date
  const status = stale && snapshotIsOtherDate
    ? `Ledger picks could not be refreshed. Showing the saved snapshot for ${loadedDate}, not ${date}.`
    : stale ? `Ledger picks could not be refreshed. Showing the last successful snapshot for ${dateLabel}.`
      : loading && snapshotIsOtherDate ? `Loading ledger picks for ${dateLabel}… The visible rows are the saved snapshot for ${loadedDate}.`
        : loading ? `Loading ledger picks and results for ${dateLabel}…`
          : failed ? `Ledger picks are unavailable for ${dateLabel}. No snapshot has loaded yet.`
            : `Ledger picks for ${dateLabel} are up to date.`
  return <div className="daily-qualifying-stack">
    <p className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-base leading-relaxed text-slate-600" aria-live="polite">{status}</p>
    <DailyAccumulatorSummary snapshot={ledgerSnapshot} stake={flatStake} onStakeChange={setFlatStake} throughDate={shiftIsoDate(today, -1)} loading={loading} failed={failed} stale={stale} />
    <section className="rounded-xl border border-slate-200 bg-white overflow-hidden daily-qualifying-card">
    <div className="section-header daily-qualifying-header"><div><span className="eyebrow">All Unique · all markets</span><h2 className="section-title">Ledger picks</h2></div>
      <DailyDateNav date={date} setDate={setDate} today={today} />
    </div>
    <span className="daily-selected-date text-base text-slate-600">{dateLabel}</span>
    {snapshotIsOtherDate && <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-base leading-relaxed text-amber-800" role="status">Showing the saved snapshot for {loadedDate}, not the selected date {date}.</p>}
    {loading && !daily ? <div className="daily-qualifying-status">Loading picks and results for {dateLabel}…</div>
        : failed && !daily ? <AnalyticsEmpty title="Ledger picks unavailable" body="Could not load All Unique picks for this date." compact />
        : daily && <>
          <div className={`daily-qualifying-status text-base leading-relaxed${daily.qualifies ? ' qualifies' : ''}`}>
            <strong>{daily.qualifies ? `${daily.qualifying_markets.length} markets meet the criteria` : 'No markets meet the criteria'}</strong>
            <span>All Unique Recommended Ledger since tracking began. Each market needs at least 5 unique picks and 10% ROI from priced, settled picks with frozen odds.</span>
          </div>
          {daily.qualifies && <div className="daily-market-qualification-list" aria-label="All-time qualifying market performance">
            {daily.qualifying_markets.map(({ market, metrics }) => <div key={market}>
              <strong>{formatMarket(market)}</strong>
              <span>{metrics.unique_picks} picks · {metrics.priced_settled} priced settled · {pct(metrics.roi)} ROI</span>
            </div>)}
          </div>}
          {daily.qualifies
            ? daily.rows.length > 0
              ? <><DailyQualifyingMatchTable rows={daily.rows} /><DailyAccumulatorPreview title="Ledger picks" rows={daily.rows} stake={flatStake} /></>
              : <AnalyticsEmpty {...emptyDayCopy(ungatedCount)} compact />
            : <p className="px-4 py-3 text-base leading-relaxed text-slate-600">Matches appear when a market meets both thresholds in the all-time All Unique Recommended Ledger. This is an empty result for the selected date, not a failed request.</p>}
        </>}
  </section>
  {daily && <UngatedDailyPicks daily={daily} />}
  <PublishedSimulationCard daily={daily} date={date} dateLabel={dateLabel} loading={loading} failed={failed} snapshotIsOtherDate={snapshotIsOtherDate} loadedDate={loadedDate} stake={flatStake} />
</div>
}

/**
 * The "Published · Market × Model · 5% simulation" card. Shared between the
 * daily ledger view and the standalone Published picks page; the standalone
 * page renders its own date navigation in the card header via `dateNav`.
 */
export function PublishedSimulationCard({ daily, date, dateLabel, loading, failed, snapshotIsOtherDate, loadedDate, stake, dateNav }: {
  daily: DailyUniquePicks | null
  date: string
  dateLabel: string
  loading: boolean
  failed: boolean
  snapshotIsOtherDate: boolean
  loadedDate: string | null
  stake: number
  dateNav?: ReactNode
}) {
  return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden daily-qualifying-card published-simulation-card" aria-labelledby="published-simulation-title">
    <div className="section-header daily-qualifying-header"><div><span className="eyebrow">Published · Market × Model · 5% simulation</span><h2 className="section-title" id="published-simulation-title">Published simulation picks</h2></div>{dateNav}</div>
    <span className="daily-selected-date text-base text-slate-600">For {dateLabel}</span>
    {snapshotIsOtherDate && <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-base leading-relaxed text-amber-800" role="status">Showing the Published simulation snapshot for {loadedDate}, not the selected date {date}.</p>}
    {loading && !daily ? <div className="daily-qualifying-status">Loading Published picks for {dateLabel}…</div>
      : failed && !daily ? <AnalyticsEmpty title="Published simulation unavailable" body="Could not load Published picks for this date." compact />
      : daily && <>
        <div className={`daily-qualifying-status text-base leading-relaxed${daily.published_simulation.qualifies ? ' qualifies' : ''}`}>
          <strong>{daily.published_simulation.qualifies ? `${daily.published_simulation.qualifying_combinations.length} Published combinations qualify` : 'No Published combinations meet the criteria'}</strong>
          <span>All-time Published Recommended Ledger. Each Market × Model combination needs at least 5 unique picks and 5% ROI from priced, settled picks with frozen odds.</span>
        </div>
        {daily.published_simulation.qualifies && <div className="daily-market-qualification-list" aria-label="All-time qualifying Published market and model performance">
          {daily.published_simulation.qualifying_combinations.map(({ market, model_version, metrics }) => <div key={`${market}-${model_version}`}>
            <strong>{formatMarket(market)} · Model {model_version}</strong>
            <span>{metrics.unique_picks} picks · {metrics.priced_settled} priced settled · {pct(metrics.roi)} ROI</span>
          </div>)}
        </div>}
        {daily.published_simulation.qualifies
          ? daily.published_simulation.rows.length > 0
            ? <><DailyQualifyingMatchTable rows={daily.published_simulation.rows} /><DailyAccumulatorPreview title="Published simulation" rows={daily.published_simulation.rows} stake={stake} /></>
            : <AnalyticsEmpty title="No Published picks from qualifying combinations on this date" body="The all-time combinations meet the simulation thresholds, but none have a Published pick on the selected date." compact />
          : <p className="px-4 py-3 text-base leading-relaxed text-slate-600">Published matches appear when a Market × Model combination meets both all-time thresholds. This is an empty result for the selected date, not a failed request.</p>}
      </>}
  </section>
}

function DailyQualifyingMatchTable({ rows }: { rows: RecommendationPick[] }) {
  const { sorted, header } = useSortableRows(rows, {
    kickoff: row => new Date(row.kickoff_at).getTime(),
    match: row => `${row.home_team} ${row.away_team} ${row.competition}`,
    market: row => `${formatMarket(row.market)} ${formatSelection(row.selection)}`,
    sources: row => row.sources.join(' + '),
    odds: row => row.odds,
    result: row => row.result,
    pnl: row => row.profit_loss,
  }, { key: 'kickoff', direction: 'asc' })
  if (sorted.length === 0) return <AnalyticsEmpty title="No qualifying matches" body="The daily pick and ROI criteria are met, but there are no match rows to display." compact />
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70 daily-qualifying-table"><thead><tr>{header('kickoff', 'Kickoff')}{header('match', 'Match')}{header('market', 'Market / pick')}{header('sources', 'Sources')}{header('odds', 'Odds', 'num-col')}{header('result', 'Result')}{header('pnl', 'P&L (units)', 'num-col')}</tr></thead><tbody>{sorted.map(row => <tr key={row.pick_id}><td>{new Date(row.kickoff_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Blantyre' })}</td><td><strong>{row.home_team} vs {row.away_team}</strong><small>{row.competition}</small></td><td><strong>{formatMarket(row.market)}</strong><small>{formatSelection(row.selection)}</small></td><td>{row.sources.map(item => item === 'published' ? 'Published' : 'Strongest').join(' + ')}</td><td className="num-col">{row.odds == null ? '—' : row.odds.toFixed(2)}</td><td><strong>{row.home_goals != null && row.away_goals != null ? `${row.home_goals}–${row.away_goals}` : '—'}</strong><small className={`selection-outcome ${row.result}`}>{formatResult(row.result)}</small></td><td className={`num-col ${row.profit_loss == null ? '' : row.profit_loss >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}`}>{row.profit_loss == null ? '—' : fmtUnitPnl(row.profit_loss)}</td></tr>)}</tbody></table></div>
}

const GATE_LABELS: Record<MarketGateStatus['status'], string> = {
  qualifying: 'Qualifies',
  decayed: 'Decayed',
  below_threshold: 'Below threshold',
}

function gateDetail(entry: MarketGateStatus | undefined): string {
  if (!entry) return 'No all-time record'
  const roi = entry.roi == null ? 'no priced picks' : `${pct(entry.roi)} ROI`
  const recent = entry.recent_roi == null ? '' : ` · recent ${entry.recent_picks}: ${pct(entry.recent_roi)}`
  return `${entry.unique_picks} picks · ${roi}${recent}`
}

export function UngatedDailyPicks({ daily }: { daily: DailyUniquePicks }) {
  const ungated = daily.ungated
  const rows = ungated?.rows ?? []
  const statusByMarket = new Map((ungated?.market_status ?? []).map(item => [item.market, item]))
  const gateOrder = (row: RecommendationPick) => {
    const status = statusByMarket.get(row.market)?.status ?? 'below_threshold'
    return status === 'qualifying' ? 0 : status === 'decayed' ? 1 : 2
  }
  const { sorted, header } = useSortableRows(rows, {
    kickoff: row => new Date(row.kickoff_at).getTime(),
    match: row => `${row.home_team} ${row.away_team} ${row.competition}`,
    market: row => `${formatMarket(row.market)} ${formatSelection(row.selection)}`,
    sources: row => row.sources.join(' + '),
    odds: row => row.odds,
    result: row => row.result,
    gate: gateOrder,
  }, { key: 'kickoff', direction: 'asc' })
  if (!ungated) return null
  const dateLabel = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'full', timeZone: 'Africa/Blantyre',
  }).format(dateAtBlantyreNoon(daily.date))
  return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden daily-qualifying-card ungated-picks-card" aria-labelledby="ungated-picks-title">
    <div className="section-header daily-qualifying-header">
      <div><span className="eyebrow">Ungated · context only</span><h2 className="section-title" id="ungated-picks-title">Today’s system picks · all markets</h2></div>
    </div>
    <span className="daily-selected-date text-base text-slate-600">{dateLabel}</span>
    <div className="daily-qualifying-status text-base leading-relaxed">
      <strong>{rows.length} {rows.length === 1 ? 'pick' : 'picks'} recorded for this date</strong>
      <span>Every pick the pipeline recorded, whatever its market. The badge shows whether that market clears the 5-pick / 10% rule behind the accumulator simulation above. This list never feeds that simulation, so showing it cannot change the simulation’s results.</span>
    </div>
    {rows.length === 0
      ? <AnalyticsEmpty title="No system picks for this date" body="Fixtures exist for this date, but the pipeline recorded no Published or Strongest pick yet." compact />
      : <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70 daily-qualifying-table"><thead><tr>{header('kickoff', 'Kickoff')}{header('match', 'Match')}{header('market', 'Market / pick')}{header('sources', 'Sources')}{header('odds', 'Odds', 'num-col')}{header('result', 'Result')}{header('gate', 'All-time gate')}</tr></thead><tbody>{sorted.map(row => {
        const entry = statusByMarket.get(row.market)
        const status = entry?.status ?? 'below_threshold'
        return <tr key={row.pick_id}>
          <td>{new Date(row.kickoff_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Blantyre' })}</td>
          <td><strong>{row.home_team} vs {row.away_team}</strong><small>{row.competition}</small></td>
          <td><strong>{formatMarket(row.market)}</strong><small>{formatSelection(row.selection)}</small></td>
          <td>{row.sources.map(item => item === 'published' ? 'Published' : 'Strongest').join(' + ')}</td>
          <td className="num-col">{row.odds == null ? '—' : row.odds.toFixed(2)}</td>
          <td><strong>{row.home_goals != null && row.away_goals != null ? `${row.home_goals}–${row.away_goals}` : '—'}</strong><small className={`selection-outcome ${row.result}`}>{formatResult(row.result)}</small></td>
          <td><span className={`daily-gate-badge ${status}`}>{GATE_LABELS[status]}</span><small>{gateDetail(entry)}</small></td>
        </tr>
      })}</tbody></table></div>}
  </section>
}

interface AccumulatorTotals { tickets: number; settled: number; won: number; lost: number; pending: number; hitRate: number | null; profitLoss: number; roi: number | null }

function summarizeAccumulators(rows: RecommendationPick[], stake: number, throughDate: string): AccumulatorTotals {
  const byDate = new Map<string, RecommendationPick[]>()
  for (const row of rows) {
    if (row.target_date < '2026-10-01' || row.target_date > throughDate) continue
    const bucket = byDate.get(row.target_date) ?? []
    bucket.push(row)
    byDate.set(row.target_date, bucket)
  }
  let settled = 0
  let won = 0
  let lost = 0
  let pending = 0
  let pricedSettled = 0
  let profitLoss = 0
  for (const picks of byDate.values()) {
    const hasLoss = picks.some(row => row.result === 'lost')
    const hasPending = picks.some(row => row.result === 'pending')
    const allVoid = picks.every(row => row.result === 'void')
    const status = hasLoss ? 'lost' : hasPending ? 'pending' : allVoid ? 'void' : 'won'
    if (status === 'pending') { pending += 1; continue }
    settled += 1
    if (status === 'won') won += 1
    if (status === 'lost') lost += 1
    const priced = picks.every(row => row.result === 'void' || (row.odds != null && row.odds > 1))
    if (!priced) continue
    const odds = picks.filter(row => row.result !== 'void').reduce((product, row) => product * (row.odds ?? 1), 1)
    pricedSettled += 1
    profitLoss += status === 'won' ? stake * (odds - 1) : status === 'lost' ? -stake : 0
  }
  return {
    tickets: byDate.size,
    settled,
    won,
    lost,
    pending,
    hitRate: settled ? won / settled : null,
    profitLoss,
    roi: pricedSettled && stake > 0 ? Math.round((profitLoss / (pricedSettled * stake)) * 10_000) / 10_000 : null,
  }
}

function DailyAccumulatorSummary({ snapshot, stake, onStakeChange, throughDate, loading, failed, stale }: {
  snapshot: DailyLedgerSnapshot | null
  stake: number
  onStakeChange: (value: number) => void
  throughDate: string
  loading: boolean
  failed: boolean
  stale: boolean
}) {
  const allUniqueMarkets = new Set(snapshot?.roi_combinations
    .filter(row => row.source === 'all' && row.unique_picks >= 5 && row.roi != null && row.roi >= 0.10)
    .map(row => row.market) ?? [])
  const publishedCombos = new Set(snapshot?.roi_combinations
    .filter(row => row.source === 'published' && row.unique_picks >= 5 && row.roi != null && row.roi >= 0.05)
    .map(row => `${row.market}\u0000${row.model_version}`) ?? [])
  const allUniqueRows = snapshot?.rows.filter(row => allUniqueMarkets.has(row.market)) ?? []
  const publishedRows = snapshot?.rows.filter(row => row.sources.includes('published') && row.model_versions.some(version => publishedCombos.has(`${row.market}\u0000${version}`))) ?? []
  const allUnique = summarizeAccumulators(allUniqueRows, stake, throughDate)
  const published = summarizeAccumulators(publishedRows, stake, throughDate)
  const walkForward = snapshot?.walk_forward ?? null
  const walkForwardAllUnique = summarizeAccumulators(walkForward?.all_unique.rows ?? [], stake, throughDate)
  const walkForwardPublished = summarizeAccumulators(walkForward?.published.rows ?? [], stake, throughDate)
  const walkForwardMarkets = walkForward?.all_unique.qualifying_markets ?? []
  const walkForwardCombos = walkForward?.published.qualifying_combinations ?? []
  const walkForwardMinPicks = walkForward?.thresholds.min_picks ?? 5
  const walkForwardAllUniquePct = Math.round((walkForward?.thresholds.all_unique_roi ?? 0.10) * 100)
  const walkForwardPublishedPct = Math.round((walkForward?.thresholds.published_roi ?? 0.05) * 100)
  const walkForwardMarketDetail = !walkForward
    ? 'Walk-forward data unavailable'
    : walkForwardMarkets.length
      ? `${walkForwardMarkets.length} ${walkForwardMarkets.length === 1 ? 'market' : 'markets'} qualified from earlier dates (min ${walkForwardMinPicks} picks, ROI ≥ ${walkForwardAllUniquePct}%)`
      : 'No market cleared the thresholds on earlier dates'
  const walkForwardComboDetail = !walkForward
    ? 'Walk-forward data unavailable'
    : walkForwardCombos.length
      ? `${walkForwardCombos.length} market × model ${walkForwardCombos.length === 1 ? 'combination' : 'combinations'} qualified from earlier dates (min ${walkForwardMinPicks} picks, ROI ≥ ${walkForwardPublishedPct}%)`
      : 'No market × model combination cleared the thresholds on earlier dates'
  const dateLabel = throughDate < '2026-10-01'
    ? 'No completed dates yet'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'Africa/Blantyre' }).format(dateAtBlantyreNoon(throughDate))
  const summaryRows = [
    { id: 'walk-forward-all-unique', label: 'Ledger picks — All Unique / 10% rule (walk-forward)', detail: walkForwardMarketDetail, totals: walkForwardAllUnique },
    { id: 'walk-forward-published', label: 'Published simulation — 5% rule (walk-forward)', detail: walkForwardComboDetail, totals: walkForwardPublished },
    { id: 'in-sample-all-unique', label: 'Ledger picks — All Unique / 10% rule (in-sample)', detail: 'Thresholds fitted on the full ledger, including this period', totals: allUnique },
    { id: 'in-sample-published', label: 'Published simulation — 5% rule (in-sample)', detail: 'Thresholds fitted on the full ledger, including this period', totals: published },
  ]
  const { sorted: sortedSummaries, header: summaryHeader } = useSortableRows(summaryRows, {
    label: row => row.label,
    settled: row => row.totals.settled,
    won: row => row.totals.won,
    lost: row => row.totals.lost,
    pending: row => row.totals.pending,
    hit: row => row.totals.hitRate,
    pnl: row => row.totals.profitLoss,
    roi: row => row.totals.roi,
  })

  return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden daily-acca-summary-card" aria-labelledby="daily-acca-summary-title">
    <div className="daily-acca-summary-header">
      <div><span className="eyebrow">Ledger picks + Published simulation · walk-forward vs in-sample</span><h2 className="section-title" id="daily-acca-summary-title">Accumulator performance</h2><p>October 1, 2026 through {dateLabel}</p></div>
      <label className="daily-acca-stake text-sm font-semibold text-slate-600">Flat stake per ticket
        <input className={`${analyticsInputClass} w-28`} type="number" min="0.01" step="any" value={stake} onChange={event => onStakeChange(Math.max(0, Number(event.target.value) || 0))} aria-label="Flat stake per accumulator ticket" />
      </label>
    </div>
    {stale && <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-base leading-relaxed text-amber-800" role="status">Accumulator results are from the last successful load and may not include the newest settlements.</p>}
    {loading && !snapshot
      ? <div className="daily-qualifying-status">Updating accumulator results...</div>
      : failed && !snapshot
        ? <AnalyticsEmpty title="Accumulator summary unavailable" body="Could not load the Recommended Ledger results." compact />
        : <div className="analytics-table-wrap daily-acca-summary-table-wrap"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70 daily-acca-summary-table"><thead><tr>{summaryHeader('label', 'Accumulator set')}{summaryHeader('settled', 'Settled tickets', 'num-col')}{summaryHeader('won', 'Won', 'num-col')}{summaryHeader('lost', 'Lost', 'num-col')}{summaryHeader('pending', 'Pending', 'num-col')}{summaryHeader('hit', 'Hit rate', 'num-col')}{summaryHeader('pnl', 'Settled P&L (units)', 'num-col')}{summaryHeader('roi', 'ROI', 'num-col')}</tr></thead><tbody>
          {sortedSummaries.map(row => <AccumulatorSummaryRow key={row.id} label={row.label} detail={row.detail} totals={row.totals} />)}
        </tbody></table></div>}
    <p className="daily-acca-summary-note text-base leading-relaxed text-slate-600">Walk-forward rows recompute the qualifying markets and combinations for each date using only picks strictly before that date, so a ticket cannot select its own winners. In-sample rows use thresholds fitted on the full ledger, including the period shown, and are kept for comparison. One flat stake per daily ticket. Hit rate is won / settled tickets; pending tickets are excluded from P&amp;L and ROI. P&amp;L and ROI use multiplied frozen pick odds; same-match combinations may receive a different bookmaker price.</p>
  </section>
}

function AccumulatorSummaryRow({ label, detail, totals }: { label: string; detail?: string; totals: AccumulatorTotals }) {
  const summaryPct = (value: number | null) => value == null ? '—' : `${(Math.round((value * 100 + 0.00000001) * 10) / 10).toFixed(1)}%`
  return <tr><td><strong>{label}</strong>{detail && <small>{detail}</small>}</td><td className="num-col">{totals.settled}</td><td className="num-col">{totals.won}</td><td className="num-col">{totals.lost}</td><td className="num-col">{totals.pending}</td><td className="num-col">{totals.hitRate == null ? '—' : summaryPct(totals.hitRate)}</td><td className={`num-col ${totals.profitLoss >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}`}>{fmtUnitPnl(totals.profitLoss)}</td><td className={`num-col ${totals.roi != null && totals.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}`}>{totals.roi == null ? '—' : summaryPct(totals.roi)}</td></tr>
}

function DailyAccumulatorPreview({ title, rows, stake }: { title: string; rows: RecommendationPick[]; stake: number }) {
  if (rows.length === 0) return null

  const fixtureCounts = new Map<number, number>()
  for (const row of rows) fixtureCounts.set(row.match_id, (fixtureCounts.get(row.match_id) ?? 0) + 1)
  const repeatedFixtures = [...fixtureCounts.values()].some(count => count > 1)
  const missingOdds = rows.some(row => row.odds == null || row.odds <= 1)
  const oddsRows = rows.filter(row => row.result !== 'void')
  const combinedOdds = oddsRows.reduce((product, row) => product * (row.odds ?? 1), 1)
  const hasPending = rows.some(row => row.result === 'pending')
  const hasLoss = rows.some(row => row.result === 'lost')
  const allVoid = rows.every(row => row.result === 'void')
  const status = hasLoss ? 'Lost' : hasPending ? 'Open' : allVoid ? 'Void' : 'Won'
  const canPrice = !repeatedFixtures && !missingOdds
  const amount = Number.isFinite(stake) && stake > 0 ? stake : 0
  const possibleReturn = canPrice ? amount * combinedOdds : null
  const settledReturn = status === 'Won' && canPrice
    ? amount * combinedOdds
    : status === 'Void' && canPrice ? amount : status === 'Lost' ? 0 : null
  const displayedReturn = status === 'Open' ? possibleReturn : settledReturn
  const net = displayedReturn == null ? null : displayedReturn - amount

  return <section className="daily-acca-preview" aria-label={`${title} accumulator preview`}>
    <div className="daily-acca-header">
      <div><span className="eyebrow">Model ticket · {rows.length} {rows.length === 1 ? 'leg' : 'legs'}</span><h3>{title} accumulator</h3></div>
      <span className={`daily-acca-status ${status.toLowerCase()}`}>{status}</span>
    </div>
    <div className="daily-acca-stake-display"><span>Flat stake per ticket</span><strong>{fmtUnits(stake)}</strong></div>
    {repeatedFixtures
      ? <p className="daily-acca-warning">This set has multiple picks from the same match. Choose one pick per match or enter a bookmaker’s same-match combined price before pricing this ticket.</p>
      : missingOdds
        ? <p className="daily-acca-warning">At least one leg has no frozen odds, so combined odds and returns are unavailable.</p>
        : <div className="daily-acca-metrics">
          <div><span>Combined odds</span><strong>{combinedOdds.toFixed(2)}</strong></div>
          <div><span>{status === 'Open' ? 'Potential return' : 'Ticket return'}</span><strong>{displayedReturn == null ? '—' : fmtUnits(displayedReturn)}</strong></div>
          <div><span>{status === 'Open' ? 'Potential P&L' : 'Ticket P&L'}</span><strong className={net == null ? '' : net >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{net == null ? '—' : fmtUnitPnl(net)}</strong></div>
        </div>}
    <details className="daily-acca-legs"><summary className="min-h-11 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700">Review ticket legs</summary><ul className="text-base text-slate-600">{rows.map(row => <li key={row.pick_id}>
      <span><strong>{row.home_team} vs {row.away_team}</strong><small>{formatMarket(row.market)} · {formatSelection(row.selection)}</small></span>
      <span>{row.odds == null ? 'Odds unavailable' : row.odds.toFixed(2)} · <span className={`selection-outcome ${row.result}`}>{formatResult(row.result)}</span></span>
    </li>)}</ul></details>
    <p className="daily-acca-note">Uses each pick’s frozen ledger odds. Model preview only — confirm the combined price with your bookmaker before staking.</p>
  </section>
}

function PickRoiCombinationTable({ rows }: { rows: PickRoiCombination[] }) {
  const rankedRows = rows
    .map(row => ({ row, sortValue: row.roi }))
    .sort((a, b) => compareSortValues(b.sortValue, a.sortValue))
    .map(({ row }, index) => ({ ...row, rank: index + 1 }))
  const { sorted, header } = useSortableRows(rankedRows, {
    rank: row => row.rank,
    source: row => row.source,
    market: row => formatMarket(row.market),
    model: row => row.model_version,
    picks: row => row.unique_picks,
    settled: row => row.priced_settled,
    roi: row => row.roi,
  }, { key: 'roi', direction: 'desc' })
  if (rows.length === 0) return <AnalyticsEmpty title="No ROI combinations yet" body="Priced settled picks will appear here for the selected dates." compact />
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70"><thead><tr>{header('rank', 'Rank')}{header('source', 'Source')}{header('market', 'Market')}{header('model', 'Model')}{header('picks', 'Picks', 'num-col')}{header('settled', 'Priced settled', 'num-col')}{header('roi', 'ROI', 'num-col')}</tr></thead><tbody>{sorted.map(row => <tr key={`${row.source}-${row.market}-${row.model_version}`}><td>{row.rank}</td><td>{row.source === 'all' ? 'All unique' : row.source === 'overlap' ? 'Published + Strongest' : row.source === 'published' ? 'Published' : 'Strongest'}</td><td><strong>{formatMarket(row.market)}</strong></td><td>{row.model_version}</td><td className="num-col">{row.unique_picks}</td><td className="num-col">{row.priced_settled}</td><td className={`num-col ${row.roi != null && row.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}`}>{row.roi == null ? '—' : pct(row.roi)}</td></tr>)}</tbody></table></div>
}

type PickSortKey = 'kickoff_at' | 'match' | 'market' | 'source' | 'q_score' | 'odds' | 'result' | 'profit_loss'

interface PickDateGroup { key: string; label: string; rows: RecommendationPick[]; metrics: PickMetric }
interface PickMonthGroup { key: string; label: string; rows: RecommendationPick[]; metrics: PickMetric; dates: PickDateGroup[] }
interface PickYearGroup { key: string; label: string; rows: RecommendationPick[]; metrics: PickMetric; months: PickMonthGroup[] }

function recommendationMetricsForRows(rows: RecommendationPick[], stake: number): PickMetric {
  const settled = rows.filter(row => row.result !== 'pending')
  const effective = settled.filter(row => row.result === 'won' || row.result === 'lost')
  const priced = effective.filter(row => row.odds != null && row.odds > 1)
  const wins = effective.filter(row => row.result === 'won').length
  const losses = effective.filter(row => row.result === 'lost').length
  const voids = settled.filter(row => row.result === 'void').length
  const staked = priced.length * stake
  const returned = priced.reduce((sum, row) => sum + (row.result === 'won' ? stake * (row.odds ?? 0) : 0), 0)
  const profitLoss = returned - staked
  return {
    unique_picks: rows.length,
    settled: settled.length,
    pending: rows.length - settled.length,
    wins,
    losses,
    voids,
    settlement_coverage: rows.length ? settled.length / rows.length : 0,
    hit_rate: effective.length ? wins / effective.length : null,
    priced_settled: priced.length,
    missing_odds: effective.length - priced.length,
    staked: Number(staked.toFixed(2)),
    returned: Number(returned.toFixed(2)),
    profit_loss: Number(profitLoss.toFixed(2)),
    roi: staked ? profitLoss / staked : null,
  }
}

function groupRecommendationPicks(rows: RecommendationPick[], stake: number): PickYearGroup[] {
  const years = new Map<string, RecommendationPick[]>()
  for (const row of rows) {
    const year = row.target_date.slice(0, 4)
    years.set(year, [...(years.get(year) ?? []), row])
  }
  return [...years.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([year, yearRows]) => {
    const months = new Map<string, RecommendationPick[]>()
    for (const row of yearRows) {
      const month = row.target_date.slice(0, 7)
      months.set(month, [...(months.get(month) ?? []), row])
    }
    const monthGroups = [...months.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([month, monthRows]) => {
      const dates = new Map<string, RecommendationPick[]>()
      for (const row of monthRows) dates.set(row.target_date, [...(dates.get(row.target_date) ?? []), row])
      const dateGroups = [...dates.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([date, dateRows]) => ({
        key: date,
        label: new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
        rows: dateRows,
        metrics: recommendationMetricsForRows(dateRows, stake),
      }))
      return {
        key: month,
        label: new Date(`${month}-01T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
        rows: monthRows,
        metrics: recommendationMetricsForRows(monthRows, stake),
        dates: dateGroups,
      }
    })
    return {
      key: year,
      label: year,
      rows: yearRows,
      metrics: recommendationMetricsForRows(yearRows, stake),
      months: monthGroups,
    }
  })
}

function PickPeriodSummary({ level, label, metrics }: { level: 'year' | 'month' | 'date'; label: string; metrics: PickMetric }) {
  const roiTone = metrics.roi == null ? '' : metrics.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'
  return <div className={`pick-period-summary ${level}`}>
    <div className="pick-period-title"><span>{level}</span><strong className={level === 'date' ? 'event-date' : undefined}>{label}</strong></div>
    <div className="pick-period-stats">
      <span><small>Picks</small><strong>{metrics.unique_picks}</strong></span>
      <span><small>Settled / coverage</small><strong>{metrics.settled} · {pct(metrics.settlement_coverage)}</strong></span>
      <span><small>Won / lost / void</small><strong>{metrics.wins} / {metrics.losses} / {metrics.voids}</strong></span>
      <span><small>Hit rate</small><strong>{pct(metrics.hit_rate)}</strong></span>
      <span><small>Model P&amp;L (units)</small><strong className={metrics.profit_loss >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{fmtUnitPnl(metrics.profit_loss)}</strong></span>
      <span><small>ROI</small><strong className={roiTone}>{pct(metrics.roi)}</strong></span>
    </div>
  </div>
}

function RecommendationPickTable({ rows, stake }: { rows: RecommendationPick[]; stake: number }) {
  const [sort, setSort] = useState<{ key: PickSortKey; direction: 'asc' | 'desc' }>({ key: 'kickoff_at', direction: 'desc' })
  const sortValue = (row: RecommendationPick, key: PickSortKey): string | number => {
    if (key === 'match') return `${row.home_team} ${row.away_team}`
    if (key === 'market') return `${row.market} ${row.selection}`
    if (key === 'source') return row.sources.join(' ')
    return row[key] ?? -Infinity
  }
  const sorted = [...rows].sort((a, b) => { const av = sortValue(a, sort.key), bv = sortValue(b, sort.key); const compared = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv)); return sort.direction === 'asc' ? compared : -compared })
  const grouped = groupRecommendationPicks(sorted, stake)
  const change = (key: PickSortKey) => setSort(current => ({ key, direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc' }))
  const heading = (key: PickSortKey, label: string) => <SortableTh label={label} direction={sort.key === key ? sort.direction : null} onSort={() => change(key)} />

  const table = (dateRows: RecommendationPick[]) => <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70 pick-ledger-table"><thead><tr>{heading('kickoff_at', 'Kickoff / model')}{heading('match', 'Match / league')}{heading('market', 'Market / selection')}{heading('source', 'Source')}{heading('q_score', 'Decision evidence')}{heading('result', 'Result')}{heading('profit_loss', 'P&L')}</tr></thead><tbody>{dateRows.map(row => <tr key={row.pick_id}><td><strong className="kickoff-time">{new Date(row.kickoff_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong><small>Model {row.model_versions.join(', ')}</small></td><td><strong>{row.home_team} <span className="match-vs">vs</span> {row.away_team}</strong><small>{row.competition}</small></td><td>{!selectionRepeatsMarket(row.market, row.selection) && <span className="market-chip">{formatMarket(row.market)}</span>}<strong>{formatSelection(row.selection)}</strong>{row.revised_pick && <span className="pick-flag revised">Selection revised · {row.revision_count}</span>}</td><td><div className="pick-source-badges">{row.sources.map(item => <span key={item} className={`pick-source-badge ${item}`}>{item === 'published' ? 'Published' : `Strongest${row.strongest_rank ? ` #${row.strongest_rank}` : ''}`}</span>)}</div>{row.published_tiers.length > 0 && <small className="pick-tier-badges">{row.published_tiers.map(type => <span key={type} className={ticketTierBadgeClass(type)}>{formatTicketType(type)}</span>)}</small>}{row.reconstructed && <span className="pick-flag reconstructed">Reconstructed</span>}</td><td><div className="pick-evidence"><GradeBadge grade={row.q_grade} /><strong>Q {row.q_score.toFixed(1)}</strong></div><small>{pct(row.model_probability)} probability · {row.edge == null ? 'No edge' : `${(row.edge * 100).toFixed(1)} pp edge`}</small><small>{row.model_spread == null ? 'Spread unavailable' : `${(row.model_spread * 100).toFixed(1)} pp spread`} · {row.odds ? `@ ${row.odds.toFixed(2)}` : 'Odds unavailable'}</small></td><td>{row.home_goals != null && row.away_goals != null ? <strong>{row.home_goals}–{row.away_goals}</strong> : <strong>—</strong>}<span className={`selection-outcome ${row.result}`}><strong>{formatResult(row.result)}</strong></span></td><td className={row.profit_loss == null ? '' : row.profit_loss >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}><strong>{row.profit_loss == null ? '—' : fmtUnitPnl(row.profit_loss)}</strong><small>{row.result === 'pending' ? 'Awaiting result' : 'Flat-stake result'}</small></td></tr>)}</tbody></table></div>

  return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden pick-ledger-table-card">
    <div className="card-header"><div><span className="eyebrow">Pick-level evidence</span><h2 className="section-title">Recommendation ledger</h2></div><span className="section-subtitle">Year → month → exact date · one deduplicated row per selection</span></div>
    {sorted.length === 0 ? <AnalyticsEmpty title="No picks match these filters" body="Reset the filters or choose another source." compact /> : <div className="pick-period-tree">
      {grouped.map(year => <details className="pick-period-group pick-year-group" key={year.key}>
        <summary className="min-h-11 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"><PickPeriodSummary level="year" label={year.label} metrics={year.metrics} /></summary>
        <div className="pick-year-body">{year.months.map(month => <details className="pick-period-group pick-month-group" key={month.key}>
          <summary className="min-h-11 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"><PickPeriodSummary level="month" label={month.label} metrics={month.metrics} /></summary>
          <div className="pick-month-body">{month.dates.map(date => <details className="pick-period-group pick-date-group" key={date.key}>
            <summary className="min-h-11 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"><PickPeriodSummary level="date" label={date.label} metrics={date.metrics} /></summary>
            {table(date.rows)}
          </details>)}</div>
        </details>)}</div>
      </details>)}
    </div>}
  </section>
}

const EVIDENCE_ORDER = ['directional', 'moderate', 'strong']

function ReliabilityMatrix({ rows }: { rows: ReliabilityRow[] }) {
  const { sorted, header } = useSortableRows(rows, { market: row => formatMarket(row.market), q: row => bandSortValue(row.q_band), spread: row => bandSortValue(row.spread_band), settled: row => row.settled, wins: row => row.wins, hit: row => row.hit_rate, roi: row => row.roi, evidence: row => EVIDENCE_ORDER.indexOf(row.confidence.toLowerCase()) }, { key: 'roi', direction: 'desc' })
  return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden reliability-card"><div className="card-header"><div><span className="eyebrow">Historical evidence</span><h2 className="section-title">Market Reliability Matrix</h2></div><span className="section-subtitle">Published picks · Market × Q-score × model spread</span></div>{sorted.length === 0 ? <AnalyticsEmpty title="No settled matrix data" body="The matrix appears after published selections have been settled." compact /> : <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70 reliability-table"><thead><tr>{header('market', 'Market')}{header('q', 'Q band')}{header('spread', 'Spread')}{header('settled', 'Settled')}{header('wins', 'Won / lost')}{header('hit', 'Hit rate')}{header('roi', 'ROI')}{header('evidence', 'Evidence')}</tr></thead><tbody>{sorted.map((row, index) => <tr key={`${row.market}-${row.q_band}-${row.spread_band}-${index}`}><td><strong>{formatMarket(row.market)}</strong></td><td>{row.q_band}</td><td>{row.spread_band}</td><td>{row.settled}</td><td>{row.wins} / {row.losses}</td><td>{row.hit_rate == null ? '—' : pct(row.hit_rate)}</td><td className={row.roi != null && row.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{row.roi == null ? '—' : pct(row.roi)}</td><td><span className={`evidence-pill ${row.confidence.toLowerCase()}`}>{row.confidence}</span></td></tr>)}</tbody></table></div>}<p className="px-4 py-3 text-base leading-relaxed text-slate-600">Published-pick evidence only. Use it as historical context, not a guarantee. Prefer positive ROI cells with adequate sample size and low model spread; treat small samples as directional.</p></section>
}

function SortableIndividualTable({ title, rows, market = false }: { title: string; rows: IndividualRow[]; market?: boolean }) {
  const { sorted, header } = useSortableRows(rows, { label: row => market ? formatMarket(row.label) : row.label, settled: row => row.settled, wins: row => row.wins, staked: row => row.staked, pnl: row => row.pnl, roi: row => row.roi }, { key: 'label', direction: 'desc' })
  return <section className="rounded-xl border border-slate-200 bg-white overflow-hidden journal-table-card"><div className="card-header"><h2 className="section-title">{title}</h2></div><div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] border-collapse text-left text-sm [&_thead]:border-b [&_thead]:border-slate-200 [&_thead]:bg-slate-50 [&_thead]:text-sm [&_thead]:text-slate-600 [&_th]:px-3 [&_th]:py-3 [&_th]:font-semibold [&_tbody]:divide-y [&_tbody]:divide-slate-100 [&_td]:px-3 [&_td]:py-3 [&_tbody_tr:hover]:bg-slate-50/70"><thead><tr>{header('label', market ? 'Market' : 'Period')}{header('settled', 'Selections')}{header('wins', 'Won / lost')}{header('staked', 'Staked')}{header('pnl', 'P&L (units)')}{header('roi', 'ROI')}</tr></thead><tbody>{sorted.map(r => <tr key={r.label}><td><strong>{market ? formatMarket(r.label) : r.label}</strong></td><td>{r.settled}</td><td>{r.wins} / {r.losses}</td><td>{fmtUnits(r.staked)}</td><td className={r.pnl >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{fmtUnitPnl(r.pnl)}</td><td className={r.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{pct(r.roi)}</td></tr>)}</tbody></table></div></section>
}

function ResearchPerformance({ data }: { data: ResearchSummary | null }) {
  if (!data) return <AnalyticsEmpty title="No performance response" body="The settlement performance endpoint did not return data." />
  const hasSettled = data.settled_tickets > 0
  const coverage = data.published_tickets ? data.settled_tickets / data.published_tickets : 0
  const [ciLow, ciHigh] = data.hit_rate_confidence_interval_95
  const portfolioRows = data.by_ticket_type
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/50 px-4 py-3 text-sm text-slate-600"><div><span className={`h-2 w-2 rounded-full ${hasSettled ? 'bg-emerald-500' : 'bg-slate-300'}`} /><strong>{hasSettled ? 'Settlement evidence available' : 'Model evidence accumulating'}</strong></div><span>Model {data.current_model_version} · {data.settled_tickets} of {data.published_tickets} tickets settled · {pct(coverage)} coverage</span></div>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <MetricCard label="Model P&L (units)" value={fmtUnitPnl(data.profit_loss)} note={`${fmtUnits(data.stake)} staked`} tone={data.profit_loss >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'} />
      <MetricCard label="ROI / yield" value={pct(data.roi)} note="Settled stakes only" tone={data.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'} />
      <MetricCard label="Hit rate" value={pct(data.hit_rate)} note={`95% CI ${pct(ciLow)}–${pct(ciHigh)}`} />
      <MetricCard label="Max drawdown" value={fmtUnits(data.max_drawdown_units)} note="Peak-to-trough units" tone="warning" />
      <MetricCard label="Brier score" value={score(data.brier_score)} note="Lower is better" />
      <MetricCard label="Calibration error" value={score(data.calibration_error)} note={`${data.selection_sample_size} settled selections`} />
    </div>
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(280px,.85fr)]">
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="card-header"><div><span className="eyebrow">Model record · flat 1-unit</span><h2 className="section-title">By ticket type</h2></div><span className="section-subtitle">Published ticket tiers only</span></div>
        {portfolioRows.length === 0 ? <AnalyticsEmpty title="No settled ticket cohorts yet" body="Breakdowns appear after result ingestion." compact /> : <div className="divide-y divide-slate-100">{portfolioRows.map(row => <div className={`grid gap-3 px-4 py-3 text-sm sm:grid-cols-4 sm:items-center ${row.observation_only ? 'opacity-70' : ''}`} key={row.ticket_type}><div><span className={ticketTierBadgeClass(row.ticket_type)}>{row.ticket_type === 'my_accumulators' ? 'My Accumulators' : formatTicketType(row.ticket_type)}</span><small>{row.wins}/{row.tickets} won{row.observation_only ? ' · observation only' : ''}</small></div><div><span>Hit rate</span><strong>{pct(row.hit_rate)}</strong></div><div><span>ROI</span><strong className={row.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{pct(row.roi)}</strong></div><div><span>Model P&amp;L (units)</span><strong className={row.profit_loss >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{fmtUnitPnl(row.profit_loss)}</strong></div></div>)}</div>}
        {portfolioRows.some(row => row.observation_only) && <p className="px-4 py-3 text-base leading-relaxed text-slate-600">Balanced is an administrator-only observation cohort. It is generated and settled for monitoring, but its rows are excluded from the headline P&amp;L, ROI, hit rate, drawdown and calibration totals above until it is restored.</p>}
        <p className="px-4 py-3 text-base leading-relaxed text-slate-600">Bets you record yourself are kept separately from this published-ticket record.</p>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden methodology-card">
        <div className="card-header"><div><span className="eyebrow">Interpretation</span><h2 className="section-title">Evidence quality</h2></div></div>
        <EvidenceRow label="Settlement coverage" value={pct(coverage)} detail="Published tickets with an immutable result." />
        <EvidenceRow label="Calibration sample" value={data.selection_sample_size.toString()} detail="Settled selections used for scoring." />
        <EvidenceRow label="Uncertainty" value={`${pct(ciLow)}–${pct(ciHigh)}`} detail="95% Wilson interval around hit rate." />
        <p className="text-base leading-relaxed text-slate-600">Small samples can make ROI and hit rate look unusually strong or weak. Read confidence and drawdown alongside headline returns.</p>
      </section>
    </div>
  </>
}

function BacktestPanel({ currentModelVersion }: { currentModelVersion: string }) {
  const [form, setForm] = useState(() => initialBacktestDates(currentModelVersion))
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<BacktestResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  async function runBacktest(event: React.FormEvent) {
    event.preventDefault(); setRunning(true); setError(null); setResult(null)
    try {
      const response = await fetch('/api/v1/backtests/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...form, simulations: Number(form.simulations) }) })
      if (!response.ok) throw new Error(response.status === 401 ? 'Administrator access is required to run backtests.' : `Backtest failed (${response.status}).`)
      setResult(await response.json())
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Backtest failed.') } finally { setRunning(false) }
  }
  return <>
    <section className="backtest-console analytics-card">
      <div><span className="eyebrow">Strict validation gate</span><h2 className="text-lg font-semibold text-slate-900">Closing-odds backtest</h2><p className="text-base leading-relaxed text-slate-600">No-lookahead checks, 5% slippage, quarter-Kelly sizing capped at 2%, walk-forward folds, and Monte Carlo resampling.</p></div>
      <form onSubmit={runBacktest}>
        <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">From<input className={analyticsInputClass} type="date" required value={form.period_start} onChange={e => setForm(f => ({ ...f, period_start: e.target.value }))} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">To<input className={analyticsInputClass} type="date" required value={form.period_end} onChange={e => setForm(f => ({ ...f, period_end: e.target.value }))} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">Model<input className={analyticsInputClass} required value={form.model_version} onChange={e => setForm(f => ({ ...f, model_version: e.target.value }))} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-slate-600">Simulations<select className={analyticsInputClass} value={form.simulations} onChange={e => setForm(f => ({ ...f, simulations: e.target.value }))}><option value="10000">10,000</option><option value="25000">25,000</option><option value="50000">50,000</option></select></label>
        <button type="submit" className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700" disabled={running}>{running ? 'Running validation…' : 'Run backtest'}</button>
      </form>
    </section>
    <div className="sr-only" aria-live="polite">{running ? 'Running closing-odds backtest.' : error ? `Backtest failed: ${error}` : result ? 'Backtest report ready.' : ''}</div>
    {error && <div className="error-bar backtest-error" role="alert"><div><strong>Validation could not complete</strong><span>{error}</span></div></div>}
    {result ? <BacktestReport result={result} /> : !error && <div className="flex flex-wrap gap-2 text-sm text-slate-600"><span>✓ Closing odds only</span><span>✓ Leakage rejection</span><span>✓ Walk-forward</span><span>✓ Monte Carlo interval</span></div>}
  </>
}

function BacktestReport({ result }: { result: BacktestResult }) {
  const metrics = result.metrics, monte = metrics.monte_carlo
  return <div className="backtest-report">
    <div className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm ${result.leakage_checks_passed ? 'border-emerald-200 bg-emerald-50/50 text-slate-600' : 'border-red-200 bg-red-50 text-red-700'}`}><div><span className={`h-2 w-2 rounded-full ${result.leakage_checks_passed ? 'bg-emerald-500' : 'bg-red-500'}`} /><strong>{result.leakage_checks_passed ? 'No-lookahead gate passed' : 'Leakage gate failed'}</strong></div><span>Run #{result.backtest_run_id} · {result.status}</span></div>
    {result.error_details && <AnalyticsEmpty title="Validation note" body={result.error_details} compact />}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <MetricCard label="Eligible selections" value={metrics.sample_size.toString()} note={`${metrics.candidate_rows} candidates`} />
       <MetricCard label="Backtest ROI" value={pct(metrics.roi)} note={`${fmtUnits(metrics.ending_bankroll)} ending bankroll`} tone={metrics.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'} />
      <MetricCard label="Hit rate" value={pct(metrics.hit_rate)} note={`95% CI ${pct(metrics.hit_rate_confidence_interval_95[0])}–${pct(metrics.hit_rate_confidence_interval_95[1])}`} />
      <MetricCard label="Max drawdown" value={fmtUnits(metrics.max_drawdown)} note="100-unit starting bankroll" tone="warning" />
      <MetricCard label="Brier score" value={score(metrics.brier_score)} note="Probability accuracy" />
      <MetricCard label="Calibration error" value={score(metrics.calibration_error)} note={`${metrics.missing_closing_odds_rows} missing price rows`} />
    </div>
    <section className="rounded-xl border border-slate-200 bg-white overflow-hidden monte-card"><div className="card-header"><div><span className="eyebrow">Distribution, not point estimate</span><h2 className="section-title">Monte Carlo ROI range</h2></div><span className="section-subtitle">{monte.simulations.toLocaleString()} simulations</span></div><div className="monte-range"><div><span>5th percentile</span><strong>{pct(monte.roi_p05)}</strong></div><div className="median"><span>Median</span><strong>{pct(monte.roi_median)}</strong></div><div><span>95th percentile</span><strong>{pct(monte.roi_p95)}</strong></div><div><span>Positive ROI chance</span><strong>{pct(monte.probability_positive_roi)}</strong></div></div></section>
    {metrics.by_market.length > 0 && <section className="rounded-xl border border-slate-200 bg-white overflow-hidden"><div className="card-header"><h2 className="section-title">Performance by market</h2><span className="section-subtitle">Closing-odds sample</span></div><div className="divide-y divide-slate-100">{metrics.by_market.map(row => <div className="cohort-row market" key={row.market}><div><strong>{formatMarket(row.market)}</strong><small>{row.sample_size} selections</small></div><div><span>Hit rate</span><strong>{pct(row.hit_rate)}</strong></div><div><span>ROI</span><strong className={row.roi >= 0 ? 'text-emerald-700 font-mono tabular-nums' : 'text-red-600 font-mono tabular-nums'}>{pct(row.roi)}</strong></div></div>)}</div></section>}
  </div>
}

function MetricCard({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: 'text-emerald-700 font-mono tabular-nums' | 'text-red-600 font-mono tabular-nums' | 'warning' | string }) {
  const toneClass = tone === 'text-emerald-700 font-mono tabular-nums' || tone === 'text-emerald-700 font-mono tabular-nums' ? 'text-emerald-700' : tone === 'text-red-600 font-mono tabular-nums' || tone === 'text-red-600 font-mono tabular-nums' ? 'text-red-600' : tone === 'warning' ? 'text-amber-700' : 'text-slate-900'
  const borderClass = tone === 'warning' ? 'border-l-4 border-l-amber-400' : ''
  return <div className={`metric-card rounded-xl border border-slate-200 bg-white ${borderClass}`}><div className="kpi-label">{label}</div><div className={`kpi-value font-mono font-bold tabular-nums ${toneClass}`}>{value}</div>{note && <div className="kpi-note">{note}</div>}</div>
}
function EvidenceRow({ label, value, detail }: { label: string; value: string; detail: string }) { return <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-3 last:border-0"><div><strong className="block text-sm font-semibold text-slate-900">{label}</strong><span className="section-subtitle">{detail}</span></div><b className="font-mono text-sm font-bold tabular-nums text-slate-900">{value}</b></div> }
function AnalyticsEmpty({ title, body, compact = false }: { title: string; body: string; compact?: boolean }) { return <div className={`rounded-xl border border-slate-200 bg-white text-center ${compact ? 'px-4 py-6' : 'px-6 py-10 sm:px-8 sm:py-12'} space-y-2`}><strong className="block text-base font-semibold text-slate-900">{title}</strong><span className="block text-base leading-relaxed text-slate-600">{body}</span></div> }
function AnalyticsSkeleton() { return <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" aria-busy="true" aria-label="Loading analytics">{Array.from({ length: 6 }, (_, index) => <div className="rounded-xl border border-slate-200 bg-white px-4 py-4 animate-pulse" key={index}><div className="h-2 w-16 rounded bg-slate-200" /><div className="mt-3 h-6 w-24 rounded bg-slate-200" /></div>)}</div> }
