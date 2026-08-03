import {
  evaluateForecastAgainstHoldout,
  trainExponentialSmoothingModel,
  type ForecastEvaluation,
  type TrainedExponentialSmoothingModel,
} from './forecast-model.js';
import { validateMonthlySeries, type MonthlySpendingObservation } from './dataset.js';

export const ORIGINAL_TRAINING_RANGE = { startMonth: 1, endMonth: 12 } as const;
export const RETRAINING_TRAINING_RANGE = { startMonth: 1, endMonth: 18 } as const;
export const FINAL_HOLDOUT_RANGE = { startMonth: 19, endMonth: 24 } as const;

export type MetricComparison = 'improved' | 'equal' | 'regressed';

export interface RetrainingMetricDelta {
  readonly original: number;
  readonly retrained: number;
  readonly absoluteDelta: number;
  readonly percentageDelta: number;
  readonly classification: MetricComparison;
}

export interface RetrainingComparisonResult {
  readonly originalModel: TrainedExponentialSmoothingModel;
  readonly retrainedModel: TrainedExponentialSmoothingModel;
  readonly originalEvaluation: ForecastEvaluation;
  readonly retrainedEvaluation: ForecastEvaluation;
  readonly finalHoldoutRange: typeof FINAL_HOLDOUT_RANGE;
  readonly mae: RetrainingMetricDelta;
  readonly smape: RetrainingMetricDelta;
}

export type RetrainingComparisonOutcome =
  | { readonly ok: true; readonly comparison: RetrainingComparisonResult }
  | { readonly ok: false; readonly reason: string };

// Lower error is better for both MAE and sMAPE, so "improved" always means a decrease.
function classifyMetric(original: number, retrained: number): MetricComparison {
  if (retrained < original) return 'improved';
  if (retrained > original) return 'regressed';
  return 'equal';
}

function buildMetricDelta(original: number, retrained: number): RetrainingMetricDelta {
  const absoluteDelta = retrained - original;
  const percentageDelta = original === 0 ? 0 : (absoluteDelta / original) * 100;
  return {
    original,
    retrained,
    absoluteDelta,
    percentageDelta,
    classification: classifyMetric(original, retrained),
  };
}

function sliceByMonthRange(
  observations: readonly MonthlySpendingObservation[],
  range: { readonly startMonth: number; readonly endMonth: number },
): readonly MonthlySpendingObservation[] {
  return observations.filter(
    o => o.monthIndex >= range.startMonth && o.monthIndex <= range.endMonth,
  );
}

/**
 * Fixed, leakage-free split: the original model only ever sees months 1-12,
 * the retrained model only ever sees months 1-18, and both are scored against
 * the identical, untouched final holdout (19-24) — neither training slice
 * overlaps the holdout, and the retrained slice never sees months 19-24.
 */
export function runRetrainingComparison(
  fullSeries: readonly MonthlySpendingObservation[],
): RetrainingComparisonOutcome {
  const validity = validateMonthlySeries(fullSeries);
  if (!validity.ok) return { ok: false, reason: validity.reason };

  const originalTrainingWindow = sliceByMonthRange(fullSeries, ORIGINAL_TRAINING_RANGE);
  const retrainingWindow = sliceByMonthRange(fullSeries, RETRAINING_TRAINING_RANGE);
  const holdout = sliceByMonthRange(fullSeries, FINAL_HOLDOUT_RANGE);

  if (holdout.length !== FINAL_HOLDOUT_RANGE.endMonth - FINAL_HOLDOUT_RANGE.startMonth + 1) {
    return { ok: false, reason: 'Dataset does not contain the full final holdout window.' };
  }

  const originalTraining = trainExponentialSmoothingModel(originalTrainingWindow);
  if (!originalTraining.ok) return { ok: false, reason: originalTraining.reason };

  const retrainedTraining = trainExponentialSmoothingModel(retrainingWindow);
  if (!retrainedTraining.ok) return { ok: false, reason: retrainedTraining.reason };

  const originalEvaluation = evaluateForecastAgainstHoldout(originalTraining.model, holdout);
  const retrainedEvaluation = evaluateForecastAgainstHoldout(retrainedTraining.model, holdout);

  return {
    ok: true,
    comparison: {
      originalModel: originalTraining.model,
      retrainedModel: retrainedTraining.model,
      originalEvaluation,
      retrainedEvaluation,
      finalHoldoutRange: FINAL_HOLDOUT_RANGE,
      mae: buildMetricDelta(originalEvaluation.mae, retrainedEvaluation.mae),
      smape: buildMetricDelta(originalEvaluation.smape, retrainedEvaluation.smape),
    },
  };
}
