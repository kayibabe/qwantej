import { availableStorage } from './browserStorage.ts';

/** Flat stake (in MWK) used for saved-ticket performance when the user has not set one. */
export const PERFORMANCE_STAKE_DEFAULT = 5000;

/** localStorage key for the manually entered performance stake. */
export const PERFORMANCE_STAKE_STORAGE_KEY = 'qwantej:performance-stake';

/** Positive finite stake parsed from user input, or null when it is blank/invalid. */
export function parsePerformanceStake(
  value: string | number | null | undefined
): number | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === 'string' ? value.trim() : String(value);
  if (text === '') return null;
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

/** Read the saved performance stake, falling back to the 5,000 MWK default. */
export function loadPerformanceStake(): number {
  const storage = availableStorage();
  if (!storage) return PERFORMANCE_STAKE_DEFAULT;
  try {
    return (
      parsePerformanceStake(storage.getItem(PERFORMANCE_STAKE_STORAGE_KEY)) ??
      PERFORMANCE_STAKE_DEFAULT
    );
  } catch {
    return PERFORMANCE_STAKE_DEFAULT;
  }
}

/** Persist the manually entered stake; storage failures leave it in memory. */
export function savePerformanceStake(stake: number): void {
  const storage = availableStorage();
  if (!storage) return;
  const parsed = parsePerformanceStake(stake);
  if (parsed === null) return;
  try {
    storage.setItem(PERFORMANCE_STAKE_STORAGE_KEY, String(parsed));
  } catch {
    // Ignore private-mode/quota failures.
  }
}
