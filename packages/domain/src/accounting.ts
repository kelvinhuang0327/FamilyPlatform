import type { HouseholdId } from './household.js';

export type AccountingSourceSystem = 'family-platform';
export type AccountingSourceVersion = 2;
export type AccountingEntityType = 'transaction' | 'account-balance';
export type TransactionType = 'income' | 'expense';

export interface ImportBatchMetadata {
  id?: string;
  label?: string;
  sourceFileName?: string;
  importedAt?: number;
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

