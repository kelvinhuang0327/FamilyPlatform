import type {
  AccountingRollbackResult,
  AccountingRollbackSuccessView,
} from '@family-platform/domain';

type AccountingRollbackSuccessResult = Extract<
  AccountingRollbackResult,
  { readonly status: 'rolled_back' | 'existing' }
>;

export function projectAccountingRollbackView(
  result: AccountingRollbackSuccessResult,
): AccountingRollbackSuccessView {
  return {
    status: result.status,
    migrationRunId: result.run.migrationRunId,
    removedTransactionCount: result.removedTransactionCount,
    removedBalanceCount: result.removedBalanceCount,
  };
}
