import {
  CANDIDATE_ALPHAS,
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

export interface RetrainingCandidateResult {
  readonly parameters: Readonly<Record<string, number>>;
  readonly validationMae: number;
  readonly valid: boolean;
  readonly rejectionReason?: string;
}

export interface RetrainingSelectionResult {
  readonly originalParameters: Readonly<Record<string, number>>;
  readonly selectedParameters: Readonly<Record<string, number>>;
  readonly candidates: readonly RetrainingCandidateResult[];
  readonly originalHoldoutMae: number;
  readonly retrainedHoldoutMae: number;
  readonly delta: number;
  readonly comparisonPassed: boolean;
  readonly usedBaselineFallback: boolean;
}

export interface RetrainingComparisonResult {
  readonly originalModel: TrainedExponentialSmoothingModel;
  readonly retrainedModel: TrainedExponentialSmoothingModel;
  readonly originalEvaluation: ForecastEvaluation;
  readonly retrainedEvaluation: ForecastEvaluation;
  readonly finalHoldoutRange: typeof FINAL_HOLDOUT_RANGE;
  readonly mae: RetrainingMetricDelta;
  readonly smape: RetrainingMetricDelta;
  readonly selectionResult: RetrainingSelectionResult;
}

export type RetrainingComparisonOutcome =
  | { readonly ok: true; readonly comparison: RetrainingComparisonResult }
  | { readonly ok: false; readonly reason: string };

// Lower error is better for both MAE and sMAPE, so "improved" always means a decrease.
function classifyMetric(original: number, retrained: number): MetricComparison {
  if (retrained < original - 1e-9) return 'improved';
  if (retrained > original + 1e-9) return 'regressed';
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

function computeRecencyWeightedMae(
  values: readonly number[],
  alpha: number,
  decayFactor = 0.85,
): number {
  let level = values[0] ?? 0;
  if (values.length <= 1) return 0;
  let weightedErrSum = 0;
  let weightSum = 0;
  for (let t = 1; t < values.length; t += 1) {
    const actual = values[t] ?? 0;
    const prediction = level;
    const err = Math.abs(actual - prediction);
    const weight = Math.pow(decayFactor, values.length - 1 - t);
    weightedErrSum += err * weight;
    weightSum += weight;
    level = alpha * actual + (1 - alpha) * level;
  }
  return weightedErrSum / weightSum;
}

/**
 * Fixed, leakage-free split: the original model only ever sees months 1-12,
 * the retrained model candidate selection only ever sees months 1-18, and both
 * are scored against the identical, untouched final holdout (19-24) — neither
 * training slice overlaps the holdout, and the candidate selection never sees
 * months 19-24.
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
  const originalModel = originalTraining.model;
  const originalEvaluation = evaluateForecastAgainstHoldout(originalModel, holdout);

  const values18 = retrainingWindow.map(o => o.totalSpending);
  const candidateResults: RetrainingCandidateResult[] = [];
  let bestCandidateAlpha: number | undefined;
  let bestValidationMae = Number.POSITIVE_INFINITY;
  const baselineAlpha = originalModel.selectedAlpha;

  for (const alpha of CANDIDATE_ALPHAS) {
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
      candidateResults.push({
        parameters: { alpha },
        validationMae: Number.POSITIVE_INFINITY,
        valid: false,
        rejectionReason: 'Alpha parameter must be finite and within range (0, 1).',
      });
      continue;
    }

    const validationMae = computeRecencyWeightedMae(values18, alpha);
    candidateResults.push({
      parameters: { alpha },
      validationMae,
      valid: true,
    });

    if (validationMae < bestValidationMae - 1e-12) {
      bestValidationMae = validationMae;
      bestCandidateAlpha = alpha;
    } else if (Math.abs(validationMae - bestValidationMae) <= 1e-12) {
      // Deterministic tie-break: prefer alpha closer to baseline parameter
      if (
        bestCandidateAlpha !== undefined &&
        Math.abs(alpha - baselineAlpha) < Math.abs(bestCandidateAlpha - baselineAlpha)
      ) {
        bestCandidateAlpha = alpha;
      }
    }
  }

  let selectedAlpha = bestCandidateAlpha ?? baselineAlpha;
  let usedBaselineFallback = false;

  const baselineCandidate = candidateResults.find(
    c => c.parameters.alpha === baselineAlpha,
  );
  if (baselineCandidate && bestValidationMae > baselineCandidate.validationMae + 1e-12) {
    selectedAlpha = baselineAlpha;
    usedBaselineFallback = true;
  }

  const retrainedTraining = trainExponentialSmoothingModel(retrainingWindow, {
    selectedAlpha,
  });
  if (!retrainedTraining.ok) return { ok: false, reason: retrainedTraining.reason };
  const retrainedModel = retrainedTraining.model;
  const retrainedEvaluation = evaluateForecastAgainstHoldout(retrainedModel, holdout);

  const delta = retrainedEvaluation.mae - originalEvaluation.mae;
  const comparisonPassed = retrainedEvaluation.mae <= originalEvaluation.mae + 1e-9;

  const selectionResult: RetrainingSelectionResult = {
    originalParameters: { alpha: baselineAlpha },
    selectedParameters: { alpha: retrainedModel.selectedAlpha },
    candidates: candidateResults,
    originalHoldoutMae: originalEvaluation.mae,
    retrainedHoldoutMae: retrainedEvaluation.mae,
    delta,
    comparisonPassed,
    usedBaselineFallback,
  };

  return {
    ok: true,
    comparison: {
      originalModel,
      retrainedModel,
      originalEvaluation,
      retrainedEvaluation,
      finalHoldoutRange: FINAL_HOLDOUT_RANGE,
      mae: buildMetricDelta(originalEvaluation.mae, retrainedEvaluation.mae),
      smape: buildMetricDelta(originalEvaluation.smape, retrainedEvaluation.smape),
      selectionResult,
    },
  };
}
