import { deepStrictEqual, equal, match, ok } from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  canonicalDatasetSerialization,
  generateSyntheticMonthlySpendingDataset,
  hashMonthlySeries,
  OUTCOME_LAB_DATASET_ID,
  OUTCOME_LAB_MONTH_COUNT,
  validateMonthlySeries,
  type MonthlySpendingObservation,
} from '../src/index.js';

describe('Accounting Outcome Lab — Dataset & Chronological Validation', () => {
  test('generates exactly 24 chronological synthetic monthly observations', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    equal(dataset.datasetId, OUTCOME_LAB_DATASET_ID);
    equal(dataset.isSynthetic, true);
    equal(dataset.observations.length, OUTCOME_LAB_MONTH_COUNT);
    equal(dataset.observations.length, 24);

    for (let i = 0; i < dataset.observations.length; i += 1) {
      const obs = dataset.observations[i]!;
      equal(obs.monthIndex, i + 1);
      equal(obs.monthLabel, `M${String(i + 1).padStart(2, '0')}`);
      ok(obs.totalSpending > 0, `Spending at month ${obs.monthIndex} must be positive.`);
    }

    const validation = validateMonthlySeries(dataset.observations);
    equal(validation.ok, true);
  });

  test('dataset hash is deterministic and produces a 64-character SHA-256 hex string', () => {
    const dataset1 = generateSyntheticMonthlySpendingDataset();
    const dataset2 = generateSyntheticMonthlySpendingDataset();

    const hash1 = hashMonthlySeries(dataset1.observations);
    const hash2 = hashMonthlySeries(dataset2.observations);

    equal(hash1, hash2);
    equal(hash1.length, 64);
    match(hash1, /^[0-9a-f]{64}$/);

    const serialization = canonicalDatasetSerialization(dataset1.observations);
    ok(serialization.includes('M01'));
    ok(serialization.includes('M24'));
  });

  test('chronological validation rejects invalid, negative, missing, unsorted, duplicate-month, or non-finite inputs', () => {
    // Empty series
    equal(validateMonthlySeries([]).ok, false);

    // Non-finite value
    const nonFiniteSeries: MonthlySpendingObservation[] = [
      { monthIndex: 1, monthLabel: 'M01', totalSpending: Number.NaN },
    ];
    equal(validateMonthlySeries(nonFiniteSeries).ok, false);

    // Negative spending
    const negativeSeries: MonthlySpendingObservation[] = [
      { monthIndex: 1, monthLabel: 'M01', totalSpending: -100 },
    ];
    equal(validateMonthlySeries(negativeSeries).ok, false);

    // Duplicate month
    const duplicateSeries: MonthlySpendingObservation[] = [
      { monthIndex: 1, monthLabel: 'M01', totalSpending: 1000 },
      { monthIndex: 1, monthLabel: 'M01', totalSpending: 1200 },
    ];
    equal(validateMonthlySeries(duplicateSeries).ok, false);

    // Unsorted series
    const unsortedSeries: MonthlySpendingObservation[] = [
      { monthIndex: 2, monthLabel: 'M02', totalSpending: 1000 },
      { monthIndex: 1, monthLabel: 'M01', totalSpending: 1200 },
    ];
    equal(validateMonthlySeries(unsortedSeries).ok, false);

    // Missing month (e.g. 1 then 3; interpolation is forbidden)
    const missingMonthSeries: MonthlySpendingObservation[] = [
      { monthIndex: 1, monthLabel: 'M01', totalSpending: 1000 },
      { monthIndex: 3, monthLabel: 'M03', totalSpending: 1200 },
    ];
    const missingValidation = validateMonthlySeries(missingMonthSeries);
    equal(missingValidation.ok, false);
    if (!missingValidation.ok) {
      ok(missingValidation.reason.includes('interpolation is not permitted'));
    }
  });
});
