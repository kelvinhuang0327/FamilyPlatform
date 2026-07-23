import type { TransactionType } from './accounting.js';
import type { MigrationRunStatus } from './accounting-migration.js';

export interface AccountingLedgerTransactionView {
  readonly transactionId: string;
  readonly migrationRunId: string;
  readonly occurredOn: string;
  readonly direction: TransactionType;
  readonly amount: number;
  readonly currency: string;
}

export interface AccountingLedgerBalanceView {
  readonly balanceId: string;
  readonly migrationRunId: string;
  readonly snapshotDate: string;
  readonly currency: string;
  readonly balance: number;
}

export interface AccountingLedgerMigrationRunView {
  readonly migrationRunId: string;
  readonly status: MigrationRunStatus;
  readonly createdAt: number;
  readonly committedTransactionCount: number;
  readonly committedBalanceCount: number;
}

export interface AccountingLedgerView {
  readonly transactions: AccountingLedgerTransactionView[];
  readonly balances: AccountingLedgerBalanceView[];
  readonly migrationRuns: AccountingLedgerMigrationRunView[];
}
