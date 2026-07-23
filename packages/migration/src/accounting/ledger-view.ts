import type {
  AccountingLedger,
  AccountingLedgerView,
} from '@family-platform/domain';

export function projectAccountingLedgerView(
  ledger: AccountingLedger,
): AccountingLedgerView {
  return {
    transactions: ledger.transactions.map(transaction => ({
      transactionId: transaction.recordId,
      migrationRunId: transaction.migrationRunId,
      occurredOn: transaction.occurredOn,
      direction: transaction.direction,
      amount: transaction.sourceMagnitude,
      currency: transaction.currency,
    })),
    balances: ledger.balances.map(balance => ({
      balanceId: balance.recordId,
      migrationRunId: balance.migrationRunId,
      snapshotDate: balance.snapshotOn,
      currency: balance.sourceCurrency,
      balance: balance.sourceSignedBalance,
    })),
    migrationRuns: ledger.migrationRuns.map(run => ({
      migrationRunId: run.migrationRunId,
      status: run.status,
      createdAt: run.createdAt,
      committedTransactionCount: run.committedTransactionCount,
      committedBalanceCount: run.committedBalanceCount,
    })),
  };
}
