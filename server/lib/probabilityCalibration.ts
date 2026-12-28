import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  calibrationFamily,
  fitPlattCalibration,
  type ProbabilityCalibrator,
} from '../../src/framework/calibration.ts';
import { readArchivedSlate } from './slateArchive.ts';

const CALIBRATION_TTL_MS = 10 * 60 * 1000;
const MIN_FAMILY_ROWS = 100;
const MAX_SLOPE = 3;
const CACHE = new Map<
  string,
  { builtAt: number; value: Record<string, ProbabilityCalibrator> }
>();
const INFLIGHT = new Map<string, Promise<Record<string, ProbabilityCalibrator>>>();

interface Point {
  probability: number;
  outcome: 0 | 1;
}

function decisionDir(): string {
  return (
    process.env.QWANTEJ_FRAMEWORK_DECISIONS_DIR ??
    path.join(process.cwd(), 'data', 'framework-decisions')
  );
}

async function listDecisionDates(): Promise<string[]> {
  try {
    const names = await fs.readdir(decisionDir());
    return names
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .map((name) => name.slice(0, 10))
      .sort();
  } catch {
    return [];
  }
}

function settleSelection(selectionKey: string, home: number, away: number): 0 | 1 | null {
  const total = home + away;
  switch (selectionKey) {
    case '1X2-H':
      return home > away ? 1 : 0;
    case '1X2-A':
      return away > home ? 1 : 0;
    case '1X2-D':
      return home === away ? 1 : 0;
    case 'BTTS-YES':
      return home > 0 && away > 0 ? 1 : 0;
    case 'BTTS-NO':
      return home > 0 && away > 0 ? 0 : 1;
    case 'DC-1X':
      return home >= away ? 1 : 0;
    case 'DC-X2':
      return away >= home ? 1 : 0;
    case 'DC-12':
      return home !== away ? 1 : 0;
    case 'DNB-1':
      return home > away ? 1 : home === away ? null : 0;
    case 'DNB-2':
      return away > home ? 1 : home === away ? null : 0;
    case 'GOALS-O0.5':
      return total >= 1 ? 1 : 0;
    case 'GOALS-U0.5':
      return total <= 0 ? 1 : 0;
    case 'GOALS-O1.5':
      return total >= 2 ? 1 : 0;
    case 'GOALS-U1.5':
      return total <= 1 ? 1 : 0;
    case 'GOALS-O2.5':
      return total >= 3 ? 1 : 0;
    case 'GOALS-U2.5':
      return total <= 2 ? 1 : 0;
    case 'GOALS-O3.5':
      return total >= 4 ? 1 : 0;
    case 'GOALS-U3.5':
      return total <= 3 ? 1 : 0;
    case 'GOALS-O4.5':
      return total >= 5 ? 1 : 0;
    case 'GOALS-U4.5':
      return total <= 4 ? 1 : 0;
    default:
      return null;
  }
}

export function computeProbabilityCalibration(
  rows: Array<{ selectionKey: string; pModel: number; outcome: 0 | 1; dateIso: string }>,
  cutoffDateIso: string
): Record<string, ProbabilityCalibrator> {
  const byFamily = new Map<string, Point[]>();
  let latestDate = '';
  for (const row of rows) {
    if (row.dateIso >= cutoffDateIso) continue;
    if (!Number.isFinite(row.pModel) || row.pModel <= 0 || row.pModel >= 1) continue;
    const family = calibrationFamily(row.selectionKey);
    const points = byFamily.get(family) ?? [];
    points.push({ probability: row.pModel, outcome: row.outcome });
    byFamily.set(family, points);
    if (row.dateIso > latestDate) latestDate = row.dateIso;
  }

  const out: Record<string, ProbabilityCalibrator> = {};
  for (const [family, points] of byFamily) {
    if (points.length < MIN_FAMILY_ROWS) continue;
    const fit = fitPlattCalibration(points);
    if (!fit) continue;
    if (!Number.isFinite(fit.slope) || fit.slope <= 0 || fit.slope > MAX_SLOPE) continue;
    if (!Number.isFinite(fit.intercept)) continue;
    out[family] = {
      algorithm: 'platt-logit-v1',
      fit,
      trainingCutoff: `${latestDate || cutoffDateIso}T23:59:59.999Z`,
      trainingRows: fit.n,
    };
  }
  return out;
}

async function loadRowsBefore(cutoffDateIso: string): Promise<
  Array<{ selectionKey: string; pModel: number; outcome: 0 | 1; dateIso: string }>
> {
  const dates = (await listDecisionDates()).filter((date) => date < cutoffDateIso);
  const rows: Array<{ selectionKey: string; pModel: number; outcome: 0 | 1; dateIso: string }> = [];
  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    const scores = new Map<string, { home: number; away: number }>();
    for (const fixture of slate.fixtures) {
      if (fixture.status !== 'Finished') continue;
      const home = fixture.score?.home;
      const away = fixture.score?.away;
      if (typeof home !== 'number' || typeof away !== 'number') continue;
      scores.set(fixture.id, { home, away });
    }
    if (scores.size === 0) continue;

    let decisions: Array<{ fixtureId: string; selectionKey: string; pModel: number | null }>;
    try {
      const raw = await fs.readFile(path.join(decisionDir(), `${dateIso}.json`), 'utf8');
      const parsed = JSON.parse(raw) as { decisions?: typeof decisions };
      decisions = Array.isArray(parsed?.decisions) ? parsed.decisions : [];
    } catch {
      continue;
    }
    for (const decision of decisions) {
      if (typeof decision.pModel !== 'number' || !Number.isFinite(decision.pModel)) continue;
      const score = scores.get(decision.fixtureId);
      if (!score) continue;
      const outcome = settleSelection(decision.selectionKey, score.home, score.away);
      if (outcome === null) continue;
      rows.push({
        selectionKey: decision.selectionKey,
        pModel: decision.pModel,
        outcome,
        dateIso,
      });
    }
  }
  return rows;
}

export async function loadProbabilityCalibration(
  cutoffDateIso: string
): Promise<Record<string, ProbabilityCalibrator>> {
  const rows = await loadRowsBefore(cutoffDateIso);
  return computeProbabilityCalibration(rows, cutoffDateIso);
}

/** Cached, single-flight, point-in-time probability calibrators (fit before cutoffDateIso). */
export function getProbabilityCalibration(
  cutoffDateIso: string,
  nowMs: number = Date.now()
): Promise<Record<string, ProbabilityCalibrator>> {
  const key = cutoffDateIso;
  const cached = CACHE.get(key);
  if (cached && nowMs - cached.builtAt < CALIBRATION_TTL_MS) {
    return Promise.resolve(cached.value);
  }
  const running = INFLIGHT.get(key);
  if (running) return running;
  const promise = loadProbabilityCalibration(cutoffDateIso)
    .then((value) => {
      CACHE.set(key, { builtAt: Date.now(), value });
      return value;
    })
    .finally(() => {
      INFLIGHT.delete(key);
    });
  INFLIGHT.set(key, promise);
  return promise;
}

export function clearProbabilityCalibrationCache(): void {
  CACHE.clear();
  INFLIGHT.clear();
}
