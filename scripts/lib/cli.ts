/**
 * Shared CLI/reporting helpers for the standalone research scripts.
 *
 * These are plain Node utilities with no server-only imports so any script can
 * reuse them without pulling the API layer into its module graph.
 */

/** Left- or right-pads a value for the fixed-width terminal tables. */
export function pad(value: string | number, width: number, left = false): string {
  const text = String(value);
  return left ? text.padStart(width) : text.padEnd(width);
}

/** Table cell that clips overlong values instead of shifting the columns. */
export function padTruncate(value: string | number, width: number): string {
  const text = String(value);
  return text.length >= width ? text.slice(0, width) : text.padEnd(width);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Deterministic RNG so bootstrap intervals do not jitter between runs. */
export function seededRandom(seedText: string): () => number {
  let seed = 2166136261;
  for (let index = 0; index < seedText.length; index += 1) {
    seed ^= seedText.charCodeAt(index);
    seed = Math.imul(seed, 16777619);
  }
  return () => {
    seed += 0x6d2b79f5;
    let value = seed;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function isIsoDate(value: string | undefined): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
}

export const round1 = (value: number): number => Math.round(value * 10) / 10;
export const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Compact count for report tables: integers verbatim, fractions to 1 dp. */
export const cnt = (value: number): string =>
  Number.isInteger(value) ? String(value) : value.toFixed(1);

export interface ParsedCliArgs {
  positionals: string[];
  flags: Set<string>;
  values: Map<string, string>;
}

/**
 * Splits `--flag`, `--key=value` and positional arguments. Each script keeps
 * its own option schema and validation on top of this shape.
 */
export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags = new Set<string>();
  const values = new Map<string, string>();
  for (const arg of argv) {
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const equals = body.indexOf('=');
    if (equals < 0) flags.add(body);
    else values.set(body.slice(0, equals), body.slice(equals + 1));
  }
  return { positionals, flags, values };
}

/** Shared API-Football rate cap: `--rate=` or env, default 60/min, max 600. */
export function requestsPerMinuteFrom(
  value: string | undefined
): number {
  const parsed = Number(value ?? process.env.API_RATE_LIMIT_PER_MIN);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 600) : 60;
}

export function limitFrom(value: string | undefined, fallback = 50): number {
  const parsed = value === undefined ? fallback : Number(value);
  return Number.isFinite(parsed)
    ? Math.max(0, Math.min(Math.floor(parsed), 500))
    : fallback;
}
