/**
 * Walk-forward harness for the market base-rate blend (modelBlendLambda).
 *
 * The value gates run on pUsed = (1 − λ)·pFair + λ·pModel. The runtime default
 * is λ = 1 so genuine model-over-market edges can qualify; λ = 0 gates on
 * the book alone and is retained for audit. Any move away from the default
 * needs out-of-sample evidence — this harness is the gatekeeper.
 *
 * Protocol (purged only by matchday; no future data ever enters a fit):
 *
 *   1. Rows are settled framework decisions (pModel, pFair, odds, final
 *      score) grouped by matchday, in chronological order.
 *   2. An expanding window trains on matchdays 1..k and validates on k+1.
 *   3. On each training window λ* is chosen from a grid by lowest Brier of
 *      pUsed (ties prefer the smaller, more conservative λ).
 *   4. Validation reports calibration (Brier), the λ* choices, and the
 *      realized flat-stake ROI of picks that would have cleared the real
 *      gates (minEdge, minOdds, EV > 0, stressed EV > 0) — with a
 *      matchday-clustered bootstrap interval, because picks within a
 *      matchday share books and margins.
 *
 * Baselines on the same validation rows: λ = 0 (market only, audit baseline)
 * and λ = 1 (the raw-model runtime default).
 *
 * Usage:
 *   npx tsx scripts/walkforward.ts
 *   npx tsx scripts/walkforward.ts --min-train 6
 *   npx tsx scripts/walkforward.ts --json scripts/walkforward-results.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_FRAMEWORK_CONFIG } from '../src/framework/config.ts';
import {
  blendLogit,
  calibratePlattProbability,
  calibrationFamily,
  fitPlattCalibration,
  type PlattCalibrationFit,
} from '../src/framework/calibration.ts';
import { clusterRoiCi } from '../server/lib/roiPromotion.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DECISION_DIR = path.join(ROOT, 'data', 'framework-decisions');
const SLATE_DIR = path.join(ROOT, 'data', 'slates');

const args = process.argv.slice(2);
function argValue(flag: string, fallback: number): number {
  const index = args.indexOf(flag);
  if (index < 0) return fallback;
  const value = Number(args[index + 1]);
  return Number.isFinite(value) ? value : fallback;
}
const MIN_TRAIN = argValue('--min-train', 6);
const JSON_INDEX = args.indexOf('--json');
const LAMBDA_GRID = Array.from({ length: 21 }, (_, i) => i * 0.05);

interface Row {
  dateIso: string;
  fixtureId: string;
  market: string;
  pModel: number;
  pFair: number;
  odds: number;
  outcome: 0 | 1;
}

const cfg = DEFAULT_FRAMEWORK_CONFIG;

// ---------- settlement ----------

function settle(selectionKey: string, h: number, a: number): 'W' | 'L' | 'V' | null {
  const total = h + a;
  switch (selectionKey) {
    case '1X2-H': return h > a ? 'W' : 'L';
    case '1X2-A': return a > h ? 'W' : 'L';
    case '1X2-D': return h === a ? 'W' : 'L';
    case 'BTTS-YES': return h > 0 && a > 0 ? 'W' : 'L';
    case 'BTTS-NO': return h > 0 && a > 0 ? 'L' : 'W';
    case 'DC-1X': return h >= a ? 'W' : 'L';
    case 'DC-X2': return a >= h ? 'W' : 'L';
    case 'DNB-H': return h > a ? 'W' : h === a ? 'V' : 'L';
    case 'DNB-A': return a > h ? 'W' : h === a ? 'V' : 'L';
    case 'GOALS-O1.5': return total >= 2 ? 'W' : 'L';
    case 'GOALS-U1.5': return total <= 1 ? 'W' : 'L';
    case 'GOALS-O2.5': return total >= 3 ? 'W' : 'L';
    case 'GOALS-U2.5': return total <= 2 ? 'W' : 'L';
    default: return null;
  }
}

// ---------- loading ----------

function loadRows(): Row[] {
  const rows: Row[] = [];
  const files = fs.readdirSync(DECISION_DIR).filter((f) => f.endsWith('.json')).sort();
  for (const file of files) {
    const dateIso = file.replace('.json', '');
    const slatePath = path.join(SLATE_DIR, `${dateIso}.json`);
    if (!fs.existsSync(slatePath)) continue;
    const log = JSON.parse(fs.readFileSync(path.join(DECISION_DIR, file), 'utf8'));
    const slate = JSON.parse(fs.readFileSync(slatePath, 'utf8'));
    const fixtures = new Map<string, any>(slate.fixtures.map((f: any) => [f.id, f]));

    for (const d of log.decisions) {
      if (d.pModel == null || d.pFair == null || !(d.odds > 1)) continue;
      const fx = fixtures.get(d.fixtureId);
      if (fx?.status !== 'Finished') continue;
      const h = fx.score?.home;
      const a = fx.score?.away;
      if (typeof h !== 'number' || typeof a !== 'number') continue;
      const outcome = settle(d.selectionKey, h, a);
      if (outcome === null || outcome === 'V') continue;
      rows.push({
        dateIso,
        fixtureId: d.fixtureId,
        market: d.selectionKey,
        pModel: d.pModel,
        pFair: d.pFair,
        odds: d.odds,
        outcome: outcome === 'W' ? 1 : 0,
      });
    }
  }
  return rows;
}

// ---------- metrics ----------

const pUsed = (row: Row, lambda: number): number =>
  (1 - lambda) * row.pFair + lambda * row.pModel;

const marketFamily = (selectionKey: string): string => calibrationFamily(selectionKey);
const MIN_CALIBRATION_ROWS = 100;

type Calibrators = Map<string, PlattCalibrationFit>;

/** Fits one Platt map per market family, using only the supplied past rows. */
function fitCalibrators(rows: Row[]): Calibrators {
  const fits: Calibrators = new Map();
  const families = new Set(rows.map((row) => marketFamily(row.market)));
  for (const family of families) {
    const familyRows = rows.filter((row) => marketFamily(row.market) === family);
    if (familyRows.length < MIN_CALIBRATION_ROWS) continue;
    const fit = fitPlattCalibration(
      familyRows.map((row) => ({ probability: row.pModel, outcome: row.outcome }))
    );
    if (fit && fit.slope >= 0) fits.set(family, fit);
  }
  return fits;
}

function pCalibrated(row: Row, fits: Calibrators): number {
  const fit = fits.get(marketFamily(row.market));
  return fit ? calibratePlattProbability(row.pModel, fit) : row.pFair;
}

function pUsedCalibrated(row: Row, lambda: number, fits: Calibrators): number {
  return (1 - lambda) * row.pFair + lambda * pCalibrated(row, fits);
}

/**
 * Tunes lambda on the latest quarter of the training matchdays, with the
 * calibrator fitted only on the earlier three quarters. This inner temporal
 * split prevents lambda from being chosen on the calibrator's own outcomes.
 */
function chooseCalibratedLambda(train: Row[]): number {
  const dates = [...new Set(train.map((row) => row.dateIso))].sort();
  if (dates.length < 4) return 0;
  const split = Math.max(1, Math.floor(dates.length * 0.75));
  const fitDates = new Set(dates.slice(0, split));
  const tuneDates = new Set(dates.slice(split));
  const fits = fitCalibrators(train.filter((row) => fitDates.has(row.dateIso)));
  const tune = train.filter((row) => tuneDates.has(row.dateIso));
  if (fits.size === 0 || tune.length === 0) return 0;

  let best = 0;
  let bestBrier = Number.POSITIVE_INFINITY;
  for (const lambda of LAMBDA_GRID) {
    const score = brier(tune, (row) => pUsedCalibrated(row, lambda, fits));
    if (score < bestBrier - 1e-12) {
      bestBrier = score;
      best = lambda;
    }
  }
  return best;
}

function gatedCalibrated(rows: Row[], lambda: number, fits: Calibrators): Row[] {
  return rows.filter((row) => {
    const used = pUsedCalibrated(row, lambda, fits);
    const edgeUsed = used - row.pFair;
    const ev = used * row.odds - 1;
    const pStress = used - cfg.stressShrinkage * (used - row.pFair);
    const evStress = pStress * row.odds - 1;
    return (
      row.odds >= cfg.minOdds &&
      edgeUsed >= cfg.minEdge &&
      ev > 0 &&
      evStress > 0
    );
  });
}

const pUsedLogit = (row: Row, alpha: number): number =>
  blendLogit(row.pModel, row.pFair, alpha);

/**
 * Chooses the logit leash on the latest quarter of the training matchdays.
 * alpha is the only parameter, so the split is an out-of-sample check against
 * rows the validation fold will never see.
 */
function chooseLogitAlpha(train: Row[]): number {
  const dates = [...new Set(train.map((row) => row.dateIso))].sort();
  if (dates.length < 4) return 0;
  const split = Math.max(1, Math.floor(dates.length * 0.75));
  const tuneDates = new Set(dates.slice(split));
  const tune = train.filter((row) => tuneDates.has(row.dateIso));
  if (tune.length === 0) return 0;

  let best = 0;
  let bestBrier = Number.POSITIVE_INFINITY;
  for (const alpha of LAMBDA_GRID) {
    const score = brier(tune, (row) => pUsedLogit(row, alpha));
    if (score < bestBrier - 1e-12) {
      bestBrier = score;
      best = alpha;
    }
  }
  return best;
}

function gatedLogit(rows: Row[], alpha: number): Row[] {
  return rows.filter((row) => {
    const used = pUsedLogit(row, alpha);
    const edgeUsed = used - row.pFair;
    const ev = used * row.odds - 1;
    const pStress = used - cfg.stressShrinkage * (used - row.pFair);
    const evStress = pStress * row.odds - 1;
    return (
      row.odds >= cfg.minOdds &&
      edgeUsed >= cfg.minEdge &&
      ev > 0 &&
      evStress > 0
    );
  });
}

function roiSummaryLogit(rows: Row[], alpha: number): RoiSummary {
  if (rows.length === 0) {
    return { n: 0, wins: 0, roi: null, ci: [0, 0], meanClaimedEv: null };
  }
  const wins = rows.reduce((sum, row) => sum + row.outcome, 0);
  const roi =
    rows.reduce((sum, row) => sum + (row.outcome ? row.odds : 0), 0) /
      rows.length -
    1;
  const ci = clusterRoiCi(
    rows.map((row) => ({
      dateIso: row.dateIso,
      odds: row.odds,
      won: row.outcome === 1,
    })),
    2000
  );
  const meanClaimedEv =
    rows.reduce(
      (sum, row) => sum + (pUsedLogit(row, alpha) * row.odds - 1),
      0
    ) / rows.length;
  return { n: rows.length, wins, roi, ci, meanClaimedEv };
}

function roiSummaryCalibrated(
  rows: Row[],
  lambda: number,
  fits: Calibrators
): RoiSummary {
  if (rows.length === 0) {
    return { n: 0, wins: 0, roi: null, ci: [0, 0], meanClaimedEv: null };
  }
  const wins = rows.reduce((sum, row) => sum + row.outcome, 0);
  const roi = rows.reduce((sum, row) => sum + (row.outcome ? row.odds : 0), 0) / rows.length - 1;
  const ci = clusterRoiCi(
    rows.map((row) => ({ dateIso: row.dateIso, odds: row.odds, won: row.outcome === 1 })),
    2000
  );
  const meanClaimedEv =
    rows.reduce((sum, row) => sum + (pUsedCalibrated(row, lambda, fits) * row.odds - 1), 0) /
    rows.length;
  return { n: rows.length, wins, roi, ci, meanClaimedEv };
}

const brier = (rows: Row[], p: (row: Row) => number): number =>
  rows.length === 0
    ? Number.NaN
    : rows.reduce((sum, row) => sum + (p(row) - row.outcome) ** 2, 0) / rows.length;

function gated(rows: Row[], lambda: number): Row[] {
  return rows.filter((row) => {
    const used = pUsed(row, lambda);
    const edgeUsed = used - row.pFair;
    const ev = used * row.odds - 1;
    const pStress = used - cfg.stressShrinkage * (used - row.pFair);
    const evStress = pStress * row.odds - 1;
    return (
      row.odds >= cfg.minOdds &&
      edgeUsed >= cfg.minEdge &&
      ev > 0 &&
      evStress > 0
    );
  });
}

interface RoiSummary {
  n: number;
  wins: number;
  roi: number | null;
  ci: [number, number];
  meanClaimedEv: number | null;
}

function roiSummary(rows: Row[], lambda: number): RoiSummary {
  if (rows.length === 0) {
    return { n: 0, wins: 0, roi: null, ci: [0, 0], meanClaimedEv: null };
  }
  const wins = rows.reduce((sum, row) => sum + row.outcome, 0);
  const roi = rows.reduce((sum, row) => sum + (row.outcome ? row.odds : 0), 0) / rows.length - 1;
  const ci = clusterRoiCi(
    rows.map((row) => ({ dateIso: row.dateIso, odds: row.odds, won: row.outcome === 1 })),
    2000
  );
  const meanClaimedEv =
    rows.reduce((sum, row) => sum + (pUsed(row, lambda) * row.odds - 1), 0) / rows.length;
  return { n: rows.length, wins, roi, ci, meanClaimedEv };
}

function chooseLambda(train: Row[]): number {
  let best = LAMBDA_GRID[0];
  let bestBrier = Number.POSITIVE_INFINITY;
  for (const lambda of LAMBDA_GRID) {
    const score = brier(train, (row) => pUsed(row, lambda));
    if (score < bestBrier - 1e-12) {
      bestBrier = score;
      best = lambda;
    }
  }
  return best;
}

const pct = (x: number | null, d = 1): string =>
  x == null || Number.isNaN(x) ? '—' : (x * 100).toFixed(d) + '%';
const signed = (x: number | null, d = 1): string =>
  x == null || Number.isNaN(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%';

// ---------- main ----------

function main(): void {
  const rows = loadRows();
  const dates = [...new Set(rows.map((row) => row.dateIso))].sort();

  console.log('==================== WALK-FORWARD λ HARNESS ====================');
  console.log(
    `rows=${rows.length} (settled, model+fair priced) · matchdays=${dates.length} · ` +
    `min train matchdays=${MIN_TRAIN} · grid=${LAMBDA_GRID[0]}..${LAMBDA_GRID[LAMBDA_GRID.length - 1]} step 0.05`
  );

  if (dates.length <= MIN_TRAIN) {
    console.log('Not enough matchdays to walk forward. Collect more dates.');
    return;
  }

  interface Fold {
    validDate: string;
    trainRows: number;
    validRows: number;
    lambdaStar: number;
    trainBrierFair: number;
    validBrierFair: number;
    validBrierModel: number;
    validBrierUsed: number;
    gatedStar: RoiSummary;
    gatedOne: RoiSummary;
    calibratedLambdaStar: number;
    validBrierCalibrated: number;
    validBrierCalibratedUsed: number;
    gatedCalibratedStar: RoiSummary;
    logitAlphaStar: number;
    validBrierLogit: number;
    gatedLogitStar: RoiSummary;
  }
  const folds: Fold[] = [];
  const calibratedArtifacts = new Map<
    string,
    { lambda: number; fits: Calibrators }
  >();

  for (let k = MIN_TRAIN; k < dates.length; k++) {
    const trainDates = new Set(dates.slice(0, k));
    const validDate = dates[k];
    const train = rows.filter((row) => trainDates.has(row.dateIso));
    const valid = rows.filter((row) => row.dateIso === validDate);
    if (train.length === 0 || valid.length === 0) continue;

    const lambdaStar = chooseLambda(train);
    const calibratedLambdaStar = chooseCalibratedLambda(train);
    const fits = fitCalibrators(train);
    const logitAlphaStar = chooseLogitAlpha(train);
    calibratedArtifacts.set(validDate, { lambda: calibratedLambdaStar, fits });
    folds.push({
      validDate,
      trainRows: train.length,
      validRows: valid.length,
      lambdaStar,
      trainBrierFair: brier(train, (row) => row.pFair),
      validBrierFair: brier(valid, (row) => row.pFair),
      validBrierModel: brier(valid, (row) => row.pModel),
      validBrierUsed: brier(valid, (row) => pUsed(row, lambdaStar)),
      gatedStar: roiSummary(gated(valid, lambdaStar), lambdaStar),
      gatedOne: roiSummary(gated(valid, 1), 1),
      calibratedLambdaStar,
      validBrierCalibrated: brier(valid, (row) => pCalibrated(row, fits)),
      validBrierCalibratedUsed: brier(valid, (row) =>
        pUsedCalibrated(row, calibratedLambdaStar, fits)
      ),
      gatedCalibratedStar: roiSummaryCalibrated(
        gatedCalibrated(valid, calibratedLambdaStar, fits),
        calibratedLambdaStar,
        fits
      ),
      logitAlphaStar,
      validBrierLogit: brier(valid, (row) => pUsedLogit(row, logitAlphaStar)),
      gatedLogitStar: roiSummaryLogit(
        gatedLogit(valid, logitAlphaStar),
        logitAlphaStar
      ),
    });
  }

  console.log('\n---- per fold (validation matchday) ----');
  console.log(
    'date        train  valid  λ*    Brier fair / model / used      gated λ* n= ROI        gated λ=1 n= ROI'
  );
  for (const fold of folds) {
    const star = fold.gatedStar;
    const one = fold.gatedOne;
    console.log(
      `${fold.validDate}  ${String(fold.trainRows).padStart(5)}  ${String(fold.validRows).padStart(4)}  ` +
      `${fold.lambdaStar.toFixed(2)}  ` +
      `${fold.validBrierFair.toFixed(4)} / ${fold.validBrierModel.toFixed(4)} / ${fold.validBrierUsed.toFixed(4)}   ` +
      `${String(star.n).padStart(3)}  ${signed(star.roi).padStart(7)}   ` +
      `${String(one.n).padStart(3)}  ${signed(one.roi).padStart(7)}`
    );
  }

  console.log('\n---- Platt per market family, inner-fold λ (validation matchday) ----');
  console.log('date        λcal*  Brier calibrated / calibrated used   gated n= ROI');
  for (const fold of folds) {
    const star = fold.gatedCalibratedStar;
    console.log(
      `${fold.validDate}  ${fold.calibratedLambdaStar.toFixed(2)}   ` +
      `${fold.validBrierCalibrated.toFixed(4)} / ${fold.validBrierCalibratedUsed.toFixed(4)}` +
      `${String(star.n).padStart(12)}  ${signed(star.roi).padStart(8)}`
    );
  }

  console.log('\n---- logit market-anchored blend (validation matchday) ----');
  console.log('date        α*      Brier blend   gated n= ROI');
  for (const fold of folds) {
    const star = fold.gatedLogitStar;
    console.log(
      `${fold.validDate}  ${fold.logitAlphaStar.toFixed(2)}    ` +
        `${fold.validBrierLogit.toFixed(4)}` +
        `${String(star.n).padStart(12)}  ${signed(star.roi).padStart(8)}`
    );
  }

  // Aggregate validation rows (each matchday validated exactly once).
  const validatedDates = new Set(folds.map((fold) => fold.validDate));
  const validRows = rows.filter((row) => validatedDates.has(row.dateIso));
  const lambdaWins = new Map<number, number>();
  const calibratedLambdaWins = new Map<number, number>();
  const logitAlphaWins = new Map<number, number>();
  for (const fold of folds) {
    lambdaWins.set(fold.lambdaStar, (lambdaWins.get(fold.lambdaStar) ?? 0) + 1);
    calibratedLambdaWins.set(
      fold.calibratedLambdaStar,
      (calibratedLambdaWins.get(fold.calibratedLambdaStar) ?? 0) + 1
    );
    logitAlphaWins.set(
      fold.logitAlphaStar,
      (logitAlphaWins.get(fold.logitAlphaStar) ?? 0) + 1
    );
  }

  const starPicks = folds.flatMap((fold) => {
    const validDate = fold.validDate;
    return gated(validRows.filter((row) => row.dateIso === validDate), fold.lambdaStar);
  });
  const starPicksWithLambda = folds.flatMap((fold) =>
    gated(validRows.filter((row) => row.dateIso === fold.validDate), fold.lambdaStar).map(
      (row) => ({ row, lambda: fold.lambdaStar })
    )
  );
  const onePicks = gated(validRows, 1);
  const calibratedStarEntries = folds.flatMap((fold) => {
    const artifact = calibratedArtifacts.get(fold.validDate);
    if (!artifact) return [];
    return gatedCalibrated(
      validRows.filter((row) => row.dateIso === fold.validDate),
      artifact.lambda,
      artifact.fits
    ).map((row) => ({ row, ...artifact }));
  });
  const calibratedStarSummary = (() => {
    if (calibratedStarEntries.length === 0) {
      return { n: 0, wins: 0, roi: null, ci: [0, 0] as [number, number], meanClaimedEv: null };
    }
    const wins = calibratedStarEntries.reduce((sum, entry) => sum + entry.row.outcome, 0);
    const roi =
      calibratedStarEntries.reduce(
        (sum, entry) => sum + (entry.row.outcome ? entry.row.odds : 0),
        0
      ) / calibratedStarEntries.length - 1;
    const ci = clusterRoiCi(
      calibratedStarEntries.map((entry) => ({
        dateIso: entry.row.dateIso,
        odds: entry.row.odds,
        won: entry.row.outcome === 1,
      })),
      2000
    );
    const meanClaimedEv =
      calibratedStarEntries.reduce(
        (sum, entry) =>
          sum + (pUsedCalibrated(entry.row, entry.lambda, entry.fits) * entry.row.odds - 1),
        0
      ) / calibratedStarEntries.length;
    return { n: calibratedStarEntries.length, wins, roi, ci, meanClaimedEv };
  })();

  const logitStarEntries = folds.flatMap((fold) =>
    gatedLogit(
      validRows.filter((row) => row.dateIso === fold.validDate),
      fold.logitAlphaStar
    ).map((row) => ({ row, alpha: fold.logitAlphaStar }))
  );
  const logitStarSummary = (() => {
    if (logitStarEntries.length === 0) {
      return { n: 0, wins: 0, roi: null, ci: [0, 0] as [number, number], meanClaimedEv: null };
    }
    const wins = logitStarEntries.reduce((sum, entry) => sum + entry.row.outcome, 0);
    const roi =
      logitStarEntries.reduce(
        (sum, entry) => sum + (entry.row.outcome ? entry.row.odds : 0),
        0
      ) / logitStarEntries.length - 1;
    const ci = clusterRoiCi(
      logitStarEntries.map((entry) => ({
        dateIso: entry.row.dateIso,
        odds: entry.row.odds,
        won: entry.row.outcome === 1,
      })),
      2000
    );
    const meanClaimedEv =
      logitStarEntries.reduce(
        (sum, entry) =>
          sum + (pUsedLogit(entry.row, entry.alpha) * entry.row.odds - 1),
        0
      ) / logitStarEntries.length;
    return { n: logitStarEntries.length, wins, roi, ci, meanClaimedEv };
  })();

  console.log('\n---- aggregate over all validated matchdays ----');
  console.log(`validation rows: ${validRows.length} across ${validatedDates.size} matchdays`);
  console.log(`Brier  pFair (market):      ${brier(validRows, (row) => row.pFair).toFixed(4)}`);
  console.log(`Brier  pModel (raw model):  ${brier(validRows, (row) => row.pModel).toFixed(4)}`);
  console.log(
    `Brier  pUsed (fold λ*):      ${brier(validRows, (row) => {
      const fold = folds.find((f) => f.validDate === row.dateIso);
      return pUsed(row, fold?.lambdaStar ?? 0);
    }).toFixed(4)}`
  );
  const calibratedBrier = brier(validRows, (row) => {
    const artifact = calibratedArtifacts.get(row.dateIso);
    return artifact ? pCalibrated(row, artifact.fits) : row.pFair;
  });
  const calibratedUsedBrier = brier(validRows, (row) => {
    const artifact = calibratedArtifacts.get(row.dateIso);
    return artifact
      ? pUsedCalibrated(row, artifact.lambda, artifact.fits)
      : row.pFair;
  });
  const logitBrier = brier(validRows, (row) => {
    const fold = folds.find((entry) => entry.validDate === row.dateIso);
    return pUsedLogit(row, fold?.logitAlphaStar ?? 0);
  });
  console.log(`Brier  pCalibrated (fold): ${calibratedBrier.toFixed(4)}`);
  console.log(`Brier  pUsed (fold λcal*): ${calibratedUsedBrier.toFixed(4)}`);
  console.log(`Brier  pUsed (logit α*):   ${logitBrier.toFixed(4)}`);

  console.log('\nλ* chosen per fold:');
  for (const [lambda, count] of [...lambdaWins].sort((a, b) => a[0] - b[0])) {
    console.log(`  λ=${lambda.toFixed(2)}: ${count}/${folds.length} folds`);
  }
  console.log('\nλcal* chosen per fold (Platt, inner temporal split):');
  for (const [lambda, count] of [...calibratedLambdaWins].sort((a, b) => a[0] - b[0])) {
    console.log(`  λ=${lambda.toFixed(2)}: ${count}/${folds.length} folds`);
  }
  console.log('\nα* chosen per fold (logit market-anchored blend):');
  for (const [alpha, count] of [...logitAlphaWins].sort((a, b) => a[0] - b[0])) {
    console.log(`  α=${alpha.toFixed(2)}: ${count}/${folds.length} folds`);
  }

  const starSummary = (() => {
    if (starPicks.length === 0) return { n: 0, wins: 0, roi: null, ci: [0, 0] as [number, number], meanClaimedEv: null };
    const wins = starPicks.reduce((sum, row) => sum + row.outcome, 0);
    const roi = starPicks.reduce((sum, row) => sum + (row.outcome ? row.odds : 0), 0) / starPicks.length - 1;
    const ci = clusterRoiCi(
      starPicks.map((row) => ({ dateIso: row.dateIso, odds: row.odds, won: row.outcome === 1 })),
      2000
    );
    const meanClaimedEv =
      starPicksWithLambda.reduce(
        (sum, entry) => sum + (pUsed(entry.row, entry.lambda) * entry.row.odds - 1),
        0
      ) / starPicksWithLambda.length;
    return { n: starPicks.length, wins, roi, ci, meanClaimedEv };
  })();

  function printPicks(label: string, summary: RoiSummary): void {
    if (summary.n === 0) {
      console.log(`${label}: no picks cleared the gates`);
      return;
    }
    // clusterRoiCi already returns percentage points — format, don't rescale.
    console.log(
      `${label}: n=${summary.n} hit=${pct(summary.wins / summary.n)} ` +
      `ROI=${signed(summary.roi)} cluster95% CI=[${summary.ci[0].toFixed(1)}%, ${summary.ci[1].toFixed(1)}%] ` +
      `claimedEV=${signed(summary.meanClaimedEv)}`
    );
  }
  printPicks('gated picks under fold λ* ', starSummary);
  printPicks('gated picks under λ=1 (old)', roiSummary(onePicks, 1));
  printPicks('gated picks under fold λcal*', calibratedStarSummary);
  printPicks('gated picks under logit α*', logitStarSummary);
  console.log('gated picks under λ=0 (current default): by construction edgeUsed = 0, so none');

  console.log('\n---- verdict ----');
  const bestLambda = [...lambdaWins.entries()].sort((a, b) => b[1] - a[1])[0];
  const modelBrier = brier(validRows, (row) => row.pModel);
  const fairBrier = brier(validRows, (row) => row.pFair);
  if (modelBrier >= fairBrier) {
    console.log(
      `The raw model is still less calibrated than the market out of sample ` +
      `(Brier ${modelBrier.toFixed(4)} vs ${fairBrier.toFixed(4)}). λ stays 0.`
    );
  } else {
    console.log(
      `The raw model beats the market's Brier out of sample ` +
      `(${modelBrier.toFixed(4)} vs ${fairBrier.toFixed(4)}) — investigate raising λ.`
    );
  }
  if (bestLambda && bestLambda[0] === 0) {
    console.log(
      `Most folds chose λ=0 (${bestLambda[1]}/${folds.length}): the market remains the best base rate.`
    );
  } else if (bestLambda) {
    console.log(
      `Most folds chose λ=${bestLambda[0].toFixed(2)} (${bestLambda[1]}/${folds.length}) — ` +
      `check whether gated picks clear their clustered CI before changing the default.`
    );
  }
  if (starSummary.n > 0 && starSummary.ci[0] > 0) {
    console.log('Gated λ* picks show a positive clustered CI: evidence to consider raising λ.');
  } else if (starSummary.n > 0) {
    console.log(
      `Gated λ* picks: n=${starSummary.n}, clustered CI crosses zero — not enough evidence to raise λ.`
    );
  }
  if (calibratedUsedBrier >= fairBrier) {
    console.log(
      `Platt calibration does not beat the book out of sample ` +
      `(calibrated Brier ${calibratedBrier.toFixed(4)}, blended ${calibratedUsedBrier.toFixed(4)}, ` +
      `book ${fairBrier.toFixed(4)}). Keep λ=0.`
    );
  } else if (calibratedStarSummary.n === 0) {
    console.log(
      `Platt + inner-fold blending improves Brier (${calibratedUsedBrier.toFixed(4)} vs ` +
      `${fairBrier.toFixed(4)}) but produces no gated picks. Keep λ=0 pending more evidence.`
    );
  } else if (calibratedStarSummary.ci[0] > 0) {
    console.log(
      `Platt + inner-fold blending beats the book and its gated picks have a positive ` +
      `clustered CI: candidate for an explicit, versioned λ promotion.`
    );
  } else {
    console.log(
      `Platt + inner-fold blending beats the book on Brier, but gated-pick ROI ` +
      `(${signed(calibratedStarSummary.roi)}, CI ${calibratedStarSummary.ci[0].toFixed(1)}..` +
      `${calibratedStarSummary.ci[1].toFixed(1)}) does not clear zero. Keep λ=0.`
    );
  }
  if (logitBrier >= fairBrier) {
    console.log(
      `The logit market-anchored blend does not beat the book out of sample ` +
      `(Brier ${logitBrier.toFixed(4)} vs ${fairBrier.toFixed(4)}). Keep α=0.`
    );
  } else if (logitStarSummary.ci[0] > 0) {
    console.log(
      'Logit blend beats the book and its gated picks have a positive clustered ' +
      'CI: candidate for an explicit, versioned promotion.'
    );
  } else {
    console.log(
      `Logit blend beats the book on Brier, but gated-pick ROI ` +
      `(${signed(logitStarSummary.roi)}, CI ${logitStarSummary.ci[0].toFixed(1)}..` +
      `${logitStarSummary.ci[1].toFixed(1)}) does not clear zero. Keep α=0.`
    );
  }

  if (JSON_INDEX >= 0 && args[JSON_INDEX + 1]) {
    const out = {
      generatedAt: new Date().toISOString(),
      rows: rows.length,
      dates,
      minTrain: MIN_TRAIN,
      folds,
      aggregates: {
        validRows: validRows.length,
        brierFair: fairBrier,
        brierModel: modelBrier,
        brierCalibrated: calibratedBrier,
        brierCalibratedUsed: calibratedUsedBrier,
        lambdaWinCounts: Object.fromEntries(lambdaWins),
        calibratedLambdaWinCounts: Object.fromEntries(calibratedLambdaWins),
        logitAlphaWinCounts: Object.fromEntries(logitAlphaWins),
        gatedStar: starSummary,
        gatedLambdaOne: roiSummary(onePicks, 1),
        gatedCalibratedStar: calibratedStarSummary,
        gatedLogitStar: logitStarSummary,
        brierLogit: logitBrier,
      },
    };
    fs.writeFileSync(args[JSON_INDEX + 1], JSON.stringify(out, null, 2));
    console.log(`\nJSON written to ${args[JSON_INDEX + 1]}`);
  }
}

main();
