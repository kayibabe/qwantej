/**
 * Probability calibration for the framework.
 *
 * The framework's `pModel` is a model probability, not a betting probability.
 * A calibration slope below 1 means the model is overconfident in its tails:
 * a 0.90 is closer to 0.84 in observed outcomes. Before any edge threshold is
 * trusted, the probability should be shrunk toward the observed base rate.
 *
 * This module is deliberately pure and small: the ledger/archive joins live in
 * the scripts, so the same maths can be unit-tested and reused by a future
 * live calibration layer.
 */

export interface CalibrationPoint {
  /** Model probability, expected in [0, 1]. */
  probability: number;
  /** Realised outcome: 1 = win, 0 = loss. */
  outcome: 0 | 1;
}

export interface CalibrationFit {
  n: number;
  /** Observed win rate. */
  baseRate: number;
  /** OLS slope of outcome on probability. < 1 means overconfident. */
  slope: number;
  /** OLS intercept. `calibrated = intercept + slope * probability`. */
  intercept: number;
  brier: number;
  /** Brier score of the always-base-rate forecast. */
  brierBase: number;
  /** 1 - brier / brierBase. Positive means the model beats the base rate. */
  brierSkill: number | null;
  logLoss: number;
}

const EPSILON = 1e-6;

function clipProbability(probability: number): number {
  return Math.min(1 - EPSILON, Math.max(EPSILON, probability));
}

/** Mean Brier score for a set of probability/outcome pairs. */
export function brierScore(points: readonly CalibrationPoint[]): number | null {
  if (points.length === 0) return null;
  let sum = 0;
  for (const point of points) sum += (point.probability - point.outcome) ** 2;
  return sum / points.length;
}

/** Mean log loss, with probabilities clipped away from 0 and 1. */
export function logLoss(points: readonly CalibrationPoint[]): number | null {
  if (points.length === 0) return null;
  let sum = 0;
  for (const point of points) {
    const p = clipProbability(point.probability);
    sum -= point.outcome === 1 ? Math.log(p) : Math.log(1 - p);
  }
  return sum / points.length;
}

/**
 * Fits the linear calibration `outcome ≈ intercept + slope * probability`.
 *
 * This is a linear probability model, not a logistic regression: it is easy to
 * explain, needs no optimiser, and gives the shrinkage factor directly. With a
 * small sample the slope is noisy, so callers should report `n` alongside it.
 */
export function fitCalibration(
  points: readonly CalibrationPoint[]
): CalibrationFit | null {
  if (points.length < 2) return null;
  const n = points.length;
  let sumProbability = 0;
  let sumOutcome = 0;
  for (const point of points) {
    sumProbability += point.probability;
    sumOutcome += point.outcome;
  }
  const meanProbability = sumProbability / n;
  const baseRate = sumOutcome / n;

  let covariance = 0;
  let variance = 0;
  for (const point of points) {
    const dp = point.probability - meanProbability;
    covariance += dp * (point.outcome - baseRate);
    variance += dp * dp;
  }
  const slope = variance > 0 ? covariance / variance : 0;
  const intercept = baseRate - slope * meanProbability;

  const brier = brierScore(points) ?? 0;
  const brierBase = baseRate * (1 - baseRate);
  const brierSkill = brierBase > 0 ? 1 - brier / brierBase : null;
  const logLossValue = logLoss(points) ?? 0;

  return {
    n,
    baseRate,
    slope,
    intercept,
    brier,
    brierBase,
    brierSkill,
    logLoss: logLossValue,
  };
}

/** Applies a fitted calibration, clipped to a valid probability. */
export function calibrateProbability(
  probability: number,
  fit: CalibrationFit
): number {
  return clipProbability(fit.intercept + fit.slope * probability);
}

export interface PlattCalibrationFit {
  n: number;
  baseRate: number;
  /** Logistic slope on logit(pModel). Below 1 usually means overconfidence. */
  slope: number;
  /** Logistic intercept. */
  intercept: number;
}

/** Versioned fit provenance stored beside a calibrated decision probability. */
export interface ProbabilityCalibrator {
  algorithm: 'platt-logit-v1';
  fit: PlattCalibrationFit;
  /** No outcome observed at or after this instant may enter the fit. */
  trainingCutoff: string;
  trainingRows: number;
  /** Optional held-out metrics; never use in-sample Brier as validation. */
  validationBrier?: number;
  validationFairBrier?: number;
}

/**
 * Canonical family key for probability calibration.
 *
 * This must stay identical everywhere a calibrator is fitted or looked up.
 * It is the selection-key prefix (`BTTS-YES` -> `BTTS`, `GOALS-U2.5` -> `GOALS`,
 * `DC-X2` -> `DC`, `1X2-H` -> `1X2`), not the UI market type name.
 */
export function calibrationFamily(selectionKey: string): string {
  const prefix = selectionKey.split('-')[0]?.trim();
  return prefix ? prefix.toUpperCase() : selectionKey;
}

const logit = (probability: number): number => {
  const p = clipProbability(probability);
  return Math.log(p / (1 - p));
};

const sigmoid = (value: number): number => {
  if (value >= 0) {
    const exp = Math.exp(-value);
    return 1 / (1 + exp);
  }
  const exp = Math.exp(value);
  return exp / (1 + exp);
};

/**
 * Fits Platt scaling on the model's log-odds: sigmoid(a·logit(p) + b).
 *
 * A small L2 penalty on the slope keeps separated or thin samples finite.
 * The optimiser is deterministic Newton/IRLS with backtracking, so a fit is
 * reproducible in walk-forward folds and in the live assessment cache.
 */
export function fitPlattCalibration(
  points: readonly CalibrationPoint[],
  options: { regularization?: number; maxIterations?: number } = {}
): PlattCalibrationFit | null {
  const sample = points.filter(
    (point) =>
      Number.isFinite(point.probability) &&
      point.probability >= 0 &&
      point.probability <= 1 &&
      (point.outcome === 0 || point.outcome === 1)
  );
  if (sample.length < 2) return null;

  const n = sample.length;
  const baseRate = sample.reduce((sum, point) => sum + point.outcome, 0) / n;
  const xs = sample.map((point) => logit(point.probability));
  const variance = xs.reduce((sum, x) => {
    const mean = xs.reduce((acc, value) => acc + value, 0) / n;
    return sum + (x - mean) ** 2;
  }, 0);
  if (baseRate <= 0 || baseRate >= 1 || variance < 1e-12) {
    return { n, baseRate, slope: 0, intercept: logit(baseRate) };
  }

  const regularization = Math.max(0, options.regularization ?? 1e-3);
  const maxIterations = Math.max(1, options.maxIterations ?? 50);
  let slope = 0;
  let intercept = logit(baseRate);

  const objective = (a: number, b: number): number => {
    let loss = 0;
    for (let index = 0; index < n; index += 1) {
      const probability = sigmoid(a * xs[index] + b);
      const outcome = sample[index].outcome;
      loss -= outcome === 1
        ? Math.log(clipProbability(probability))
        : Math.log(clipProbability(1 - probability));
    }
    return loss + 0.5 * regularization * a * a;
  };

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    let gradientA = regularization * slope;
    let gradientB = 0;
    let hessianAA = regularization;
    let hessianAB = 0;
    let hessianBB = 1e-9;
    for (let index = 0; index < n; index += 1) {
      const x = xs[index];
      const probability = sigmoid(slope * x + intercept);
      const residual = probability - sample[index].outcome;
      const weight = Math.max(1e-9, probability * (1 - probability));
      gradientA += residual * x;
      gradientB += residual;
      hessianAA += weight * x * x;
      hessianAB += weight * x;
      hessianBB += weight;
    }

    const determinant = hessianAA * hessianBB - hessianAB * hessianAB;
    if (!Number.isFinite(determinant) || determinant <= 1e-12) break;
    const stepA = (hessianBB * gradientA - hessianAB * gradientB) / determinant;
    const stepB = (hessianAA * gradientB - hessianAB * gradientA) / determinant;
    if (Math.abs(stepA) + Math.abs(stepB) < 1e-8) break;

    const before = objective(slope, intercept);
    let stepScale = 1;
    let accepted = false;
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const nextA = Math.max(-12, Math.min(12, slope - stepScale * stepA));
      const nextB = Math.max(-40, Math.min(40, intercept - stepScale * stepB));
      if (objective(nextA, nextB) <= before + 1e-12) {
        slope = nextA;
        intercept = nextB;
        accepted = true;
        break;
      }
      stepScale *= 0.5;
    }
    if (!accepted) break;
  }

  return { n, baseRate, slope, intercept };
}

/** Applies a Platt fit without exposing exact 0 or 1 probabilities. */
export function calibratePlattProbability(
  probability: number,
  fit: PlattCalibrationFit
): number {
  return clipProbability(sigmoid(fit.slope * logit(probability) + fit.intercept));
}

/**
 * Market-anchored blend on the log-odds scale:
 *   p = sigmoid(logit(pFair) + alpha * (logit(pModel) - logit(pFair)))
 *
 * alpha = 0 is the book, alpha = 1 is the raw model. Unlike a linear blend it
 * stays a probability by construction and treats equal relative odds ratios
 * symmetrically, so a small alpha is an honest "short leash" on the model.
 */
export function blendLogit(
  pModel: number,
  pFair: number,
  alpha: number
): number {
  const bounded = Math.min(1, Math.max(0, alpha));
  const fair = clipProbability(pFair);
  const model = clipProbability(pModel);
  return clipProbability(
    sigmoid(logit(fair) + bounded * (logit(model) - logit(fair)))
  );
}

/** Expected value of a 1-unit win-only bet at decimal odds. */
export function expectedValue(probability: number, odds: number): number {
  return probability * odds - 1;
}

/** Shrink a probability toward the base rate by an explicit factor in [0, 1]. */
export function shrinkTowardBaseRate(
  probability: number,
  baseRate: number,
  factor: number
): number {
  const bounded = Math.min(1, Math.max(0, factor));
  return clipProbability(baseRate + bounded * (probability - baseRate));
}
