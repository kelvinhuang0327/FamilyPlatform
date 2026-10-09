import type { HouseholdId } from './household.js';

export type AccountingSourceSystem = 'family-platform';
export type AccountingSourceVersion = 2;
export type AccountingEntityType = 'transaction' | 'account-balance';
export type TransactionType = 'income' | 'expense';

export interface AccountingStatementScope {
  readonly accountId: string;
  readonly currency: string;
  readonly periodStart: string;
  readonly periodEnd: string;
}

export interface AccountingStatementReconciliation {
  readonly required: boolean;
  readonly status: 'matched' | 'mismatch' | 'insufficient_data';
  readonly scope?: AccountingStatementScope;
  readonly openingBalance: number | null;
  readonly sourceClosingBalance: number | null;
  readonly expectedClosingBalance: number | null;
  /** Source closing balance minus expected closing balance. */
  readonly difference: number | null;
  readonly depositTotal: number | null;
  readonly withdrawalTotal: number | null;
  readonly checkedRowCount: number;
  readonly firstMismatchRow?: {
    readonly rowNumber: number;
    readonly expectedBalance: number;
    readonly sourceBalance: number;
    readonly difference: number;
  };
  readonly reasons: readonly string[];
}

export interface ImportBatchMetadata {
  id?: string;
  label?: string;
  sourceFileName?: string;
  importedAt?: number;
  statementScope?: AccountingStatementScope;
}

export interface AccountingStatementDuplicateCheck {
  readonly status: 'not_checked' | 'no_candidates' | 'possible_duplicates' | 'source_already_imported';
  readonly possibleDuplicateCount: number;
  /** Binds confirmation to the exact compared candidate/ledger matches. */
  readonly matchFingerprint: string;
  readonly matches: readonly {
    readonly rowNumber: number;
    readonly existingTransactionId: string;
    readonly existingSourceFileName?: string;
    readonly reason: 'same_reference' | 'same_details' | 'incomplete_details';
  }[];
}

interface NormalizedAccountingItem {
  householdId: HouseholdId;
  sourceSystem: AccountingSourceSystem;
  sourceVersion: AccountingSourceVersion;
  legacyId: string;
  idempotencyKey: string;
}

export interface NormalizedTransactionPreview extends NormalizedAccountingItem {
  entityType: 'transaction';
  date: string;
  type: TransactionType;
  amount: number;
  bank: string;
  member: string;
  mainCategory: string;
  subCategory: string;
  description: string;
  runningBalance?: number;
  referenceId?: string;
  importBatch?: ImportBatchMetadata;
  createdAt: number;
  updatedAt: number;
}

export interface NormalizedAccountBalancePreview extends NormalizedAccountingItem {
  entityType: 'account-balance';
  date: string;
  accountType: string;
  accountNumber: string;
  currency: string;
  balance: number;
  importBatch?: ImportBatchMetadata;
  createdAt: number;
}

export type AccountingPreviewIssueCode =
  | 'INVALID_ENVELOPE'
  | 'UNSUPPORTED_FORMAT'
  | 'UNSUPPORTED_VERSION'
  | 'MISSING_ACCOUNTING_DOMAIN'
  | 'INVALID_COLLECTION'
  | 'INVALID_RECORD'
  | 'DUPLICATE_LEGACY_ID'
  | 'TRANSACTION_CURRENCY_UNRESOLVED';

export interface AccountingPreviewIssue {
  code: AccountingPreviewIssueCode;
  severity: 'error' | 'warning';
  path: string;
  message: string;
  entityType?: AccountingEntityType;
  legacyId?: string;
  index?: number;
}

export interface DuplicateAccountingRecord {
  entityType: AccountingEntityType;
  legacyId: string;
  firstIndex: number;
  duplicateIndex: number;
}

export interface RejectedAccountingRecord {
  entityType: AccountingEntityType;
  index: number;
  legacyId?: string;
  issues: AccountingPreviewIssue[];
}

export interface UnmappedAccountingField {
  entityType: 'transaction';
  legacyId: string;
  field: 'currency';
  reason: 'source-field-absent';
}

export interface AccountingPreviewCounts {
  acceptedTransactions: number;
  acceptedBalances: number;
  duplicateRecords: number;
  rejectedRecords: number;
  unmappedFields: number;
}

export interface AccountingMigrationPreview {
  householdId: HouseholdId;
  sourceSystem: AccountingSourceSystem;
  sourceVersion: AccountingSourceVersion;
  sourceFingerprint: string;
  acceptedTransactions: NormalizedTransactionPreview[];
  acceptedBalances: NormalizedAccountBalancePreview[];
  duplicates: DuplicateAccountingRecord[];
  rejectedItems: RejectedAccountingRecord[];
  unmappedFields: UnmappedAccountingField[];
  warnings: AccountingPreviewIssue[];
  issues: AccountingPreviewIssue[];
  counts: AccountingPreviewCounts;
  /** Computed from source rows and explicit scope by the trusted statement preview. */
  statementReconciliation?: AccountingStatementReconciliation;
  /** Original bytes-only statement fingerprint, for replay of historical unscoped imports. */
  statementFileFingerprint?: string;
  statementDuplicateCheck?: AccountingStatementDuplicateCheck;
}

export interface HouseholdBudget {
  readonly householdId: HouseholdId;
  readonly month: string;
  readonly amount: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface HouseholdBudgetInput {
  readonly month: string;
  readonly amount: number;
}

export interface AccountingBudgetProgress {
  readonly month: string;
  readonly budgetAmount: number;
  readonly spent: number;
  readonly remaining: number;
  readonly percent: number;
  readonly isOver: boolean;
  readonly overage: number;
}
