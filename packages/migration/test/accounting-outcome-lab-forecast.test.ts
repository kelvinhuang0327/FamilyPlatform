import { deepStrictEqual, equal, match, ok, throws } from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CANDIDATE_ALPHAS,
  evaluateForecastAgainstHoldout,
  FORECAST_MODEL_ID,
  forecastRecursively,
  generateSyntheticMonthlySpendingDataset,
  meanAbsoluteError,
  runRetrainingComparison,
  symmetricMeanAbsolutePercentageError,
  trainExponentialSmoothingModel,
  type MonthlySpendingObservation,
} from '../src/index.js';

describe('Accounting Outcome Lab — Forecasting & Retraining Comparison', () => {
  test('alpha selection evaluates all candidates (0.1..0.9) and applies lower-alpha tie-break', () => {
    equal(CANDIDATE_ALPHAS.length, 9);
    deepStrictEqual(CANDIDATE_ALPHAS, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]);

    // Flat constant series where every alpha achieves MAE = 0.
    // Lower-alpha tie-break rule requires alpha = 0.1 to be selected.
    const flatSeries: MonthlySpendingObservation[] = [
      { monthIndex: 1, monthLabel: 'M01', totalSpending: 2500 },
      { monthIndex: 2, monthLabel: 'M02', totalSpending: 2500 },
      { monthIndex: 3, monthLabel: 'M03', totalSpending: 2500 },
      { monthIndex: 4, monthLabel: 'M04', totalSpending: 2500 },
    ];

    const result = trainExponentialSmoothingModel(flatSeries);
    equal(result.ok, true);
    if (result.ok) {
      equal(result.model.modelId, FORECAST_MODEL_ID);
      equal(result.model.selectedAlpha, 0.1);
      equal(result.model.trainingRollingMae, 0);
      equal(result.model.sampleCount, 4);
    }
  });

  test('forecast recursion is deterministic and produces positive horizon length', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const trainingWindow = dataset.observations.slice(0, 18);
    const trained = trainExponentialSmoothingModel(trainingWindow);
    equal(trained.ok, true);
    if (!trained.ok) return;

    const forecast = forecastRecursively(trained.model, 6);
    equal(forecast.length, 6);
    // Exponential smoothing forecasts flat level walk
    for (const f of forecast) {
      equal(f, trained.model.finalLevel);
    }

    throws(
      () => forecastRecursively(trained.model, 0),
      { message: 'accounting-outcome-lab: horizonMonths must be a positive integer.' },
    );
  });

  test('meanAbsoluteError and symmetricMeanAbsolutePercentageError handle metrics and zeros safely', () => {
    const actuals = [100, 200, 300];
    const forecasts = [110, 190, 300];

    // MAE = (|10| + |-10| + 0) / 3 = 20 / 3
    const mae = meanAbsoluteError(actuals, forecasts);
    equal(mae.toFixed(4), (20 / 3).toFixed(4));

    // sMAPE = sum(|actual - forecast| / ((|actual| + |forecast|)/2)) / n * 100
    // d1 = 10 / (210/2) = 10 / 105 = 0.095238...
    // d2 = 10 / (390/2) = 10 / 195 = 0.051282...
    // d3 = 0 / 300 = 0
    const smape = symmetricMeanAbsolutePercentageError(actuals, forecasts);
    ok(Number.isFinite(smape));
    ok(smape > 0);

    // Zero handling check: pair of (0, 0) should yield 0 contribution without NaN
    const zeroActuals = [0, 0];
    const zeroForecasts = [0, 0];
    equal(symmetricMeanAbsolutePercentageError(zeroActuals, zeroForecasts), 0);
  });

  test('retraining comparison prevents data leakage and scores both models on shared final holdout', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const retrainingOutcome = runRetrainingComparison(dataset.observations);
    equal(retrainingOutcome.ok, true);
    if (!retrainingOutcome.ok) return;

    const { comparison } = retrainingOutcome;

    // Verify Leakage Prevention:
    // Original model trained strictly on M01-M12 (12 samples)
    equal(comparison.originalModel.trainingRange.startMonth, 1);
    equal(comparison.originalModel.trainingRange.endMonth, 12);
    equal(comparison.originalModel.sampleCount, 12);

    // Retrained model trained strictly on M01-M18 (18 samples)
    equal(comparison.retrainedModel.trainingRange.startMonth, 1);
    equal(comparison.retrainedModel.trainingRange.endMonth, 18);
    equal(comparison.retrainedModel.sampleCount, 18);

    // Shared Final Holdout Range is M19-M24 (6 samples)
    equal(comparison.finalHoldoutRange.startMonth, 19);
    equal(comparison.finalHoldoutRange.endMonth, 24);

    // Training ranges MUST NOT overlap final holdout
    ok(comparison.originalModel.trainingRange.endMonth < comparison.finalHoldoutRange.startMonth);
    ok(comparison.retrainedModel.trainingRange.endMonth < comparison.finalHoldoutRange.startMonth);

    // Metric Deltas & Classification
    ok(['improved', 'equal', 'regressed'].includes(comparison.mae.classification));
    ok(['improved', 'equal', 'regressed'].includes(comparison.smape.classification));
    equal(comparison.mae.absoluteDelta, comparison.retrainedEvaluation.mae - comparison.originalEvaluation.mae);
  });
});
