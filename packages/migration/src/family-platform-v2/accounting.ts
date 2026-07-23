import type { TransactionType } from '@family-platform/domain';

export interface LegacyTransactionV2 {
  id: string;
  date: string;
  type: TransactionType;
  amount: number;
  bank: string;
  member: string;
  mainCategory: string;
  subCategory: string;
  description: string;
  balance?: number;
  importBatchId?: string;
  importBatchLabel?: string;
  importSourceFileName?: string;
  importBatchImportedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface LegacyAccountBalanceV2 {
  id: string;
  date: string;
  accountType: string;
  accountNumber: string;
  currency: string;
  balance: number;
  importBatchId?: string;
  importBatchLabel?: string;
  importSourceFileName?: string;
  importBatchImportedAt?: number;
  createdAt: number;
}

export type LegacyRecordValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; messages: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isExactNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value === value.trim();

const isString = (value: unknown): value is string => typeof value === 'string';

const isOptionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === 'string';

const isOptionalNonEmptyString = (value: unknown): value is string | undefined =>
  value === undefined || isExactNonEmptyString(value);

const isOptionalFiniteNumber = (value: unknown): value is number | undefined =>
  value === undefined || isFiniteNumber(value);

export function isSupportedLegacyDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(?!0000)(\d{4})\/(\d{2})\/(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= (monthLengths[month - 1] ?? 0);
}

const validateSharedImportFields = (
  value: Record<string, unknown>,
  messages: string[],
): void => {
  if (!isOptionalNonEmptyString(value.importBatchId)) {
    messages.push('importBatchId must be a non-empty string when present.');
  }
  if (!isOptionalString(value.importBatchLabel)) {
    messages.push('importBatchLabel must be a string when present.');
  }
  if (!isOptionalString(value.importSourceFileName)) {
    messages.push('importSourceFileName must be a string when present.');
  }
  if (!isOptionalFiniteNumber(value.importBatchImportedAt)) {
    messages.push('importBatchImportedAt must be finite when present.');
  }
};

export function validateLegacyTransaction(
  input: unknown,
): LegacyRecordValidationResult<LegacyTransactionV2> {
  if (!isRecord(input)) return { ok: false, messages: ['Transaction must be an object.'] };
  const messages: string[] = [];

  if (!isExactNonEmptyString(input.id)) messages.push('id must be a stable non-empty string.');
  if (!isSupportedLegacyDate(input.date)) messages.push('date must be a real YYYY/MM/DD date.');
  if (input.type !== 'income' && input.type !== 'expense') {
    messages.push('type must be income or expense.');
  }
  if (!isFiniteNumber(input.amount) || input.amount <= 0) {
    messages.push('amount must be a finite positive magnitude.');
  }
  if (!isExactNonEmptyString(input.bank)) messages.push('bank must be a non-empty string.');
  if (!isExactNonEmptyString(input.member)) messages.push('member must be a non-empty string.');
  if (!isExactNonEmptyString(input.mainCategory)) {
    messages.push('mainCategory must be a non-empty string.');
  }
  if (!isString(input.subCategory)) messages.push('subCategory must be a string.');
  if (!isString(input.description)) messages.push('description must be a string.');
  if (!isOptionalFiniteNumber(input.balance)) messages.push('balance must be finite when present.');
  if (!isFiniteNumber(input.createdAt)) messages.push('createdAt must be finite.');
  if (!isFiniteNumber(input.updatedAt)) messages.push('updatedAt must be finite.');
  validateSharedImportFields(input, messages);

  return messages.length === 0
    ? { ok: true, value: input as unknown as LegacyTransactionV2 }
    : { ok: false, messages };
}
export function validateLegacyAccountBalance(
  input: unknown,
): LegacyRecordValidationResult<LegacyAccountBalanceV2> {
  if (!isRecord(input)) return { ok: false, messages: ['Account balance must be an object.'] };
  const messages: string[] = [];

  if (!isExactNonEmptyString(input.id)) messages.push('id must be a stable non-empty string.');
  if (!isSupportedLegacyDate(input.date)) messages.push('date must be a real YYYY/MM/DD date.');
  if (!isExactNonEmptyString(input.accountType)) {
    messages.push('accountType must be a non-empty string.');
  }
  if (!isString(input.accountNumber)) messages.push('accountNumber must be a string.');
  if (!isExactNonEmptyString(input.currency)) messages.push('currency must be a non-empty string.');
  if (!isFiniteNumber(input.balance)) messages.push('balance must be finite.');
  if (!isFiniteNumber(input.createdAt)) messages.push('createdAt must be finite.');
  validateSharedImportFields(input, messages);

  return messages.length === 0
    ? { ok: true, value: input as unknown as LegacyAccountBalanceV2 }
    : { ok: false, messages };
}
