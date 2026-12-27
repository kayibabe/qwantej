import type {
  AccaLeg,
  Fixture,
  GroundingSource,
} from '../../src/types/fixtures.ts';
import { evaluateAccumulator } from '../../src/framework/accumulator.ts';
import { MAX_RECOMMENDED_LEGS } from '../../src/utils/ticketGuard.ts';

export interface ApiResult<T = unknown> {
  status: number;
  body: T;
}

export interface ErrorBody {
  error: string;
}

/** Short browser lifetime; the JS client map and durable archive do the heavy lifting. */
export const SLATE_CACHE_CONTROL = 'private, max-age=60, stale-while-revalidate=300';
export const PUBLIC_SLATE_CACHE_CONTROL =
  'public, max-age=60, stale-while-revalidate=300';

/** Defaults chosen from the clean-sample replay, not from the old 5.00+ habit. */
export const DEFAULT_TARGET_ODDS = 2.8;
/** Standard 2–5 leg shape; a sixth leg is only built at 85%+ average probability. */
export const DEFAULT_MAX_LEGS = MAX_RECOMMENDED_LEGS;
export const MIN_TARGET_ODDS = 1.5;
export const MAX_TARGET_ODDS = 100;
export const MAX_LEG_LIMIT = 5;

/** The subset of a loaded slate needed by research/AI handlers. */
export type SlateLoader = (
  dateIso: string,
  forceRefresh?: boolean
) => Promise<{ fixtures: Fixture[] }>;

export const ok = <T>(body: T): ApiResult<T> => ({ status: 200, body });
export const fail = (status: number, error: string): ApiResult<ErrorBody> => ({
  status,
  body: { error },
});

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function asDateIso(value: unknown): string | undefined {
  return typeof value === 'string' && ISO_DATE.test(value) ? value : undefined;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Clamps the combined-odds target into a sane pre-match range. The old
 * `>= 5` floor made every request a lottery ticket even when the client asked
 * for a shorter slip.
 */
export function parseTargetOdds(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_TARGET_ODDS;
  return Math.min(
    Math.max(Math.round(parsed * 100) / 100, MIN_TARGET_ODDS),
    MAX_TARGET_ODDS
  );
}

/** Accepts a leg budget of 1–5 and falls back to the 5-leg policy default. */
export function parseMaxLegs(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_LEGS;
  return Math.min(Math.max(Math.round(parsed), 1), MAX_LEG_LIMIT);
}

/** The desk's 0..100 score bar; an absent or invalid value keeps every pick. */
export function parseMinScore(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(Math.max(Math.round(parsed), 0), 100);
}

export const SOURCE_LINKS = (dateIso: string): GroundingSource[] => [
  {
    title: `API-Football Pro v3 — Fixtures Schedule (${dateIso})`,
    uri: 'https://www.api-football.com/documentation-v3#tag/Fixtures',
  },
  {
    title: `API-Football Pro v3 — Pre-Match Bookmaker Odds (${dateIso})`,
    uri: 'https://www.api-football.com/documentation-v3#tag/Odds-(Pre-Match)',
  },
  {
    title: 'API-Football Pro v3 — Match Predictions & Form Comparison',
    uri: 'https://www.api-football.com/documentation-v3#tag/Predictions',
  },
  {
    title: 'API-Football Pro v3 — League Standings',
    uri: 'https://www.api-football.com/documentation-v3#tag/Standings',
  },
];

/**
 * Validates the built ticket against the framework's accumulator rules. Returns
 * null when any leg lacks a framework decision, so legacy/archive tickets keep
 * the structural guard's verdict.
 */
export function frameworkAccumulatorCheck(
  legs: AccaLeg[]
): ReturnType<typeof evaluateAccumulator> | null {
  if (legs.length === 0) return null;
  const inputs = legs.map((leg) => {
    const framework = leg.framework;
    if (!framework || !framework.value) return null;
    return {
      fixtureId: leg.fixtureId,
      leagueId: leg.competition,
      homeTeamId: leg.homeTeam,
      awayTeamId: leg.awayTeam,
      status: framework.status,
      odds: leg.odds,
      value: {
        pUsed: framework.value.pUsed,
        pStress: framework.value.pStress,
      },
    };
  });
  if (inputs.some((input) => input === null)) return null;
  return evaluateAccumulator(inputs as NonNullable<(typeof inputs)[number]>[]);
}

/**
 * Explicit, bounded list of fixture IDs from the client. API-Football accepts
 * at most 20 IDs per `/fixtures?ids=` call, so anything past that is dropped
 * rather than silently failing upstream.
 */
export function parseResultFixtureIds(value: unknown, max = 20): string[] {
  if (!Array.isArray(value)) return [];

  const ids = new Set<string>();
  for (const item of value) {
    const id =
      typeof item === 'number'
        ? String(item)
        : typeof item === 'string'
          ? item.trim()
          : '';
    if (!/^\d{1,10}$/.test(id)) continue;
    ids.add(id);
    if (ids.size >= max) break;
  }
  return [...ids];
}

export interface MatchDetailRequest {
  dateIso: string;
  fixtureIds: string[];
}

/** Validates the bounded `{ dateIso, fixtureIds }` body used by match detail. */
export function parseMatchDetailRequest(body: unknown): MatchDetailRequest | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  const source = body as { dateIso?: unknown; fixtureIds?: unknown };
  const dateIso = typeof source.dateIso === 'string' ? source.dateIso.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;

  const fixtureIds = parseResultFixtureIds(source.fixtureIds, 50);
  if (fixtureIds.length === 0) return null;

  return { dateIso, fixtureIds };
}

/** Validates the bounded `{ name }` body used by the referee drill-down. */
export function parseRefereeDetailRequest(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  const name = (body as { name?: unknown }).name;
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 120) return null;
  return trimmed;
}
