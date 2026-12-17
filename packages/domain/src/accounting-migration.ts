import type {
  AccountingPreviewIssue,
  AccountingSourceSystem,
  AccountingSourceVersion,
  ImportBatchMetadata,
  TransactionType,
} from './accounting.js';
import type { HouseholdId } from './household.js';

export type MigrationRunStatus = 'committed' | 'rolled_back';

export interface AccountingMigrationPlanIssue {
  code: 'PREVIEW_HAS_ERRORS' | 'TRANSACTION_CURRENCY_MISSING' | 'MONEY_AMOUNT_NOT_EXACT';
  path: string;
  message: string;
  legacyId?: string;
  previewIssues?: AccountingPreviewIssue[];
}

export interface ResolvedImportedTransaction {
  recordId: string;
  householdId: HouseholdId;
  migrationRunId: string;
  legacyId: string;
  occurredOn: string;
  direction: TransactionType;
  sourceMagnitude: number;
  sourceRunningBalance?: number;
  sourceReferenceId?: string;
  currency: string;
  sourceBankLabel: string;
  sourceMemberLabel: string;
  sourceMainCategoryLabel: string;
  sourceSubCategoryLabel: string;
  sourceDescription: string;
  sourceImportBatch?: ImportBatchMetadata;
}

export interface ResolvedImportedBalance {
  recordId: string;
  householdId: HouseholdId;
  migrationRunId: string;
  legacyId: string;
  snapshotOn: string;
  sourceAccountTypeLabel: string;
  sourceCurrency: string;
  sourceSignedBalance: number;
}

export interface ResolvedAccountingMigrationPlan {
  migrationRunId: string;
  householdId: HouseholdId;
  sourceSystem: AccountingSourceSystem;
  sourceVersion: AccountingSourceVersion;
  sourceFingerprint: string;
  transactions: ResolvedImportedTransaction[];
  balances: ResolvedImportedBalance[];
  statementFileFingerprint?: string;
  statementDuplicateGuard?: { readonly matchFingerprint: string };
}

export type AccountingMigrationPlanResult =
  | {
      status: 'ready';
      plan: ResolvedAccountingMigrationPlan;
      issues: [];
      committableTransactionCount: number;
      committableBalanceCount: number;
    }
  | {
      status: 'blocked';
      issues: AccountingMigrationPlanIssue[];
      committableTransactionCount: 0;
      committableBalanceCount: 0;
    };

export interface AccountingMigrationRun {
  migrationRunId: string;
  householdId: HouseholdId;
  sourceSystem: AccountingSourceSystem;
  sourceVersion: AccountingSourceVersion;
  sourceFingerprint: string;
  status: MigrationRunStatus;
  createdAt: number;
  committedTransactionCount: number;
  committedBalanceCount: number;
}

export interface CommittedImportedTransaction extends ResolvedImportedTransaction {}

export interface CommittedImportedBalance extends ResolvedImportedBalance {}

export type AccountingCommitResult =
  | {
      status: 'committed' | 'existing';
      run: AccountingMigrationRun;
      createdTransactionCount: number;
      createdBalanceCount: number;
    }
  | {
      status: 'failed';
      code: 'ATOMIC_COMMIT_FAILED';
      message: string;
    };

export type AccountingRollbackResult =
  | {
      status: 'rolled_back' | 'existing';
      run: AccountingMigrationRun;
      removedTransactionCount: number;
      removedBalanceCount: number;
    }
  | {
      status: 'not_found';
      householdId: HouseholdId;
      migrationRunId: string;
    }
  | {
      status: 'failed';
      code: 'ATOMIC_ROLLBACK_FAILED';
      message: string;
    };

export interface AccountingLedger {
  householdId: HouseholdId;
  transactions: CommittedImportedTransaction[];
  balances: CommittedImportedBalance[];
  migrationRuns: AccountingMigrationRun[];
}

export interface Clock {
  now(): number;
}
