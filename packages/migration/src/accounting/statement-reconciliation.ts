import type {
  AccountingStatementReconciliation,
  AccountingStatementScope,
} from '@family-platform/domain';
import { isSupportedLegacyDate } from '../family-platform-v2/accounting.js';
import type { AccountingStatementParseResult } from './statement-import.js';
import { moneyMinorUnits } from './money.js';

export interface AccountingStatementReconciliationInput {
  readonly accountId?: string;
  readonly currency?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly openingBalance?: string | number;
  readonly closingBalance?: string | number;
}

/**
 * Backwards-compatible alias: the strict decimal parser now lives in
 * money.ts as the single canonical money boundary (ADR-0020).
 */
export const statementMinorUnits = moneyMinorUnits;

export function readStatementReconciliationInput(value: unknown): AccountingStatementReconciliationInput | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const fields = ['accountId', 'currency', 'periodStart', 'periodEnd', 'openingBalance', 'closingBalance'];
  if (Object.keys(record).some(key => !fields.includes(key))) return undefined;
  for (const [key, input] of Object.entries(record)) {
    if (key === 'openingBalance' || key === 'closingBalance') {
      if (typeof input !== 'string' && typeof input !== 'number') return undefined;
      if (typeof input === 'string' && input.length > 64) return undefined;
      if (typeof input === 'number' && !Number.isFinite(input)) return undefined;
    } else if (typeof input !== 'string' || input.length > 120 || /[\u0000-\u001f]/.test(input)) return undefined;
  }
  return { ...record } as AccountingStatementReconciliationInput;
}

const validPeriodDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && isSupportedLegacyDate(value.replaceAll('-', '/'));

export interface ReconcileStatementOptions {
  /** Force required even when the source is not a bank-header statement. */
  readonly required?: boolean;
  readonly hasUnparsedRows?: boolean;
}

/**
 * Reconcile any statement source (bank CSV/XLSX/PDF, standard rows with a
 * declared scope, or Backup v2 transactions) against an explicit scope and
 * opening/closing balances. Bank-header statements always require a match;
 * other sources require one when the caller declares reconciliation input.
 * Without a declaration the result is explicitly not required, never a
 * fabricated match.
 */
export function reconcileStatementRows(
  rows: readonly {
    readonly rowNumber: number;
    readonly date: string;
    readonly type: 'income' | 'expense';
    readonly amount: number;
    readonly runningBalance?: number;
    readonly accountId?: string;
    readonly currency?: string;
  }[],
  input: AccountingStatementReconciliationInput | undefined,
  options: ReconcileStatementOptions = {},
): AccountingStatementReconciliation {
  const required = options.required === true || input !== undefined;
  if (!required) return {
    required: false, status: 'insufficient_data', openingBalance: null, sourceClosingBalance: null,
    expectedClosingBalance: null, difference: null, depositTotal: null, withdrawalTotal: null,
    checkedRowCount: 0, reasons: ['reconciliation_not_requested'],
  };
  const reasons: string[] = [];
  const accountId = input?.accountId?.trim() ?? '';
  const currency = input?.currency?.trim() ?? '';
  const periodStart = input?.periodStart ?? '';
  const periodEnd = input?.periodEnd ?? '';
  const scope: AccountingStatementScope | undefined = accountId && /^[A-Z]{3}$/.test(currency)
    && validPeriodDate(periodStart) && validPeriodDate(periodEnd) && periodStart <= periodEnd
    ? { accountId, currency, periodStart, periodEnd } : undefined;
  const opening = statementMinorUnits(input?.openingBalance);
  const closing = statementMinorUnits(input?.closingBalance);
  if (!scope) reasons.push('missing_or_invalid_scope');
  if (opening === undefined) reasons.push('missing_or_invalid_opening_balance');
  if (closing === undefined) reasons.push('missing_or_invalid_closing_balance');
  if (options.hasUnparsedRows) reasons.push('unparsed_rows');
  if (!rows.length) reasons.push('no_transactions');
  let deposits = 0;
  let withdrawals = 0;
  let running = opening;
  let previousDate = '';
  let firstMismatchRow: AccountingStatementReconciliation['firstMismatchRow'];
  let checkedRowCount = 0;
  for (const row of rows) {
    const amount = statementMinorUnits(row.amount);
    const date = row.date.replaceAll('/', '-');
    if (scope && (date < scope.periodStart || date > scope.periodEnd)) reasons.push('outside_period');
    if (previousDate && date < previousDate) reasons.push('unordered_dates');
    previousDate = date;
    if (scope && row.accountId !== undefined && row.accountId !== scope.accountId) { reasons.push('account_mismatch'); continue; }
    if (scope && row.currency !== undefined && row.currency !== scope.currency) { reasons.push('currency_mismatch'); continue; }
    if (amount === undefined || amount <= 0) { reasons.push('invalid_amount'); continue; }
    if (row.type === 'income') deposits += amount;
    else withdrawals += amount;
    if (!Number.isSafeInteger(deposits) || !Number.isSafeInteger(withdrawals)
      || statementMinorUnits(deposits / 100) !== deposits || statementMinorUnits(withdrawals / 100) !== withdrawals) reasons.push('amount_overflow');
    if (running !== undefined) {
      running += row.type === 'income' ? amount : -amount;
      if (!Number.isSafeInteger(running) || statementMinorUnits(running / 100) !== running) {
        reasons.push('amount_overflow'); running = undefined;
      }
    }
    if (running !== undefined && row.runningBalance !== undefined) {
      const source = statementMinorUnits(row.runningBalance);
      if (source === undefined) reasons.push('invalid_running_balance');
      else {
        checkedRowCount++;
        if (!Number.isSafeInteger(source - running) || statementMinorUnits((source - running) / 100) !== source - running) {
          reasons.push('amount_overflow'); continue;
        }
        if (source !== running && firstMismatchRow === undefined) {
          firstMismatchRow = { rowNumber: row.rowNumber, expectedBalance: running / 100,
            sourceBalance: source / 100, difference: (source - running) / 100 };
        }
      }
    }
  }
  if (closing !== undefined && running !== undefined && (!Number.isSafeInteger(closing - running)
    || statementMinorUnits((closing - running) / 100) !== closing - running)) reasons.push('amount_overflow');
  const scopeInvalid = !required || !scope || reasons.some(reason =>
    ['account_mismatch', 'currency_mismatch', 'outside_period', 'unordered_dates', 'unparsed_rows', 'amount_overflow'].includes(reason));
  const difference = scopeInvalid || closing === undefined || running === undefined ? null : (closing - running) / 100;
  const incomplete = reasons.length > 0;
  const status = incomplete ? 'insufficient_data' : difference !== 0 || firstMismatchRow ? 'mismatch' : 'matched';
  return {
    required, status, ...(scope ? { scope } : {}),
    openingBalance: opening === undefined ? null : opening / 100,
    sourceClosingBalance: closing === undefined ? null : closing / 100,
    expectedClosingBalance: scopeInvalid || running === undefined ? null : running / 100,
    difference, depositTotal: !scopeInvalid && Number.isSafeInteger(deposits) ? deposits / 100 : null,
    withdrawalTotal: !scopeInvalid && Number.isSafeInteger(withdrawals) ? withdrawals / 100 : null, checkedRowCount,
    ...(!scopeInvalid && firstMismatchRow ? { firstMismatchRow } : {}), reasons: [...new Set(reasons)],
  };
}

export function reconcileStatement(
  parsed: AccountingStatementParseResult,
  input?: AccountingStatementReconciliationInput,
): AccountingStatementReconciliation {
  return reconcileStatementRows(parsed.acceptedRows, input, {
    required: parsed.bankStatement === true || parsed.bankCsv === true,
    hasUnparsedRows: parsed.fileIssues.length > 0 || parsed.rejectedRows.length > 0,
  });
}

/** Backwards-compatible name; bank statements in every format reconcile. */
export const reconcileBankCsv = reconcileStatement;
