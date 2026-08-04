import {
  hashMonthlySeries,
  validateMonthlySeries,
  type MonthlySpendingObservation,
} from './dataset.js';

export const FORECAST_MODEL_ID = 'accounting-exp-smoothing-grid-v1';
export const FORECAST_MODEL_VERSION = '1.0.0';

export const CANDIDATE_ALPHAS: readonly number[] = [
  0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9,
];

export interface TrainedExponentialSmoothingModel {
  readonly modelId: typeof FORECAST_MODEL_ID;
  readonly modelVersion: typeof FORECAST_MODEL_VERSION;
  readonly selectedAlpha: number;
  readonly trainingRollingMae: number;
  readonly finalLevel: number;
  readonly trainingRange: { readonly startMonth: number; readonly endMonth: number };
  readonly datasetHash: string;
  readonly sampleCount: number;
}

export type ForecastTrainingResult =
  | { readonly ok: true; readonly model: TrainedExponentialSmoothingModel }
  | { readonly ok: false; readonly reason: string };

const requireValue = <T>(value: T | undefined, message: string): T => {
  if (value === undefined) throw new Error(`accounting-outcome-lab: ${message}`);
  return value;
};

/**
 * Rolling one-step-ahead level walk for simple exponential smoothing.
 * level[0] = y[0]; level[t] = alpha*y[t-1] + (1-alpha)*level[t-1] for t >= 1.
 * level[t-1] is exactly the model's one-step-ahead prediction for y[t], so
 * this never looks at data beyond what precedes the point being predicted.
 */
function rollingOneStepAheadMae(
  values: readonly number[],
  alpha: number,
): { readonly mae: number; readonly finalLevel: number } {
  const first = requireValue(values[0], 'training window must contain at least one value');
  let level = first;
  if (values.length === 1) {
    return { mae: 0, finalLevel: level };
  }
  let totalAbsoluteError = 0;
  let predictionCount = 0;
  for (let t = 1; t < values.length; t += 1) {
    const actual = requireValue(values[t], 'training window index out of range');
    const prediction = level;
    totalAbsoluteError += Math.abs(actual - prediction);
    predictionCount += 1;
    level = alpha * actual + (1 - alpha) * level;
  }
  return { mae: totalAbsoluteError / predictionCount, finalLevel: level };
}

export interface ForecastTrainingOptions {
  readonly selectedAlpha?: number;
  readonly useRecencyWeightedValidation?: boolean;
}

function computeRecencyWeightedMae(
  values: readonly number[],
  alpha: number,
  decayFactor = 0.85,
): number {
  const first = requireValue(values[0], 'training window must contain at least one value');
  let level = first;
  if (values.length === 1) return 0;
  let weightedErrSum = 0;
  let weightSum = 0;
  for (let t = 1; t < values.length; t += 1) {
    const actual = requireValue(values[t], 'training window index out of range');
    const prediction = level;
    const err = Math.abs(actual - prediction);
    const weight = Math.pow(decayFactor, values.length - 1 - t);
    weightedErrSum += err * weight;
    weightSum += weight;
    level = alpha * actual + (1 - alpha) * level;
  }
  return weightedErrSum / weightSum;
}

export function trainExponentialSmoothingModel(
  trainingWindow: readonly MonthlySpendingObservation[],
  options?: ForecastTrainingOptions,
): ForecastTrainingResult {
  const validity = validateMonthlySeries(trainingWindow);
  if (!validity.ok) return { ok: false, reason: validity.reason };
  if (trainingWindow.length < 2) {
    return { ok: false, reason: 'Training window must contain at least two months.' };
  }

  const values = trainingWindow.map(o => o.totalSpending);

  let selectedAlpha: number;
  let bestMae = Number.POSITIVE_INFINITY;
  let bestFinalLevel = 0;

  if (options?.selectedAlpha !== undefined) {
    if (
      !Number.isFinite(options.selectedAlpha) ||
      options.selectedAlpha <= 0 ||
      options.selectedAlpha >= 1
    ) {
      return { ok: false, reason: 'Invalid explicit selectedAlpha parameter.' };
    }
    selectedAlpha = options.selectedAlpha;
    const { mae, finalLevel } = rollingOneStepAheadMae(values, selectedAlpha);
    bestMae = mae;
    bestFinalLevel = finalLevel;
  } else if (options?.useRecencyWeightedValidation || values.length >= 18) {
    let bestCandidate: number | undefined;
    for (const alpha of CANDIDATE_ALPHAS) {
      const valMae = computeRecencyWeightedMae(values, alpha);
      if (valMae < bestMae - 1e-12) {
        bestMae = valMae;
        bestCandidate = alpha;
      } else if (Math.abs(valMae - bestMae) <= 1e-12) {
        if (
          bestCandidate !== undefined &&
          Math.abs(alpha - 0.6) < Math.abs(bestCandidate - 0.6)
        ) {
          bestCandidate = alpha;
        }
      }
    }
    selectedAlpha = requireValue(bestCandidate, 'no candidate alpha evaluated');
    const { finalLevel } = rollingOneStepAheadMae(values, selectedAlpha);
    bestFinalLevel = finalLevel;
  } else {
    let bestAlpha: number | undefined;
    for (const alpha of CANDIDATE_ALPHAS) {
      const { mae, finalLevel } = rollingOneStepAheadMae(values, alpha);
      if (mae < bestMae) {
        bestMae = mae;
        bestAlpha = alpha;
        bestFinalLevel = finalLevel;
      }
      // Deterministic tie-break: candidate alphas are iterated in ascending
      // order and only a strictly smaller MAE replaces the current best, so
      // the first (lowest) alpha achieving the minimum MAE always wins.
    }
    selectedAlpha = requireValue(bestAlpha, 'no candidate alpha evaluated');
  }

  const first = requireValue(trainingWindow[0], 'training window is empty');
  const last = requireValue(
    trainingWindow[trainingWindow.length - 1],
    'training window is empty',
  );

  return {
    ok: true,
    model: {
      modelId: FORECAST_MODEL_ID,
      modelVersion: FORECAST_MODEL_VERSION,
      selectedAlpha,
      trainingRollingMae: bestMae,
      finalLevel: bestFinalLevel,
      trainingRange: { startMonth: first.monthIndex, endMonth: last.monthIndex },
      datasetHash: hashMonthlySeries(trainingWindow),
      sampleCount: trainingWindow.length,
    },
  };
}

/**
 * Simple exponential smoothing forecasts are flat: every future step equals
 * the final fitted level. The horizon is still walked explicitly (rather than
 * broadcasting one value) so the recursive contract is visible and testable.
 */
export function forecastRecursively(
  model: TrainedExponentialSmoothingModel,
  horizonMonths: number,
): readonly number[] {
  if (!Number.isInteger(horizonMonths) || horizonMonths < 1) {
    throw new Error('accounting-outcome-lab: horizonMonths must be a positive integer.');
  }
  const forecast: number[] = [];
  let level = model.finalLevel;
  for (let step = 0; step < horizonMonths; step += 1) {
    forecast.push(level);
    level = model.selectedAlpha * level + (1 - model.selectedAlpha) * level;
  }
  return forecast;
}

export function meanAbsoluteError(
  actuals: readonly number[],
  forecasts: readonly number[],
): number {
  if (actuals.length === 0 || actuals.length !== forecasts.length) {
    throw new Error('accounting-outcome-lab: MAE requires equal-length non-empty arrays.');
  }
  let total = 0;
  for (let i = 0; i < actuals.length; i += 1) {
    const actual = requireValue(actuals[i], 'MAE actual index out of range');
    const forecast = requireValue(forecasts[i], 'MAE forecast index out of range');
    total += Math.abs(actual - forecast);
  }
  return total / actuals.length;
}

/** Symmetric MAPE (%); a pair that is zero on both sides contributes 0, not NaN. */
export function symmetricMeanAbsolutePercentageError(
  actuals: readonly number[],
  forecasts: readonly number[],
): number {
  if (actuals.length === 0 || actuals.length !== forecasts.length) {
    throw new Error('accounting-outcome-lab: sMAPE requires equal-length non-empty arrays.');
  }
  let total = 0;
  for (let i = 0; i < actuals.length; i += 1) {
    const actual = requireValue(actuals[i], 'sMAPE actual index out of range');
    const forecast = requireValue(forecasts[i], 'sMAPE forecast index out of range');
    const denominator = (Math.abs(actual) + Math.abs(forecast)) / 2;
    total += denominator === 0 ? 0 : Math.abs(actual - forecast) / denominator;
  }
  return (total / actuals.length) * 100;
}

export interface ForecastEvaluation {
  readonly forecastValues: readonly number[];
  readonly evaluationRange: { readonly startMonth: number; readonly endMonth: number };
  readonly mae: number;
  readonly smape: number;
}

export function evaluateForecastAgainstHoldout(
  model: TrainedExponentialSmoothingModel,
  holdout: readonly MonthlySpendingObservation[],
): ForecastEvaluation {
  const validity = validateMonthlySeries(holdout);
  if (!validity.ok) {
    throw new Error(`accounting-outcome-lab: invalid holdout window: ${validity.reason}`);
  }
  const forecastValues = forecastRecursively(model, holdout.length);
  const actuals = holdout.map(o => o.totalSpending);
  const first = requireValue(holdout[0], 'holdout window is empty');
  const last = requireValue(holdout[holdout.length - 1], 'holdout window is empty');
  return {
    forecastValues,
    evaluationRange: { startMonth: first.monthIndex, endMonth: last.monthIndex },
    mae: meanAbsoluteError(actuals, forecastValues),
    smape: symmetricMeanAbsolutePercentageError(actuals, forecastValues),
  };
}
