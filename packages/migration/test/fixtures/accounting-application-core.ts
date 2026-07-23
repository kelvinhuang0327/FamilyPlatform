import type {
  AccountingMigrationPreview,
  Clock,
  ResolvedAccountingMigrationPlan,
} from '@family-platform/domain';
import { planAccountingMigration } from '../../src/accounting/plan.js';
import { previewAccountingBackup } from '../../src/accounting/preview.js';
import { validAccountingBackupV2 } from './valid-accounting-backup-v2.js';

export const fixedClock: Clock = {
  now: () => 1_784_937_600_000,
};

export const explicitTransactionCurrencies = {
  'tx-income-1': 'TWD',
  'tx-expense-1': 'TWD',
} as const;

export const createSyntheticPreview = (
  householdId = 'household-alpha',
): AccountingMigrationPreview =>
  previewAccountingBackup(structuredClone(validAccountingBackupV2), householdId);

export const createResolvedSyntheticPlan = (
  householdId = 'household-alpha',
): ResolvedAccountingMigrationPlan => {
  const result = planAccountingMigration(
    createSyntheticPreview(householdId),
    explicitTransactionCurrencies,
  );
  if (result.status !== 'ready') {
    throw new Error('Synthetic Accounting fixture must produce a ready plan.');
  }
  return result.plan;
};
