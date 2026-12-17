import { randomUUID } from 'node:crypto';
import type {
  Clock,
  CommittedImportedTransaction,
  HouseholdId,
  TransactionType,
} from '@family-platform/domain';
import { isSupportedLegacyDate } from '../family-platform-v2/accounting.js';
import type { AccountingMigrationRepository } from './repository.js';
import { isCurrencyCode, isExactMoneyAmount } from './money.js';

export interface AccountingTransactionInput {
  readonly date: string;
  readonly type: TransactionType;
  readonly amount: number;
  /** Explicit currency code; never defaulted (F12). */
  readonly currency: string;
  readonly bank: string;
  readonly member: string;
  readonly mainCategory: string;
  readonly subCategory: string;
  readonly description: string;
}

export interface AccountingTransactionOperation {
  readonly status: 'created' | 'updated' | 'deleted';
  readonly transactionId: string;
}

export type AccountingTransactionCoreResult =
  | { readonly status: 'success'; readonly value: AccountingTransactionOperation }
  | {
      readonly status: 'error';
      readonly code: 'invalid_transaction' | 'transaction_not_found' | 'accounting_operation_failed';
      readonly message: string;
    };

const TRANSACTION_INPUT_KEYS = [
  'date',
  'type',
  'amount',
  'currency',
  'bank',
  'member',
  'mainCategory',
  'subCategory',
  'description',
] as const;

const INVALID_TRANSACTION_MESSAGE = 'Enter a valid date, type, amount, currency, bank, member, category, and description.';
const TRANSACTION_NOT_FOUND_MESSAGE = 'The requested transaction is not available.';
const ACCOUNTING_OPERATION_FAILED_MESSAGE = 'The Accounting operation failed.';

type PlainObject = Record<string, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasExactKeys = (value: PlainObject, expected: readonly string[]): boolean => {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length
    && keys.every(key => typeof key === 'string' && expected.includes(key));
};

const isExactNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value === value.trim();

const isEditableTransactionInput = (value: unknown): value is AccountingTransactionInput => {
  if (!isPlainObject(value) || !hasExactKeys(value, TRANSACTION_INPUT_KEYS)) return false;
  return isSupportedLegacyDate(value.date)
    && (value.type === 'income' || value.type === 'expense')
    && isExactMoneyAmount(value.amount)
    && value.amount > 0
    && isCurrencyCode(value.currency)
    && isExactNonEmptyString(value.bank)
    && isExactNonEmptyString(value.member)
    && isExactNonEmptyString(value.mainCategory)
    && typeof value.subCategory === 'string'
    && typeof value.description === 'string';
};

const invalidTransaction = (): AccountingTransactionCoreResult => ({
  status: 'error',
  code: 'invalid_transaction',
  message: INVALID_TRANSACTION_MESSAGE,
});

const transactionNotFound = (): AccountingTransactionCoreResult => ({
  status: 'error',
  code: 'transaction_not_found',
  message: TRANSACTION_NOT_FOUND_MESSAGE,
});

const operationFailed = (): AccountingTransactionCoreResult => ({
  status: 'error',
  code: 'accounting_operation_failed',
  message: ACCOUNTING_OPERATION_FAILED_MESSAGE,
});

const validTransactionId = (value: unknown): value is string => isExactNonEmptyString(value);

const manualTransactionFor = (
  householdId: HouseholdId,
  input: AccountingTransactionInput,
  clock: Clock,
): { readonly run: {
  readonly migrationRunId: string;
  readonly householdId: HouseholdId;
  readonly sourceSystem: 'family-platform';
  readonly sourceVersion: 2;
  readonly sourceFingerprint: string;
  readonly status: 'committed';
  readonly createdAt: number;
  readonly committedTransactionCount: 1;
  readonly committedBalanceCount: 0;
}; readonly transaction: CommittedImportedTransaction } => {
  const mutationId = `manual-${randomUUID()}`;
  const migrationRunId = `family-platform:v2:${householdId}:crud:${mutationId}`;
  const legacyId = `${mutationId}:transaction`;
  const recordId = `${migrationRunId}:transaction:${legacyId}`;
  const run = {
    migrationRunId,
    householdId,
    sourceSystem: 'family-platform' as const,
    sourceVersion: 2 as const,
    sourceFingerprint: `accounting-crud:${mutationId}`,
    status: 'committed' as const,
    createdAt: clock.now(),
    committedTransactionCount: 1 as const,
    committedBalanceCount: 0 as const,
  };
  const transaction: CommittedImportedTransaction = {
    recordId,
    householdId,
    migrationRunId,
    legacyId,
    occurredOn: input.date,
    direction: input.type,
    sourceMagnitude: input.amount,
    currency: input.currency,
    sourceBankLabel: input.bank,
    sourceMemberLabel: input.member,
    sourceMainCategoryLabel: input.mainCategory,
    sourceSubCategoryLabel: input.subCategory,
    sourceDescription: input.description,
  };
  return { run, transaction };
};

export function createAccountingTransaction({
  repository,
  householdId,
  input,
  clock,
}: {
  readonly repository: AccountingMigrationRepository;
  readonly householdId: HouseholdId;
  readonly input: unknown;
  readonly clock: Clock;
}): AccountingTransactionCoreResult {
  if (!isEditableTransactionInput(input)) return invalidTransaction();

  try {
    const result = repository.transaction(transaction => {
      const manual = manualTransactionFor(householdId, input, clock);
      transaction.saveRun(manual.run);
      transaction.saveTransactions([manual.transaction]);
      return manual.transaction.recordId;
    });
    return {
      status: 'success',
      value: { status: 'created', transactionId: result },
    };
  } catch {
    return operationFailed();
  }
}
export function updateAccountingTransaction({
  repository,
  householdId,
  transactionId,
  input,
}: {
  readonly repository: AccountingMigrationRepository;
  readonly householdId: HouseholdId;
  readonly transactionId: unknown;
  readonly input: unknown;
}): AccountingTransactionCoreResult {
  if (!validTransactionId(transactionId) || !isEditableTransactionInput(input)) {
    return invalidTransaction();
  }

  try {
    const result = repository.transaction(transaction => {
      const existing = transaction.findTransactionById(householdId, transactionId);
      if (existing === undefined) return undefined;

      const updated: CommittedImportedTransaction = {
        ...existing,
        occurredOn: input.date,
        direction: input.type,
        sourceMagnitude: input.amount,
        currency: input.currency,
        sourceBankLabel: input.bank,
        sourceMemberLabel: input.member,
        sourceMainCategoryLabel: input.mainCategory,
        sourceSubCategoryLabel: input.subCategory,
        sourceDescription: input.description,
      };
      transaction.replaceTransaction(updated);
      return updated.recordId;
    });
    return result === undefined
      ? transactionNotFound()
      : { status: 'success', value: { status: 'updated', transactionId: result } };
  } catch {
    return operationFailed();
  }
}

export function deleteAccountingTransaction({
  repository,
  householdId,
  transactionId,
}: {
  readonly repository: AccountingMigrationRepository;
  readonly householdId: HouseholdId;
  readonly transactionId: unknown;
}): AccountingTransactionCoreResult {
  if (!validTransactionId(transactionId)) return invalidTransaction();

  try {
    const removed = repository.transaction(transaction =>
      transaction.removeTransactionById(householdId, transactionId));
    return removed === 0
      ? transactionNotFound()
      : { status: 'success', value: { status: 'deleted', transactionId } };
  } catch {
    return operationFailed();
  }
}
