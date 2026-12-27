import type { Fixture } from '../types/fixtures.ts';

/**
 * Overlays fresh result fields onto an archived fixture without touching the
 * archived prices, picks, snapshots or pre-match prose.
 *
 * `tacticalSummary` is only replaced when the fresh feed produced one: an empty
 * string from an unplayed match must never erase the captured pre-match note.
 */
export function overlayResults(archived: Fixture[], fresh: Fixture[]): Fixture[] {
  const byId = new Map(fresh.map((fixture) => [fixture.id, fixture]));
  return archived.map((fixture) => {
    const update = byId.get(fixture.id);
    if (!update) return fixture;
    return {
      ...fixture,
      status: update.status,
      statusShort: update.statusShort,
      statusLong: update.statusLong,
      awaitingResult: update.awaitingResult,
      score: update.score,
      tacticalSummary: update.tacticalSummary || fixture.tacticalSummary,
    };
  });
}

/** True when overlaying `after` would change a result field on `before`. */
export function hasChangedResult(before: Fixture, after: Fixture): boolean {
  return (
    before.status !== after.status ||
    before.statusShort !== after.statusShort ||
    before.statusLong !== after.statusLong ||
    before.awaitingResult !== after.awaitingResult ||
    before.score?.home !== after.score?.home ||
    before.score?.away !== after.score?.away ||
    before.score?.halftimeHome !== after.score?.halftimeHome ||
    before.score?.halftimeAway !== after.score?.halftimeAway ||
    (after.tacticalSummary || before.tacticalSummary) !== before.tacticalSummary
  );
}
