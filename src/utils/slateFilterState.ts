import { availableStorage } from './browserStorage.ts';
import {
  ANGLE_FILTERS,
  COVER_FILTERS,
  KICKOFF_WINDOWS,
  MARKET_TYPE_FILTERS,
  MODEL_EDGE_THRESHOLDS,
  NOTE_FILTERS,
  PROBABILITY_THRESHOLDS,
  SELECTION_FILTER_KEYS,
} from './slateFilters.ts';
import type {
  AngleFilter,
  CoverFilter,
  MarketTypeFilter,
  NoteFilter,
} from './slateFilters.ts';
import { STATUS_FILTER_IDS } from './fixtureStatus.ts';
import type { StatusFilter } from './fixtureStatus.ts';
import {
  DEFAULT_FIXTURE_SORT,
  FIXTURE_SORT_KEYS,
} from './fixtureSort.ts';
import type { FixtureSortKey } from './fixtureSort.ts';
import {
  parseMarketFairBands,
  type MarketFairBandId,
} from './marketFairBands.ts';
import type { SortDirection } from './tableSort.ts';

/**
 * The slate-filter chips as the user left them.
 *
 * The board keeps this set for the whole session — across date changes, tab
 * switches and refreshes — and mirrors it into localStorage so a reload does
 * not silently widen the slate again. Free-text search is stored with the
 * chips: it narrows the slate like they do, and the active-filter bar makes a
 * stale query visible (and one click away from cleared).
 */

/**
 * Which probability estimate(s) the win-probability floor reads.
 *
 * `book` is the de-vigged bookmaker number the card board has always used;
 * `model` is the framework's own probability; `both` requires every estimate
 * a pick carries to clear the floor, so a high model number cannot hide a
 * skeptical book.
 */
export type ProbabilityBasis = 'book' | 'model' | 'both';

export type OddsBandId = 'all' | '120' | '130' | '140' | '150' | '160' | '170' | '180' | '190' | '200';

export const ODDS_BAND_CHIPS: readonly {
  id: OddsBandId;
  label: string;
}[] = [
  { id: 'all', label: 'All' },
  { id: '120', label: '≥1.20' },
  { id: '130', label: '≥1.30' },
  { id: '140', label: '≥1.40' },
  { id: '150', label: '≥1.50' },
  { id: '160', label: '≥1.60' },
  { id: '170', label: '≥1.70' },
  { id: '180', label: '≥1.80' },
  { id: '190', label: '≥1.90' },
  { id: '200', label: '≥2.00' },
];

export const PROBABILITY_BASES: readonly ProbabilityBasis[] = [
  'book',
  'model',
  'both',
];

export interface SlateFilterState {
  angle: AngleFilter;
  cover: CoverFilter;
  note: NoteFilter;
  marketType: MarketTypeFilter;
  /** Canonical selection keys; empty means every priced outcome. */
  marketSelections: string[];
  /** De-vigged Market fair % bands; applies to Goals selections only. */
  marketFairBands: MarketFairBandId[];
  minProbability: number;
  /** Which estimate(s) `minProbability` reads on the pick surfaces. */
  probabilityBasis: ProbabilityBasis;
  minModelEdge: number;
  kickoffWindowHours: number;
  /** Odds are stored as typed so a half-entered price survives a reload. */
  minOddsInput: string;
  maxOddsInput: string;
  /** Competition scope; empty means every league. */
  leagueIds: string[];
  /** Free-text team, league, country or venue search. */
  search: string;
  /** Match-state scope, shared by the board, register and picks table. */
  status: StatusFilter;
  /** Ordering for fixture lists. This is a view preference, not narrowing. */
  sortKey: FixtureSortKey;
  sortDirection: SortDirection;
  /** Register vs card board submode on the Fixtures page. */
  fixtureView: 'register' | 'board';
  /** Dense card rendering on the card board. */
  compactCards: boolean;
  /** Picks list: one collapsible group per match, or one flat market list. */
  pickGrouping: 'match' | 'flat';
}

export const DEFAULT_SLATE_FILTER_STATE: SlateFilterState = {
  angle: 'all',
  cover: 'all',
  note: 'all',
  marketType: 'all',
  marketSelections: [],
  marketFairBands: [],
  minProbability: 0,
  probabilityBasis: 'both',
  minModelEdge: 0,
  kickoffWindowHours: 0,
  minOddsInput: '',
  maxOddsInput: '',
  leagueIds: [],
  search: '',
  status: 'all',
  sortKey: DEFAULT_FIXTURE_SORT.key,
  sortDirection: DEFAULT_FIXTURE_SORT.direction,
  fixtureView: 'board',
  compactCards: false,
  pickGrouping: 'match',
};

export const SLATE_FILTER_STORAGE_KEY = 'qwantej:slate-filters:v1';

const MARKET_TYPE_VALUES: readonly string[] = ['all', ...MARKET_TYPE_FILTERS];

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly string[],
  fallback: T
): T {
  return typeof value === 'string' && allowed.includes(value)
    ? (value as T)
    : fallback;
}

function oneOfNumber(
  value: unknown,
  allowed: readonly number[],
  fallback: number
): number {
  return typeof value === 'number' && allowed.includes(value)
    ? value
    : fallback;
}

function oddsText(value: unknown): string {
  return typeof value === 'string' && /^\d{0,4}([.,]\d{0,3})?$/.test(value)
    ? value
    : '';
}

function selectionKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const known = new Set(SELECTION_FILTER_KEYS);
  return [...new Set(value.filter((key): key is string => typeof key === 'string' && known.has(key)))];
}

/** Search is free text too: keep it as typed, but bounded. */
function searchText(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 120) : '';
}

/** Competition names are free text, so only shape and length are validated. */
function leagueIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (id): id is string =>
          typeof id === 'string' && id.length > 0 && id.length <= 120
      )
    ),
  ];
}

/** Validates an unknown value (parsed JSON, another tab's write) into a state. */
export function parseSlateFilterState(raw: unknown): SlateFilterState {
  if (!raw || typeof raw !== 'object') return DEFAULT_SLATE_FILTER_STATE;
  const record = raw as Record<string, unknown>;

  return {
    angle: oneOf<AngleFilter>(record.angle, ANGLE_FILTERS, 'all'),
    cover: oneOf<CoverFilter>(record.cover, COVER_FILTERS, 'all'),
    note: oneOf<NoteFilter>(record.note, NOTE_FILTERS, 'all'),
    marketType: oneOf<MarketTypeFilter>(
      record.marketType,
      MARKET_TYPE_VALUES,
      'all'
    ),
    marketSelections: selectionKeys(record.marketSelections),
    marketFairBands: parseMarketFairBands(record.marketFairBands),
    minProbability: oneOfNumber(
      record.minProbability,
      PROBABILITY_THRESHOLDS,
      0
    ),
    probabilityBasis: oneOf<ProbabilityBasis>(
      record.probabilityBasis,
      PROBABILITY_BASES,
      'both'
    ),
    minModelEdge: oneOfNumber(record.minModelEdge, MODEL_EDGE_THRESHOLDS, 0),
    kickoffWindowHours: oneOfNumber(
      record.kickoffWindowHours,
      KICKOFF_WINDOWS,
      0
    ),
    minOddsInput: oddsText(record.minOddsInput),
    maxOddsInput: oddsText(record.maxOddsInput),
    leagueIds: leagueIds(record.leagueIds),
    search: searchText(record.search),
    status: oneOf<StatusFilter>(record.status, STATUS_FILTER_IDS, 'all'),
    sortKey: oneOf<FixtureSortKey>(
      record.sortKey,
      FIXTURE_SORT_KEYS,
      DEFAULT_FIXTURE_SORT.key
    ),
    sortDirection: oneOf<SortDirection>(
      record.sortDirection,
      ['asc', 'desc'],
      DEFAULT_FIXTURE_SORT.direction
    ),
    fixtureView: oneOf<'register' | 'board'>(
      record.fixtureView,
      ['register', 'board'],
      'board'
    ),
    compactCards: record.compactCards === true,
    pickGrouping: oneOf<'match' | 'flat'>(
      record.pickGrouping,
      ['match', 'flat'],
      'match'
    ),
  };
}

export function loadSlateFilterState(
  storage: Storage | null = availableStorage()
): SlateFilterState {
  if (!storage) return DEFAULT_SLATE_FILTER_STATE;

  try {
    const raw = storage.getItem(SLATE_FILTER_STORAGE_KEY);
    if (!raw) return DEFAULT_SLATE_FILTER_STATE;
    return parseSlateFilterState(JSON.parse(raw));
  } catch {
    return DEFAULT_SLATE_FILTER_STATE;
  }
}

export function saveSlateFilterState(
  state: SlateFilterState,
  storage: Storage | null = availableStorage()
): void {
  if (!storage) return;

  try {
    storage.setItem(SLATE_FILTER_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Quota or private mode: the in-memory filters still work this session.
  }
}
