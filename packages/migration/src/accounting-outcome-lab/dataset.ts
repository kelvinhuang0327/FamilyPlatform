import { createHash } from 'node:crypto';

export const OUTCOME_LAB_DATASET_ID = 'accounting-outcome-lab-synthetic-monthly-spending-v1';
export const OUTCOME_LAB_MONTH_COUNT = 24;

const SYNTHETIC_SEED = 42;
const LCG_MULTIPLIER = 1_103_515_245;
const LCG_INCREMENT = 12_345;
const LCG_MODULUS = 2 ** 31;
const NOISE_RANGE = 401;
const NOISE_OFFSET = 200;
const BASE_SPENDING = 2_000;
const TREND_PER_MONTH = 15;

const SEASONAL_PATTERN_BY_MONTH_INDEX: readonly number[] = [
  -150, -100, -50, 0, 50, 100, 150, 200, 100, 50, 250, 300,
];

export interface MonthlySpendingObservation {
  readonly monthIndex: number;
  readonly monthLabel: string;
  readonly totalSpending: number;
}

export interface MonthlySpendingDataset {
  readonly datasetId: typeof OUTCOME_LAB_DATASET_ID;
  readonly isSynthetic: true;
  readonly observations: readonly MonthlySpendingObservation[];
}

const seasonalComponentFor = (monthIndexZeroBased: number): number => {
  const seasonal = SEASONAL_PATTERN_BY_MONTH_INDEX[monthIndexZeroBased % 12];
  if (seasonal === undefined) {
    throw new Error('accounting-outcome-lab: seasonal pattern index out of range.');
  }
  return seasonal;
};

/**
 * Deterministic linear-congruential generator (glibc rand() constants) seeded
 * with a fixed literal. Pure integer arithmetic — no Math.random, no wall clock —
 * so the same sequence reproduces identically across every run and machine.
 */
function* deterministicNoiseSequence(seed: number): Generator<number, never, void> {
  let state = seed;
  for (;;) {
    state = (LCG_MULTIPLIER * state + LCG_INCREMENT) % LCG_MODULUS;
    yield (state % NOISE_RANGE) - NOISE_OFFSET;
  }
}

export function generateSyntheticMonthlySpendingDataset(): MonthlySpendingDataset {
  const noise = deterministicNoiseSequence(SYNTHETIC_SEED);
  const observations: MonthlySpendingObservation[] = [];
  for (let i = 0; i < OUTCOME_LAB_MONTH_COUNT; i += 1) {
    const noiseValue = noise.next().value;
    const totalSpending =
      BASE_SPENDING + TREND_PER_MONTH * i + seasonalComponentFor(i) + noiseValue;
    observations.push({
      monthIndex: i + 1,
      monthLabel: `M${String(i + 1).padStart(2, '0')}`,
      totalSpending,
    });
  }
  return {
    datasetId: OUTCOME_LAB_DATASET_ID,
    isSynthetic: true,
    observations,
  };
}

export type DatasetValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export function validateMonthlySeries(
  observations: readonly MonthlySpendingObservation[],
): DatasetValidationResult {
  if (observations.length === 0) {
    return { ok: false, reason: 'Monthly series is empty.' };
  }
  const seenIndices = new Set<number>();
  let previousIndex: number | undefined;
  for (const observation of observations) {
    const { monthIndex, totalSpending } = observation;
    if (!Number.isFinite(totalSpending)) {
      return { ok: false, reason: `Non-finite spending value at month ${monthIndex}.` };
    }
    if (totalSpending < 0) {
      return { ok: false, reason: `Negative spending value at month ${monthIndex}.` };
    }
    if (seenIndices.has(monthIndex)) {
      return { ok: false, reason: `Duplicate month index ${monthIndex}.` };
    }
    seenIndices.add(monthIndex);
    if (previousIndex !== undefined && monthIndex <= previousIndex) {
      return {
        ok: false,
        reason: `Unsorted or non-chronological month index ${monthIndex} after ${previousIndex}.`,
      };
    }
    if (previousIndex !== undefined && monthIndex !== previousIndex + 1) {
      return {
        ok: false,
        reason: `Missing month between ${previousIndex} and ${monthIndex}; interpolation is not permitted.`,
      };
    }
    previousIndex = monthIndex;
  }
  return { ok: true };
}

export function canonicalDatasetSerialization(
  observations: readonly MonthlySpendingObservation[],
): string {
  return JSON.stringify(
    observations.map(o => [o.monthIndex, o.monthLabel, o.totalSpending]),
  );
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hashMonthlySeries(observations: readonly MonthlySpendingObservation[]): string {
  return sha256Hex(canonicalDatasetSerialization(observations));
}
