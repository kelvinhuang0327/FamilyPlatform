import type {
  AccountingRollbackResult,
} from '@family-platform/domain';

export type RawRollbackSuccess = Extract<
  AccountingRollbackResult,
  { readonly status: 'rolled_back' | 'existing' }
>;

export const rawRollbackForbiddenKeys = [
  'run',
  'householdId',
  'sourceSystem',
  'sourceVersion',
  'sourceFingerprint',
  'createdAt',
  'committedTransactionCount',
  'committedBalanceCount',
  'transactions',
  'balances',
  'stack',
] as const;

export const createRawRollbackSuccess = (
  status: 'rolled_back' | 'existing' = 'rolled_back',
): RawRollbackSuccess => ({
  status,
  run: {
    migrationRunId: 'migration-run-private-source',
    householdId: 'household-private-source',
    sourceSystem: 'family-platform',
    sourceVersion: 2,
    sourceFingerprint: 'private-source-fingerprint',
    status: 'rolled_back',
    createdAt: 1_784_937_600_001,
    committedTransactionCount: 17,
    committedBalanceCount: 5,
  },
  removedTransactionCount: status === 'rolled_back' ? 17 : 0,
  removedBalanceCount: status === 'rolled_back' ? 5 : 0,
});
