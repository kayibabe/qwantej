import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { MatchVerdict } from '../../src/types/matchVerdict.ts';
import { updateJsonAtomic } from './atomicWrite.ts';
import { createTtlCache } from './cache.ts';

export const MATCH_VERDICT_ARCHIVE_SCHEMA = '1.0';

export interface MatchVerdictSnapshot {
  snapshotId: string;
  schemaVersion: string;
  dateIso: string;
  fixtureId: string;
  modelVersion: string;
  generatedAt: string;
  updatedAt: string;
  verdict: MatchVerdict;
}

export interface MatchVerdictArchiveFile {
  dateIso: string;
  createdAt: string;
  updatedAt: string;
  snapshots: MatchVerdictSnapshot[];
}

export function matchVerdictArchiveDir(): string {
  return (
    process.env.QWANTEJ_MATCH_VERDICT_DIR ??
    path.join(process.cwd(), 'data', 'match-verdicts')
  );
}

function fileFor(dateIso: string): string {
  return path.join(matchVerdictArchiveDir(), `${dateIso}.json`);
}

const cache = createTtlCache<MatchVerdictArchiveFile>(10 * 60 * 1000, 32);
export function clearMatchVerdictArchiveCache(): void {
  cache.clear();
}

export async function readMatchVerdictArchive(
  dateIso: string
): Promise<MatchVerdictArchiveFile | null> {
  const cached = cache.get(dateIso);
  if (cached) return cached;
  try {
    const raw = await fs.readFile(fileFor(dateIso), 'utf8');
    const parsed = JSON.parse(raw) as MatchVerdictArchiveFile;
    if (!parsed || !Array.isArray(parsed.snapshots)) return null;
    cache.set(dateIso, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function matchVerdictSnapshotId(dateIso: string, fixtureId: string, modelVersion: string): string {
  return `${dateIso}|${fixtureId}|${modelVersion}`;
}

export async function recordMatchVerdicts(
  dateIso: string,
  verdicts: Array<{ fixtureId: string; verdict: MatchVerdict }>,
  nowMs: number = Date.now()
): Promise<void> {
  if (verdicts.length === 0) return;
  const updatedAt = new Date(nowMs).toISOString();
  const file = await updateJsonAtomic<MatchVerdictArchiveFile>(
    fileFor(dateIso),
    { dateIso, createdAt: updatedAt, updatedAt, snapshots: [] },
    (previous) => {
      const snapshots = [...(Array.isArray(previous.snapshots) ? previous.snapshots : [])];
      for (const { fixtureId, verdict } of verdicts) {
        const snapshotId = matchVerdictSnapshotId(dateIso, fixtureId, verdict.modelVersion);
        const fresh: MatchVerdictSnapshot = {
          snapshotId,
          schemaVersion: MATCH_VERDICT_ARCHIVE_SCHEMA,
          dateIso,
          fixtureId,
          modelVersion: verdict.modelVersion,
          generatedAt: verdict.generatedAt ?? updatedAt,
          updatedAt,
          verdict,
        };
        const idx = snapshots.findIndex((s) => s.snapshotId === snapshotId);
        if (idx >= 0) snapshots[idx] = { ...fresh, generatedAt: snapshots[idx].generatedAt };
        else snapshots.push(fresh);
      }
      return {
        dateIso,
        createdAt: previous.createdAt ?? updatedAt,
        updatedAt,
        snapshots,
      };
    }
  );
  cache.set(dateIso, file);
}
