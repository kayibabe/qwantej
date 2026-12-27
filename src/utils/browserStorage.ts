/**
 * localStorage, or null when the browser blocks it (private mode, SSR, tests).
 * Shared by the client-side preference stores so they degrade identically.
 */
export function availableStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
