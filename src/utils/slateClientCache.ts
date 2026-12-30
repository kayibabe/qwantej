import type {
  AccaStrategy,
  DailySlateResponse,
  MarketTicketTierId,
} from '../types/fixtures.ts';

/**
 * Cross-reload slate cache, keyed by matchday *and* the controls that shape the
 * response. DailySlateResponse carries control-derived fields (strategy,
 * minOdds, recommendedLegIds, ticketGuard), so a date-only key can hand a
 * different control combination to the UI. Revisiting a matchday with the same
 * controls still renders with zero network traffic; the durable server archive
 * remains the source of truth.
 */

/**
 * Bumped whenever the cached response shape changes, so a deploy never feeds
 * yesterday's payload to the new UI.
 */
export const SLATE_CACHE_STORAGE_KEY = 'qwantej_slate_cache_v2';
const STORAGE_KEY = SLATE_CACHE_STORAGE_KEY;
const OWNER_KEY = 'qwantej_slate_cache_owner_v1';
const TTL_MS = 1000 * 60 * 30;
const MAX_DATES = 8;

export interface SlateCacheControls {
  strategy: AccaStrategy;
  minOdds: number;
  maxLegs?: number;
  /** When set, the response came from the market-priced tier builder. */
  marketTier?: MarketTicketTierId | null;
}

const DEFAULT_CONTROLS: Required<SlateCacheControls> = {
  strategy: 'balanced',
  minOdds: 2.8,
  maxLegs: 5,
  marketTier: null,
};

function normalizeMarketTier(
  value: MarketTicketTierId | null | undefined
): MarketTicketTierId | null {
  return value === 'conservative' || value === 'balanced' ? value : null;
}

function normalizeControls(
  controls?: SlateCacheControls
): Required<SlateCacheControls> {
  return {
    strategy: controls?.strategy ?? DEFAULT_CONTROLS.strategy,
    minOdds: controls?.minOdds ?? DEFAULT_CONTROLS.minOdds,
    maxLegs: controls?.maxLegs ?? DEFAULT_CONTROLS.maxLegs,
    marketTier: normalizeMarketTier(controls?.marketTier),
  };
}

/** Storage key for one matchday under one set of slate controls. */
export function slateCacheKey(
  dateIso: string,
  controls?: SlateCacheControls
): string {
  const { strategy, minOdds, maxLegs, marketTier } =
    normalizeControls(controls);
  // Keep the legacy key shape when no tier is selected so existing cached
  // slates and tests stay valid; tier responses get their own suffix.
  const base = `${dateIso}|${strategy}|${minOdds}|${maxLegs}`;
  return marketTier ? `${base}|market:${marketTier}` : base;
}

interface CachedSlate {
  storedAt: number;
  response: DailySlateResponse;
}

type SlateCache = Record<string, CachedSlate>;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readAll(): SlateCache {
  const store = storage();
  if (!store) return {};
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as SlateCache)
      : {};
  } catch {
    return {};
  }
}

function writeAll(cache: SlateCache): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(cache));
    return;
  } catch {
    // Storage quota: keep only the most recent entries rather than losing the
    // whole cache, shrinking further until the write fits. The cache is
    // disposable and must never crowd out saved tickets.
  }

  const newest = Object.entries(cache).sort(
    (a, b) => b[1].storedAt - a[1].storedAt
  );
  for (let keep = Math.min(3, newest.length); keep >= 0; keep -= 1) {
    try {
      store.setItem(
        STORAGE_KEY,
        JSON.stringify(Object.fromEntries(newest.slice(0, keep)))
      );
      return;
    } catch {
      // Try a smaller cache; if none fit, clear the slot so it at least
      // cannot keep occupying quota with a stale payload.
    }
  }
  try {
    store.removeItem(STORAGE_KEY);
  } catch {
    // Storage is unavailable; network requests still work.
  }
}

function isValid(
  dateIso: string,
  controls: Required<SlateCacheControls>,
  entry: CachedSlate | undefined
): boolean {
  if (!entry || typeof entry.storedAt !== 'number') return false;
  if (Date.now() - entry.storedAt > TTL_MS) return false;
  const response = entry.response;
  return (
    Boolean(response) &&
    response.date === dateIso &&
    response.strategy === controls.strategy &&
    response.minOdds === controls.minOdds &&
    (response.marketTier ?? null) === controls.marketTier &&
    Array.isArray(response.fixtures) &&
    Array.isArray(response.recommendedLegIds) &&
    typeof response.cachedAt === 'string'
  );
}

export function readCachedSlate(
  dateIso: string,
  controls?: SlateCacheControls
): DailySlateResponse | null {
  const key = slateCacheKey(dateIso, controls);
  const cache = readAll();
  const entry = cache[key];
  if (isValid(dateIso, normalizeControls(controls), entry)) return entry.response;
  if (entry) {
    delete cache[key];
    writeAll(cache);
  }
  return null;
}

export function writeCachedSlate(
  dateIso: string,
  response: DailySlateResponse,
  controls?: SlateCacheControls
): void {
  const cache = readAll();
  cache[slateCacheKey(dateIso, controls)] = { storedAt: Date.now(), response };

  const keys = Object.keys(cache).sort(
    (a, b) => cache[b].storedAt - cache[a].storedAt
  );
  for (const stale of keys.slice(MAX_DATES)) delete cache[stale];
  writeAll(cache);
}

/** The account whose priced slates are currently stored, if any. */
export function getCachedSlateOwner(): string | null {
  try {
    return storage()?.getItem(OWNER_KEY) ?? null;
  } catch {
    return null;
  }
}

export function setCachedSlateOwner(owner: string): void {
  try {
    storage()?.setItem(OWNER_KEY, owner);
  } catch {
    // Storage unavailable; the network path remains authoritative.
  }
}

/** Clears every control variant of one date, or the whole cache (including its owner) when no date is supplied. */
export function deleteCachedSlate(dateIso?: string): void {
  if (!dateIso) {
    const store = storage();
    store?.removeItem(STORAGE_KEY);
    store?.removeItem(OWNER_KEY);
    return;
  }
  const cache = readAll();
  let removed = false;
  for (const key of Object.keys(cache)) {
    if (key === dateIso || key.startsWith(`${dateIso}|`)) {
      delete cache[key];
      removed = true;
    }
  }
  if (removed) writeAll(cache);
}
