export interface MarketCatalogEntry {
  legacy_key: string
  selection_id: string
  family: string
  display_name: string
  scored: boolean
  qualification_mode: 'market_specific_provisional' | 'generic_recommendation_only' | 'settlement_only'
  qualification_policy_id: string | null
}

export interface MarketCatalogResponse {
  catalog_version: string
  markets: MarketCatalogEntry[]
}

let marketCatalogByLegacyKey = new Map<string, MarketCatalogEntry>()

function normalizeMarketKey(value: string): string {
  return value.trim().toLowerCase().replace(/\./g, '_')
}

export function installMarketCatalog(markets: MarketCatalogEntry[]): void {
  const next = new Map<string, MarketCatalogEntry>()
  for (const market of markets) {
    if (!market.legacy_key || !market.display_name) continue
    next.set(normalizeMarketKey(market.legacy_key), market)
  }
  if (next.size > 0) marketCatalogByLegacyKey = next
}

function catalogEntry(value: string): MarketCatalogEntry | undefined {
  return marketCatalogByLegacyKey.get(normalizeMarketKey(value))
}

export async function fetchMarketCatalog(): Promise<MarketCatalogResponse> {
  const response = await fetch('/api/v1/markets/catalog')
  if (!response.ok) throw new Error(`API error ${response.status}`)
  return response.json()
}

async function authErrorMessage(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => ({}))
  return typeof body?.detail === 'string' ? body.detail : fallback
}

export async function requestPasswordReset(email: string): Promise<void> {
  const response = await fetch('/api/v1/auth/password-reset/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  })
  if (!response.ok) throw new Error(await authErrorMessage(response, 'Unable to request a password reset'))
}

export async function confirmPasswordReset(token: string, password: string): Promise<void> {
  const response = await fetch('/api/v1/auth/password-reset/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, password }),
  })
  if (!response.ok) throw new Error(await authErrorMessage(response, 'Unable to reset the password'))
}

export async function confirmEmailVerification(token: string): Promise<void> {
  const response = await fetch('/api/v1/auth/email-verification/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  if (!response.ok) throw new Error(await authErrorMessage(response, 'Unable to verify the email address'))
}

export async function requestEmailVerification(): Promise<void> {
  const response = await fetch('/api/v1/auth/email-verification/request', { method: 'POST' })
  if (!response.ok) throw new Error(await authErrorMessage(response, 'Unable to send a verification email'))
}

export interface Leg {
  selection_id: number
  prediction_id: number
  match_id: number
  home_team: string
  away_team: string
  competition: string
  kickoff_at: string
  match_status?: string
  home_goals?: number | null
  away_goals?: number | null
  market: string
  selection: string
  model_probability: number | null
  model_agreement?: number | null
  best_odds: number | null
  q_score: number | null
  q_grade: string | null
  edge: number | null
  expected_value: number | null
  source_odds_at: string | null
  result: string
  /** Provenance of an automated merge leg; absent on published tiers. */
  source_ticket_type?: string | null
  source_conflict?: boolean
  /** The day's Published simulation also selected this match. */
  also_published?: boolean
  live_phase?: string | null
  elapsed_minutes?: number | null
  selection_settled_at?: string | null
  locked_fields?: string[]
}

export interface Ticket {
  ticket_id: number
  ticket_type: string
  name: string
  status: string
  version: number
  legs: Leg[]
  combined_odds: number | null
  combined_probability: number | null
  adjusted_probability: number | null
  correlation_penalty: number | null
  expected_value: number | null
  risk_score: number | null
  confidence_score: number | null
  avg_q_score: number | null
  avg_edge: number | null
  model_version: string
  published_at: string
  publication_timing?: 'pre_kickoff' | 'post_kickoff' | 'unknown'
  publication_hash: string
  relaxed_tier: boolean
  relaxation_level: number
  /** >0 when a thin day's ticket includes fixtures up to this many days later. */
  horizon_days?: number
  /** 'market': priced at the bookmaker's fair (de-vigged) odds, no value claimed. */
  pricing?: 'market' | 'model'
  internal_only: boolean
  result: string | null
  profit_loss: number | null
  settled_at?: string | null
  settlement_source?: string | null
  settlement_version?: number | null
  locked_fields?: string[]
}

export interface DailyTickets {
  target_date: string
  qualified_pool: number
  horizon_pool?: number
  effective_candidate_pool?: number
  horizon_dates?: string[]
  relaxed_ticket_types?: Record<string, number>
  horizon_ticket_types?: Record<string, number>
  generation_id: number | null
  generation_status: string | null
  generated_ticket_count: number
  missing_public_ticket_types: string[]
  observation_only_ticket_types?: string[]
  pricing?: 'market' | 'model'
  pipeline_run_id: number | null
  pipeline_status: string | null
  pipeline_current_stage: string | null
  pipeline_trigger_source: string | null
  pipeline_started_at: string | null
  pipeline_completed_at: string | null
  pipeline_error: string | null
  conservative: Ticket | null
  balanced: Ticket | null
  high_odds: Ticket | null
  aggregated?: AggregatedTicket | null
  superseded_versions: TicketHistoryItem[]
}

export interface AggregatedLeg {
  position: number
  prediction_id: number
  match_id: number
  home_team: string
  away_team: string
  competition: string
  kickoff_at: string
  market: string
  selection: string
  odds_snapshot: number
  result: string
  source_ticket_type: string | null
  source_conflict: boolean
  /** True when this match was also one of the day's Published simulation picks. */
  also_published?: boolean
}

/** Automated Aggregated ticket: distinct matches from Conservative, Balanced
 *  and the day's published simulation picks, the latter being admin-only. */
export interface AggregatedTicket {
  accumulator_id: number
  name: string
  target_date: string
  status: string
  stake?: number | null
  combined_odds: number
  combined_probability?: number | null
  adjusted_probability?: number | null
  correlation_penalty?: number | null
  expected_value?: number | null
  leg_count: number
  ledger_pick_legs: number
  source_ticket_snapshots: Record<string, { ticket_id?: number; ticket_type?: string; version?: number; publication_hash?: string }>
  legs: AggregatedLeg[]
}

export interface TicketHistoryItem {
  ticket_id: number
  target_date: string
  ticket_type: string
  name: string
  status: string
  version: number
  leg_count: number
  combined_odds: number
  adjusted_probability: number
  risk_score: number
  avg_q_score: number
  model_version: string
  published_at: string
  publication_timing?: 'pre_kickoff' | 'post_kickoff' | 'unknown'
  pricing?: 'market' | 'model'
  publication_hash: string
  relaxed_tier: boolean
  internal_only: boolean
  result: string | null
  stake: number | null
  return_amount: number | null
  profit_loss: number | null
  settled_at: string | null
}

export async function fetchTicketHistory(
  includeSuperseded = false,
  includeInternal = false,
): Promise<TicketHistoryItem[]> {
  const params = new URLSearchParams({
    limit: '200',
    include_superseded: String(includeSuperseded),
    include_internal: String(includeInternal),
  })
  const res = await fetch(`/api/v1/tickets/history?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function fetchTicket(ticketId: number): Promise<Ticket> {
  const res = await fetch(`/api/v1/tickets/${ticketId}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function fetchDailyTickets(
  date: string,
): Promise<DailyTickets> {
  const params = new URLSearchParams({ date })
  const res = await fetch(`/api/v1/tickets/daily?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export interface Over45Qualification {
  policy_version: string
  status: 'QUALIFY' | 'REJECT'
  provisional: boolean
  grade: string | null
  probability: number | null
  calibrated: boolean
  expected_value: number | null
  fair_odds: number | null
  sample_sizes: { home?: number; away?: number }
  checks: { key: string; value: number | null; threshold: number; status: string; required: boolean }[]
  reasons: string[]
  warnings?: string[]
  shared_distribution?: TotalGoalsBaseline | null
  shared_goals_forecast?: TotalGoalsBaseline | null
  probability_source?: string
}

export interface TotalGoalsBaseline {
  schema_version?: string
  forecast_id?: string
  match_id?: number
  model_run_id?: number | null
  model_version?: string
  created_at?: string
  source: string
  calibrated: boolean
  home_projected_goals: number
  away_projected_goals: number
  combined_projected_goals: number
  raw_home_projected_goals?: number | null
  raw_away_projected_goals?: number | null
  raw_combined_projected_goals?: number | null
  markets: Record<'over_1.5' | 'over_2.5' | 'over_3.5' | 'over_4.5' | 'under_0.5' | 'under_1.5' | 'under_2.5' | 'under_3.5', number>
  probability_checks?: { over_under_complements?: boolean; over_probabilities_monotone?: boolean; under_probabilities_monotone?: boolean }
  calibration?: { status: string; profile_id: number | string | null; method?: string; scale?: number; checks: Record<string, boolean>; validation_metrics?: Record<string, unknown> }
}

export interface OverGoalsQualification {
  policy_version: string
  status: 'QUALIFY' | 'REJECT'
  provisional: boolean
  grade: string | null
  selection_pool: 'primary' | 'conditional' | 'excluded'
  probability: number | null
  calibrated: boolean
  expected_value: number | null
  fair_odds: number | null
  preferred_projection: boolean
  sample_sizes: { home?: number; away?: number }
  checks: { key: string; value: number | null; threshold: number | null; status: string; required: boolean; direction?: 'min' | 'max' }[]
  reasons: string[]
  warnings: string[]
  poisson_baseline: number | null
  descriptive_metrics?: Record<string, number | null>
  shared_distribution?: TotalGoalsBaseline | null
  shared_goals_forecast?: TotalGoalsBaseline | null
  probability_source?: string
}

export interface Under25Qualification {
  policy_version: string
  provisional: boolean
  status: 'QUALIFY' | 'REJECT'
  grade: string | null
  probability: number | null
  calibrated: boolean
  expected_value: number | null
  fair_odds: number | null
  preferred_projection: boolean
  sample_sizes: { home?: number; away?: number }
  checks: { key: string; value: number | null; threshold: number; direction: 'min' | 'max'; status: string }[]
  reasons: string[]
  shared_goals_forecast?: TotalGoalsBaseline | null
  probability_source?: string
}

export interface Under35Qualification {
  policy_version: string
  provisional: boolean
  status: 'QUALIFY' | 'REJECT'
  grade: string | null
  selection_pool: 'primary' | 'conditional' | 'excluded'
  probability: number | null
  four_plus_probability: number | null
  calibrated: boolean
  expected_value: number | null
  fair_odds: number | null
  preferred_projection: boolean
  sample_sizes: { home?: number; away?: number }
  checks: { key: string; value: number | null; threshold: number; direction: 'min' | 'max'; status: string; required: boolean }[]
  reasons: string[]
  warnings: string[]
  shared_goals_forecast?: TotalGoalsBaseline | null
  probability_source?: string
}

export interface Under15Qualification extends Omit<Under35Qualification, 'four_plus_probability'> {
  two_plus_probability: number | null
  low_score_model?: { source: string; calibrated: boolean; zero_goals: number; exactly_one_goal: number } | null
}

export interface Under05Qualification extends Omit<Under35Qualification, 'four_plus_probability'> {
  one_plus_probability: number | null
  stressed_probability: number | null
  stressed_expected_value: number | null
  probability_haircut: number
  implied_probability: number | null
  edge: number | null
}

export interface SelectionSummary {
  over15_qualification?: OverGoalsQualification | null
  over25_qualification?: OverGoalsQualification | null
  over35_qualification?: OverGoalsQualification | null
  under05_qualification?: Under05Qualification | null
  under15_qualification?: Under15Qualification | null
  under35_qualification?: Under35Qualification | null
  under25_qualification?: Under25Qualification | null
  over45_qualification?: Over45Qualification | null
  prediction_id: number
  match_id: number
  home_team: string
  away_team: string
  competition: string
  kickoff_at: string
  market: string
  selection: string
  model_probability?: number
  model_agreement?: number | null
  q_score: number
  q_grade?: string
  edge: number | null
  source_ticket_id?: number | null
  source_ticket_type?: 'safe' | 'balanced' | 'high_odds' | null
  source_ticket_version?: number | null
  source_conflict?: boolean
  expected_value?: number | null
  best_odds: number | null
  source_bookmaker?: string | null
  bookmaker_count?: number | null
  avg_implied?: number | null
  source_implied_probability?: number | null
  source_fair_probability?: number | null
  closing_decimal_odds?: number | null
  clv_percentage?: number | null
  match_status?: string
  home_goals?: number | null
  away_goals?: number | null
  live_phase?: string | null
  elapsed_minutes?: number | null
  result?: 'won' | 'lost' | 'void' | null
  reason_codes?: string[]
  source_odds_at?: string | null
  as_of_at?: string | null
  data_quality_score?: number | null
  data_quality_status?: 'good' | 'review' | 'weak' | 'unknown'
  active_models?: string[]
  data_quality_snapshot?: Record<string, unknown>
  recommendation_status?: 'BET' | 'WATCH' | 'PASS'
  recommendation_reasons?: string[]
  recommendation_risks?: string[]
  recommendation_policy_version?: string | null
}

export interface GoalsEvidence {
  metrics: Record<string, number | null>
  sample_sizes: Record<string, number>
  cutoff_at?: string
  recent_matches?: Record<string, { id: number; kickoff_at?: string; home_team?: string; away_team?: string; home_goals?: number; away_goals?: number }[]>
  context_review?: Record<string, string>
}

export interface MatchIntelligencePrediction {
  over15_qualification?: OverGoalsQualification | null
  over25_qualification?: OverGoalsQualification | null
  over35_qualification?: OverGoalsQualification | null
  goals_evidence?: GoalsEvidence | null
  probability_model?: { model?: { model_version?: string; weights?: Record<string, number> }; model_inputs?: Record<string, number | null>; context?: { home_elo?: number; away_elo?: number; home_advantage_elo?: number } }
  under05_qualification?: Under05Qualification | null
  under15_qualification?: Under15Qualification | null
  under35_qualification?: Under35Qualification | null
  under25_qualification?: Under25Qualification | null
  over45_qualification?: Over45Qualification | null
  prediction_id: number
  market: string
  selection: string
  model_probability: number
  edge: number | null
  expected_value: number | null
  q_score: number
  q_grade: string
  best_odds: number | null
  avg_implied: number | null
  model_agreement: number
  source_odds_at: string | null
  as_of_at: string | null
  recommendation_status: 'BET' | 'WATCH' | 'PASS'
  recommendation_reasons: string[]
  recommendation_risks: string[]
  active_models: string[]
}

export interface MatchIntelligence {
  goals_evidence?: GoalsEvidence
  match_id: number
  home_team: string
  away_team: string
  competition: string
  kickoff_at: string
  status: string
  live_phase: string | null
  elapsed_minutes: number | null
  home_goals: number | null
  away_goals: number | null
  data_quality_score: number
  data_quality_status: string
  predictions: MatchIntelligencePrediction[]
  context: {
    home: { team: string; results: string[]; wins: number; draws: number; losses: number; matches: number; goals_for: number; goals_against: number; goal_difference: number; avg_goals_for: number; avg_goals_against: number; points_per_game: number }
    away: { team: string; results: string[]; wins: number; draws: number; losses: number; matches: number; goals_for: number; goals_against: number; goal_difference: number; avg_goals_for: number; avg_goals_against: number; points_per_game: number }
    h2h: Array<{ date: string; home_team: string; away_team: string; score: string }>
  }
  evidence_note: string
}

export interface OddsQuote {
  bookmaker: string
  decimal_odds: number
  implied_probability: number
  opening_odds: number | null
  movement: number | null
  fetched_at: string
  source_type: string
  is_fallback: boolean
  is_best: boolean
}

export interface MatchFixture {
  match_id: number
  home_team: string
  away_team: string
  competition: string
  kickoff_at: string
  status: 'scheduled' | 'live' | 'finished' | 'postponed' | 'cancelled' | 'abandoned' | 'awarded'
  live_phase?: string | null
  elapsed_minutes?: number | null
  home_goals?: number | null
  away_goals?: number | null
}

export async function fetchMatchFixtures(date: string): Promise<MatchFixture[]> {
  const params = new URLSearchParams({ date })
  const res = await fetch(`/api/v1/selections/fixtures?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function fetchPublicMatchFixtures(date: string): Promise<MatchFixture[]> {
  const params = new URLSearchParams({ date })
  const res = await fetch(`/api/v1/selections/public-fixtures?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export interface PublicProofLeg {
  position: number
  home_team: string
  away_team: string
  competition: string
  kickoff_at: string
  market: string
  selection: string
  result: string
  match_status: string
  home_goals: number | null
  away_goals: number | null
}

export interface PublicProofTicket {
  ticket_id: number
  target_date: string
  ticket_type: string
  name: string
  combined_odds: number
  published_at: string
  publication_timing: 'pre_kickoff' | 'post_kickoff' | 'unknown'
  result: string | null
  profit_units: number | null
  settled_at: string | null
  legs: PublicProofLeg[]
}

export interface PublicProofEquityPoint {
  date: string
  cumulative_units: number
}

export interface PublicProofTier {
  ticket_type: string
  name: string
  settled: number
  won: number
  lost: number
  void: number
  win_rate: number | null
  staked_units: number
  profit_units: number
  roi: number | null
  equity: PublicProofEquityPoint[]
  recent_tickets: PublicProofTicket[]
}

export interface PublicProof {
  days: number | null
  sample_size: number
  first_settled_date: string | null
  last_settled_date: string | null
  tiers: PublicProofTier[]
  latest_ticket: PublicProofTicket | null
  generated_at: string
}

export async function fetchPublicProof(days: number | null = null): Promise<PublicProof> {
  const query = days == null ? '' : `?days=${days}`
  const res = await fetch(`/api/v1/tickets/public-proof${query}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function fetchMatchFavoriteIds(): Promise<number[]> {
  const res = await fetch('/api/v1/match-favorites')
  if (!res.ok) throw new Error(`API error ${res.status}`)
  const data: { match_ids: number[] } = await res.json()
  return data.match_ids
}

export async function addMatchFavorite(matchId: number): Promise<number[]> {
  const res = await fetch('/api/v1/match-favorites', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ match_id: matchId }),
  })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  const data: { match_ids: number[] } = await res.json()
  return data.match_ids
}

export async function removeMatchFavorite(matchId: number): Promise<number[]> {
  const res = await fetch(`/api/v1/match-favorites/${matchId}`, { method: 'DELETE' })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  const data: { match_ids: number[] } = await res.json()
  return data.match_ids
}

export interface InsightsCompetition {
  id: number
  name: string
  country: string
  seasons: string[]
  completed_matches: number
  latest_match_at: string | null
}

export interface LeagueInsights {
  competitions: InsightsCompetition[]
  competition_id: number | null
  season: string | null
  summary: {
    played: number
    average_goals: number | null
    home_win_pct: number | null
    draw_pct: number | null
    away_win_pct: number | null
    btts_pct: number | null
    over_2_5_pct: number | null
    xg_coverage_pct: number | null
    last_match_at: string | null
  } | null
  teams: Array<{
    team_id: number
    team: string
    played: number
    won: number
    drawn: number
    lost: number
    goals_for: number
    goals_against: number
    goal_difference: number
    points: number
    avg_xg: number | null
    xg_matches: number
    recent_form: string
  }>
}

export interface CompletedMatchSearchResult {
  match_id: number
  kickoff_at: string
  competition: string
  season: string
  home_team: string
  away_team: string
  home_goals: number
  away_goals: number
}

export async function fetchLeagueInsights(competitionId?: number, season?: string): Promise<LeagueInsights> {
  const params = new URLSearchParams()
  if (competitionId != null) params.set('competition_id', String(competitionId))
  if (season) params.set('season', season)
  const query = params.toString()
  const res = await fetch(`/api/v1/insights${query ? `?${query}` : ''}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function searchCompletedMatches(query: string): Promise<CompletedMatchSearchResult[]> {
  const params = new URLSearchParams({ query })
  const res = await fetch(`/api/v1/insights/matches/search?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function fetchSelectionOdds(predictionId: number): Promise<OddsQuote[]> {
  const res = await fetch(`/api/v1/selections/${predictionId}/odds`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function fetchStrongestSelections(date: string): Promise<SelectionSummary[]> {
  const params = new URLSearchParams({ date, min_qscore: '85' })
  const res = await fetch(`/api/v1/selections/qualified?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function fetchQualifiedSelections(date: string, minQScore = 75, offset = 0): Promise<{ rows: SelectionSummary[]; total: number; matchTotal: number }> {
  const params = new URLSearchParams({ date, min_qscore: String(minQScore), offset: String(offset), limit: '100' })
  const res = await fetch(`/api/v1/selections/qualified?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  const rows = await res.json() as SelectionSummary[]
  return {
    rows,
    total: Number(res.headers.get('X-Total-Count')) || rows.length,
    matchTotal: Number(res.headers.get('X-Distinct-Matches')) || new Set(rows.map(row => row.match_id)).size,
  }
}

export interface QualifiedPickCount {
  match_id: number
  picks: number
}

/**
 * Q≥75 pick count per fixture. Counts only, so the fixture list can show
 * coverage without exposing Pro-gated market selections.
 */
export async function fetchQualifiedPickCounts(date: string, minQScore = 75): Promise<QualifiedPickCount[]> {
  const params = new URLSearchParams({ date, min_qscore: String(minQScore) })
  const res = await fetch(`/api/v1/selections/qualified/counts?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export interface BlockPerformanceCell {
  market: string
  kind: 'chance' | 'implied'
  /** Cumulative "≥ block%" threshold, 20 … 90 */
  block: number
  picks: number
  settled: number
  won: number
  lost: number
  void: number
  priced: number
  net_units: number
  hit_rate: number | null
  roi: number | null
}

export interface BlockPerformance {
  window_days: number
  start_date: string
  end_date: string
  cells: BlockPerformanceCell[]
}

export async function fetchBlockPerformance(days = 45, minQScore = 75): Promise<BlockPerformance> {
  const params = new URLSearchParams({ days: String(days), min_qscore: String(minQScore) })
  const res = await fetch(`/api/v1/selections/qualified/block-performance?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export interface AccaPrice {
  match_id: number
  market: string
  selection: string
  quote_id: number
  bookmaker: string
  decimal_odds: number
  fetched_at: string
  pricing_mode: 'betway' | 'closest_observed' | 'market_reference'
  comparison_fixtures: number
  median_relative_gap: number | null
}

export async function fetchAccaPrices(date: string, signal: AbortSignal): Promise<AccaPrice[]> {
  const res = await fetch(`/api/v1/selections/acca-prices?${new URLSearchParams({ date })}`, { signal })
  if (!res.ok) throw new Error(`Unable to load ACCA prices (${res.status})`)
  return res.json()
}

export interface ParameterSweepPolicy {
  version: string
  min_probability: number
  min_odds: number
  price_haircut: number
  min_ev: number
  max_quote_age_hours: number
}

export interface ParameterSweepMetric {
  selected: number
  resolved: number
  wins: number
  losses: number
  voids: number
  profit: number
  roi: number | null
  hit_rate: number | null
  days: number
}

export interface ParameterSweepPick {
  prediction_id: number
  match_id: number
  home_team: string
  away_team: string
  competition: string
  kickoff_at: string
  market: string
  selection: string
  model_probability: number
  odds: number
  q_score: number
  q_grade: string
  edge: number | null
  source_odds_at: string
  pre_kickoff_quote: boolean
  result: 'win' | 'loss' | 'void' | null
  policy_train_roi: number | null
  policy_validation_roi: number | null
}

export interface ParameterSweepScan {
  target_date: string
  evidence_through: string
  captured_at: string | null
  capture_source: string
  provisional: boolean
  reconstructed: boolean
  status: 'qualified' | 'no_qualifying_policy'
  rules: { grid_size: number; minimum_validation_roi: number; minimum_train_sample: number; minimum_validation_sample: number; selection_rule: string; one_selection_per_match: boolean }
  chosen_policy: ParameterSweepPolicy | null
  chosen_train: ParameterSweepMetric | null
  chosen_validation: ParameterSweepMetric | null
  qualifying_policy_count: number
  candidate_database_rows: number
  adapted_candidates: number
  parameter_ranges: Record<string, [number, number]>
  limitations: string[]
}

export interface ParameterSweepSelections {
  scan: ParameterSweepScan | null
  status?: 'processing'
  message?: string
  summary: { picks: number; matches: number; settled: number; wins: number; losses: number; voids: number; pending: number; profit_loss: number; roi: number | null } | null
  rows: ParameterSweepPick[]
}

export async function fetchParameterSweepSelections(date: string, signal?: AbortSignal): Promise<ParameterSweepSelections> {
  const res = await fetch(`/api/v1/selections/parameter-sweep?${new URLSearchParams({ date })}`, { signal })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export interface BandMixCell {
  qwantej_band: string
  market_band: string
  source: string
  best_rank: number | null
  status: 'active' | 'inactive' | 'review'
  active: boolean
  research_status: string
  reason: string | null
  recent_sample_size: number
  recent_hit_rate: number | null
  recent_roi: number | null
  sample_size: number
  wins: number
  losses: number
  hit_rate: number | null
  roi: number | null
}

export interface BandMixPick {
  policy_version: string
  prediction_id: number
  match_id: number
  home_team: string | null
  away_team: string | null
  competition: string | null
  kickoff_at: string
  market: string
  selection: string
  model_probability: number
  market_probability: number
  odds: number
  q_score: number
  q_grade: string | null
  edge: number | null
  qwantej_band: string
  market_band: string
  mix_sample_size: number
  mix_hit_rate: number | null
  mix_roi: number | null
  result: 'won' | 'lost' | 'void' | null
  ledger_captured_at: string | null
}

export interface BandMixDailyScan {
  target_date: string
  evidence_through: string
  captured_at: string | null
  capture_source: string
  policy_version: string
  provisional: boolean
  reconstructed: boolean
  all_cells: number
  rules: {
    min_hit_rate: number
    min_roi: number
    min_sample: number
    recent_window_days: number
    review_cells: string[]
    one_selection_per_match: boolean
    research_only: boolean
  }
}

export interface BandMixDailyData {
  target_date: string
  scan: BandMixDailyScan | null
  table: BandMixCell[]
  active_cells: BandMixCell[]
  review_cells: BandMixCell[]
  lifecycle_events: Array<{
    qwantej_band: string
    market_band: string
    status: string
    transition: string
    sample_size: number
    roi: number | null
    reason: string | null
  }>
  rows: BandMixPick[]
  summary: {
    picks: number
    matches: number
    settled: number
    wins: number
    losses: number
    voids: number
    pending: number
    profit_loss: number
    roi: number | null
  }
  note: string
}

export async function fetchBandMixDaily(date: string, signal?: AbortSignal): Promise<BandMixDailyData> {
  const res = await fetch(`/api/v1/performance/band-mix-daily?${new URLSearchParams({ date })}`, { signal })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export interface BandMixLifecycleData {
  policy_version: string
  thresholds: { min_hit_rate: number; min_roi: number; min_sample: number; review_cells: string[] }
  events: Array<{
    target_date: string
    qwantej_band: string
    market_band: string
    status: string
    transition: string
    sample_size: number
    roi: number | null
    reason: string | null
  }>
  current_states: Array<{
    qwantej_band: string
    market_band: string
    status: string
    first_promoted_at: string | null
    last_evaluated_at: string | null
    last_evidence_through: string | null
    last_sample_size: number
    last_roi: number | null
    last_reason: string | null
  }>
}

export async function fetchBandMixLifecycle(signal?: AbortSignal): Promise<BandMixLifecycleData> {
  const res = await fetch('/api/v1/performance/band-mix-daily/lifecycle', { signal })
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function fetchRejectedSelections(date: string): Promise<SelectionSummary[]> {
  // Load the complete rejection ledger so candidate views can enforce the
  // same hard safety gates as ticket publication. The Rejected view may also
  // explain every excluded candidate instead of silently truncating evidence.
  const params = new URLSearchParams({ date, ticket_type: 'safe', limit: '500' })
  const res = await fetch(`/api/v1/selections/rejected?${params}`)
  if (!res.ok) throw new Error(`API error ${res.status}`)
  return res.json()
}

export async function triggerModelRun(date: string): Promise<{ predictions: number }> {
  const res = await fetch(`/api/v1/models/run?target_date=${date}`, { method: 'POST' })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  const data = await res.json()
  return data.result
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

export function formatKickoff(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatMarket(market: string): string {
  const catalogLabel = catalogEntry(market)?.display_name
  if (catalogLabel) return catalogLabel
  const labels: Record<string, string> = {
    home_win: 'Home Win',
    draw: 'Draw',
    away_win: 'Away Win',
    over_1_5: 'Over 1.5',
    'over_1.5': 'Over 1.5',
    under_1_5: 'Under 1.5',
    'under_1.5': 'Under 1.5',
    under_0_5: 'Under 0.5',
    'under_0.5': 'Under 0.5',
    over_2_5: 'Over 2.5',
    'over_2.5': 'Over 2.5',
    under_2_5: 'Under 2.5',
    'under_2.5': 'Under 2.5',
    over_3_5: 'Over 3.5',
    'over_3.5': 'Over 3.5',
    under_3_5: 'Under 3.5',
    'under_3.5': 'Under 3.5',
    over_4_5: 'Over 4.5',
    'over_4.5': 'Over 4.5',
    under_4_5: 'Under 4.5',
    'under_4.5': 'Under 4.5',
    btts_yes: 'BTTS Yes',
    btts_no: 'BTTS No',
    btts: 'Both Teams to Score',
    double_chance: 'Double Chance',
    match_result: 'Match Result',
    '1x2': 'Match Result',
    total_goals: 'Total Goals',
    double_chance_1x: 'Double Chance',
    double_chance_x2: 'Double Chance',
    dnb_home: 'DNB Home',
    dnb_away: 'DNB Away',
  }
  return labels[market] ?? market.replace(/_/g, ' ').replace(/\b\w/g, character => character.toUpperCase())
}

export function formatSelection(selection: string): string {
  const catalogLabel = catalogEntry(selection)?.display_name
  if (catalogLabel) return catalogLabel
  const labels: Record<string, string> = {
    double_chance_1x: 'Double Chance (1X)',
    double_chance_x2: 'Double Chance (X2)',
    dnb_home: 'Draw No Bet (Home)',
    dnb_away: 'Draw No Bet (Away)',
    btts_yes: 'Both Teams to Score (Yes)',
    btts_no: 'Both Teams to Score (No)',
    home_win: 'Home Win',
    away_win: 'Away Win',
    draw: 'Draw',
  }
  return labels[selection] ?? selection.replace(/_/g, ' ').replace(/\b\w/g, character => character.toUpperCase())
}

export function selectionRepeatsMarket(market: string, selection: string): boolean {
  const definition = catalogEntry(market)
  if (definition) {
    const normalizedSelection = selection.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const catalogValues = [definition.legacy_key, definition.selection_id, definition.display_name]
      .map(value => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
    if (catalogValues.includes(normalizedSelection)) return true
  }
  const normalize = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const aliases: Record<string, string> = {
    'btts yes': 'both teams to score yes',
    'btts no': 'both teams to score no',
    'dnb home': 'draw no bet home',
    'dnb away': 'draw no bet away',
  }
  const canonicalize = (value: string) => aliases[value] ?? value
  const marketLabel = canonicalize(normalize(formatMarket(market)))
  const selectionLabel = canonicalize(normalize(formatSelection(selection)))
  return selectionLabel === marketLabel || selectionLabel.startsWith(`${marketLabel} `)
}

export function selectionTone(selection: string): string {
  const value = selection.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (value.startsWith('over') || value.includes('_over')) return 'market-pick-over'
  if (value.startsWith('under') || value.includes('_under')) return 'market-pick-under'
  if (value === 'home' || value === 'home_win' || value === 'dnb_home') return 'market-pick-home'
  if (value === 'draw') return 'market-pick-draw'
  if (value === 'away' || value === 'away_win' || value === 'dnb_away') return 'market-pick-away'
  if (value === 'btts_yes' || value === 'yes') return 'market-pick-yes'
  if (value === 'btts_no' || value === 'no') return 'market-pick-no'
  if (value.includes('double_chance')) return 'market-pick-cover'
  return 'market-pick-other'
}

export function formatTicketType(type: string): string {
  const labels: Record<string, string> = {
    safe: 'Conservative',
    balanced: 'Balanced',
    high_odds: 'High Odds',
    ledger_pick: 'Published',
  }
  return labels[type] ?? type.replace(/_/g, ' ').replace(/\b\w/g, character => character.toUpperCase())
}

export function ticketTierBadgeClass(type: string): string {
  const key = type === 'conservative' ? 'safe' : type
  return ['safe', 'balanced', 'high_odds'].includes(key)
    ? `portfolio-tier ${key}`
    : 'badge badge-type'
}

export function formatStage(stage: string): string {
  return formatSentence(stage)
}

const SENTENCE_ACRONYMS = new Set(['ROI', 'CLV', 'P&L', 'Q', 'EV', 'BTTS', 'XG'])

/** Turn stored codes such as `no_bet` into sentence case while keeping known acronyms uppercase. */
export function formatSentence(value: string): string {
  return value.trim().replace(/[_-]+/g, ' ').split(/\s+/).filter(Boolean).map((word, index) => {
    const upper = word.toUpperCase()
    if (SENTENCE_ACRONYMS.has(upper)) return upper === 'XG' ? 'xG' : upper
    const lower = word.toLowerCase()
    return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower
  }).join(' ')
}

/** Sentence-case display for stored lowercase result codes such as `won`. */
export function formatResult(result?: string | null): string {
  return result ? result.charAt(0).toUpperCase() + result.slice(1) : 'Pending'
}
