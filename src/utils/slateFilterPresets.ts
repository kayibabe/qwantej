import { availableStorage } from './browserStorage.ts';
import {
  DEFAULT_SLATE_FILTER_STATE,
  type SlateFilterState,
} from './slateFilterState.ts';

export const SLATE_FILTER_PRESET_IDS = [
  'default',
  'safe',
  'value',
  'value-now',
  'short',
  'probability',
] as const;

export type SlateFilterPresetId = (typeof SLATE_FILTER_PRESET_IDS)[number];
export type SlateFilterPresetSelection = SlateFilterPresetId | 'custom';

export interface SlateFilterPreset {
  id: SlateFilterPresetId;
  label: string;
  description: string;
  filters: SlateFilterState;
}

export const SLATE_FILTER_PRESETS: readonly SlateFilterPreset[] = [
  {
    id: 'default',
    label: 'Default',
    description: 'Every fixture on the matchday, priced or not.',
    filters: DEFAULT_SLATE_FILTER_STATE,
  },
  {
    id: 'safe',
    label: 'High confidence',
    description: 'High-confidence angle and cover with a 70%+ fair chance.',
    filters: {
      ...DEFAULT_SLATE_FILTER_STATE,
      angle: 'High',
      cover: 'High',
      minProbability: 70,
    },
  },
  {
    id: 'value',
    label: 'Model edge',
    description: 'At least +5 points of model edge over the book.',
    filters: { ...DEFAULT_SLATE_FILTER_STATE, minModelEdge: 5 },
  },
  {
    id: 'value-now',
    label: 'Best value now',
    description: 'Positive model edge (+3 pts+) with a 50%+ fair chance.',
    filters: { ...DEFAULT_SLATE_FILTER_STATE, minModelEdge: 3, minProbability: 50 },
  },
  {
    id: 'short',
    label: 'Short kickoff',
    description: 'Matches starting within the next two hours.',
    filters: { ...DEFAULT_SLATE_FILTER_STATE, kickoffWindowHours: 2 },
  },
  {
    id: 'probability',
    label: 'High probability',
    description: 'Markets with an 80%+ fair chance.',
    filters: { ...DEFAULT_SLATE_FILTER_STATE, minProbability: 80 },
  },
];

export const SLATE_FILTER_PRESET_STORAGE_KEY = 'qwantej:slate-preset:v1';

/** Which dimensions live behind the "Advanced filters" disclosure. */
export const ADVANCED_FILTER_KEYS = [
  'angle',
  'cover',
  'note',
  'minModelEdge',
  'kickoffWindowHours',
  'minOddsInput',
  'maxOddsInput',
] as const;

export function presetFilters(
  id: SlateFilterPresetId,
  current?: SlateFilterState
): SlateFilterState {
  const preset = SLATE_FILTER_PRESETS.find((item) => item.id === id);
  const source = preset?.filters ?? DEFAULT_SLATE_FILTER_STATE;
  return {
    ...source,
    marketSelections: [...source.marketSelections],
    marketFairBands: [...source.marketFairBands],
    leagueIds: [...source.leagueIds],
    // A preset describes narrowing, not how the list is ordered: keep the
    // user's sort when one is already applied.
    sortKey: current?.sortKey ?? source.sortKey,
    sortDirection: current?.sortDirection ?? source.sortDirection,
    // Free text is orthogonal to a preset: applying one must not clear the
    // search the user typed, and typing one must not make the preset "custom".
    search: current?.search ?? source.search,
    fixtureView: current?.fixtureView ?? source.fixtureView,
    compactCards: current?.compactCards ?? source.compactCards,
    pickGrouping: current?.pickGrouping ?? source.pickGrouping,
  };
}

/**
 * Keys a preset owns. View preferences (sort, submode, density) and the
 * free-text search are excluded: changing how the list is shown or what the
 * user typed must not make the narrowing look "custom" (and must not trigger
 * the replace prompt).
 */
const PRESET_KEYS = Object.keys(DEFAULT_SLATE_FILTER_STATE).filter(
  (key) =>
    key !== 'sortKey' &&
    key !== 'sortDirection' &&
    key !== 'search' &&
    key !== 'fixtureView' &&
    key !== 'compactCards' &&
    key !== 'pickGrouping'
) as ReadonlyArray<keyof SlateFilterState>;

/** Friendly name for the current filter set, or `custom` when it was edited. */
export function detectFilterPreset(
  filters: SlateFilterState
): SlateFilterPresetSelection {
  const match = SLATE_FILTER_PRESETS.find((preset) =>
    PRESET_KEYS.every((key) => {
      const current = filters[key];
      const expected = preset.filters[key];
      return Array.isArray(current) && Array.isArray(expected)
        ? current.length === expected.length &&
            current.every((value, index) => value === expected[index])
        : current === expected;
    })
  );
  return match?.id ?? 'custom';
}

export function activeFilterCount(
  filters: SlateFilterState,
  scope: 'all' | 'advanced' = 'all'
): number {
  const keys = (
    scope === 'advanced' ? ADVANCED_FILTER_KEYS : PRESET_KEYS
  ) as ReadonlyArray<keyof SlateFilterState>;

  return keys.reduce((count, key) => {
    const value = filters[key];
    const defaultValue = DEFAULT_SLATE_FILTER_STATE[key];
    if (Array.isArray(value)) return count + (value.length > 0 ? 1 : 0);
    if (typeof value === 'string') {
      return count + (value !== '' && value !== defaultValue ? 1 : 0);
    }
    return count + (value !== defaultValue ? 1 : 0);
  }, 0);
}

export function loadPresetPreference(
  storage: Storage | null = availableStorage()
): SlateFilterPresetSelection {
  if (!storage) return 'default';
  try {
    const raw = storage.getItem(SLATE_FILTER_PRESET_STORAGE_KEY);
    return raw && SLATE_FILTER_PRESET_IDS.includes(raw as SlateFilterPresetId)
      ? (raw as SlateFilterPresetId)
      : 'default';
  } catch {
    return 'default';
  }
}

export function savePresetPreference(
  id: SlateFilterPresetSelection,
  storage: Storage | null = availableStorage()
): void {
  if (!storage) return;
  try {
    if (id === 'custom') {
      storage.removeItem(SLATE_FILTER_PRESET_STORAGE_KEY);
    } else {
      storage.setItem(SLATE_FILTER_PRESET_STORAGE_KEY, id);
    }
  } catch {
    // Private mode: the in-memory selection still works this session.
  }
}
