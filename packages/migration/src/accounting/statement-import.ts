import { TextDecoder } from 'node:util';
import * as XLSX from 'xlsx';
import type { TransactionType } from '@family-platform/domain';
import { isSupportedLegacyDate } from '../family-platform-v2/accounting.js';
import { statementMinorUnits } from './statement-reconciliation.js';
import {
  extractAccountingPdfText,
  type AccountingPdfIssueCode,
} from './pdf-statement.js';

export const MAX_ACCOUNTING_STATEMENT_BYTES = 768 * 1024;
export const MAX_ACCOUNTING_STATEMENT_ROWS = 10_000;

export type AccountingStatementFormat = 'csv' | 'xlsx' | 'pdf';

export type AccountingStatementIssueCode =
  | 'unsupported_extension'
  | 'file_too_large'
  | 'empty_file'
  | 'malformed_csv'
  | 'malformed_xlsx'
  | 'too_many_rows'
  | 'missing_required_headers'
  | 'no_valid_transaction_sheet'
  | 'invalid_date'
  | 'invalid_amount'
  | 'invalid_reference'
  | 'unsupported_transaction_type'
  | 'missing_balance_date'
  | 'invalid_balance_date'
  | 'invalid_balance_account_identifier'
  | 'unsupported_balance_currency'
  | 'invalid_balance_amount'
  | 'unsupported_balance_record'
  | AccountingPdfIssueCode;

export interface AccountingStatementFileIssue {
  readonly code: AccountingStatementIssueCode;
  readonly reason: string;
}

export interface AccountingStatementRow {
  readonly rowNumber: number;
  readonly date: string;
  readonly type: TransactionType;
  readonly amount: number;
  readonly bank: string;
  readonly member: string;
  readonly mainCategory: string;
  readonly subCategory: string;
  readonly description: string;
  readonly runningBalance?: number;
  readonly accountId?: string;
  readonly currency?: string;
  readonly referenceId?: string;
}

export interface AccountingStatementRejectedRow {
  readonly rowNumber: number;
  readonly code: AccountingStatementIssueCode;
  readonly reason: string;
}

export interface AccountingStatementBalanceCandidate {
  readonly lineNumber: number;
  readonly date: string;
  readonly accountType: string;
  readonly accountNumber: string;
  readonly currency: string;
  readonly balance: number;
}

export interface AccountingStatementRejectedBalance {
  readonly lineNumber: number;
  readonly code: AccountingStatementIssueCode;
  readonly reason: string;
}

export interface AccountingStatementParseResult {
  readonly format: AccountingStatementFormat | undefined;
  readonly worksheetName?: string;
  readonly totalRowCount: number;
  readonly acceptedRows: readonly AccountingStatementRow[];
  readonly rejectedRows: readonly AccountingStatementRejectedRow[];
  readonly acceptedBalances: readonly AccountingStatementBalanceCandidate[];
  readonly rejectedBalances: readonly AccountingStatementRejectedBalance[];
  readonly fileIssues: readonly AccountingStatementFileIssue[];
  readonly bankCsv?: true;
  /** Bank-header statement in any format (CSV/XLSX/PDF): reconciliation is required. */
  readonly bankStatement?: true;
}

interface ParsedNumber {
  readonly value: number;
  readonly present: boolean;
  readonly issue?: AccountingStatementRejectedRow['code'];
}

type StatementMode = 'bank' | 'standard';

const BANK_KEYWORDS = ['交易日期', '摘要', '提款', '存款', '餘額'] as const;

const LEGACY_BALANCE_TYPES = ['臺幣活存', '台幣活存', '外幣活存'] as const;
const LEGACY_BALANCE_CURRENCIES = new Set([
  'TWD',
  'USD',
  'CNY',
  'AUD',
  'EUR',
  'JPY',
  'GBP',
  'HKD',
  'SGD',
  'CAD',
  'CHF',
  'NZD',
  'ZAR',
  'MXN',
  'SEK',
  'THB',
]);
const LEGACY_BALANCE_IDENTIFIER = /^\d+\*+\d+$/;
const LEGACY_BALANCE_AMOUNT = /^[\d,]+(?:\.\d+)?$/;
const LEGACY_BALANCE_ROW = /(臺幣活存|台幣活存|外幣活存)\s+(\S+)\s+(\S+)\s+(\S+)/;

const fileIssue = (
  code: AccountingStatementIssueCode,
  reason: string,
): AccountingStatementFileIssue => ({ code, reason });

const rejectedRow = (
  rowNumber: number,
  code: AccountingStatementIssueCode,
  reason: string,
): AccountingStatementRejectedRow => ({ rowNumber, code, reason });

const emptyResult = (
  format: AccountingStatementFormat | undefined,
  issue?: AccountingStatementFileIssue,
): AccountingStatementParseResult => ({
  format,
  totalRowCount: 0,
  acceptedRows: [],
  rejectedRows: [],
  acceptedBalances: [],
  rejectedBalances: [],
  fileIssues: issue === undefined ? [] : [issue],
});

const textValue = (value: unknown): string => {
  if (value === undefined || value === null) return '';
  return String(value).replace(/^\uFEFF/, '').trim();
};

const isBlankRow = (row: readonly unknown[]): boolean =>
  row.length === 0 || row.every(value => textValue(value) === '');

const isSupportedExtension = (
  fileName: string,
): AccountingStatementFormat | undefined => {
  const extension = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase();
  if (extension === 'csv') return 'csv';
  if (extension === 'xlsx') return 'xlsx';
  if (extension === 'pdf') return 'pdf';
  return undefined;
};

const csvRowStartLines = new WeakMap<readonly unknown[], number>();

const parseCsv = (text: string): readonly string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let lineNumber = 1;
  let rowStartLine = 1;

  const pushField = (): void => {
    row.push(field);
    field = '';
  };

  const pushRow = (): void => {
    pushField();
    if (!isBlankRow(row)) { csvRowStartLines.set(row, rowStartLine); rows.push(row); }
    row = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === undefined) continue;

    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += character;
        if (character === '\n' || (character === '\r' && text[index + 1] !== '\n')) lineNumber++;
      }
      continue;
    }

    if (character === '"') {
      if (field.trim() !== '') throw new Error('malformed_csv');
      field = '';
      inQuotes = true;
    } else if (character === ',') {
      pushField();
    } else if (character === '\r') {
      if (text[index + 1] === '\n') index += 1;
      pushRow();
      lineNumber++; rowStartLine = lineNumber;
    } else if (character === '\n') {
      pushRow();
      lineNumber++; rowStartLine = lineNumber;
    } else {
      field += character;
    }
  }

  if (inQuotes) throw new Error('malformed_csv');
  if (field.length > 0 || row.length > 0) pushRow();
  return rows;
};

const parseNumber = (
  value: unknown,
  { allowNegative = false }: { readonly allowNegative?: boolean } = {},
): ParsedNumber => {
  if (value === undefined || value === null || textValue(value) === '') {
    return { value: 0, present: false };
  }

  const parsed = typeof value === 'number'
    ? value
    : Number.parseFloat(textValue(value).replaceAll(',', '').replace(/\s/g, ''));
  if (!Number.isFinite(parsed) || (!allowNegative && parsed < 0)) {
    return { value: 0, present: true, issue: 'invalid_amount' };
  }
  return { value: parsed, present: true };
};

const normalizeRocDate = (value: unknown): string | undefined => {
  const match = /^(\d{3})\/(\d{1,2})\/(\d{1,2})$/.exec(textValue(value));
  if (match === null) return undefined;

  const year = Number(match[1]) + 1911;
  const month = match[2]?.padStart(2, '0');
  const day = match[3]?.padStart(2, '0');
  if (month === undefined || day === undefined) return undefined;

  const normalized = `${year}/${month}/${day}`;
  return isSupportedLegacyDate(normalized) ? normalized : undefined;
};

const normalizeStandardDate = (value: unknown): string | undefined => {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    const date = new Date(Math.round((value - 25569) * 86400 * 1000));
    if (Number.isNaN(date.getTime())) return undefined;
    const isoDate = date.toISOString().slice(0, 10).replaceAll('-', '/');
    return isSupportedLegacyDate(isoDate) ? isoDate : undefined;
  }

  const normalized = textValue(value).replaceAll('-', '/');
  return isSupportedLegacyDate(normalized) ? normalized : undefined;
};

const normalizeBalanceDate = (value: unknown): string | undefined => {
  const match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(textValue(value));
  if (match === null) return undefined;

  const year = match[1];
  const month = match[2]?.padStart(2, '0');
  const day = match[3]?.padStart(2, '0');
  if (year === undefined || month === undefined || day === undefined) return undefined;

  const normalized = `${year}/${month}/${day}`;
  return isSupportedLegacyDate(normalized) ? normalized : undefined;
};

const categorizeBankTransaction = (summary: string): { main: string; sub: string } => {
  const value = summary.toLowerCase();
  if (value.includes('薪資') || value.includes('薪水')) {
    return { main: '收入', sub: '薪資' };
  }
  if (value.includes('獎金') || value.includes('紅利')) {
    return { main: '收入', sub: '獎金' };
  }
  if (value.includes('匯款存入') || value.includes('轉帳存入')) {
    return { main: '收入', sub: '其他收入' };
  }
  if (value.includes('atm') || value.includes('提款')) {
    return { main: '提款', sub: '現金提款' };
  }
  if (value.includes('信用卡') || value.includes('卡款')) {
    return { main: '信用卡', sub: '信用卡繳款' };
  }
  if (value.includes('電信') || value.includes('遠傳') || value.includes('中華電')) {
    return { main: '生活費用', sub: '電信費' };
  }
  if (value.includes('管理費') || value.includes('房租')) {
    return { main: '居住', sub: '房租/管理費' };
  }
  if (value.includes('轉帳') || value.includes('跨行')) {
    return { main: '轉帳', sub: '銀行轉帳' };
  }
  if (value.includes('網結') || value.includes('購')) {
    return { main: '投資', sub: '外匯/投資' };
  }
  return { main: '其他', sub: '' };
};

const headerStrings = (header: readonly unknown[]): string[] => header.map(textValue);

const modeForHeader = (header: readonly unknown[]): StatementMode | undefined => {
  const headers = headerStrings(header);
  const bankMatches = BANK_KEYWORDS.filter(keyword =>
    headers.some(value => value.includes(keyword))).length;
  if (bankMatches >= 3) return 'bank';

  const hasDate = headers.some(value => value.includes('日期'));
  const hasDescription = headers.some(value => value.includes('說明'));
  const hasAmount = headers.some(value => value.includes('金額'));
  const hasType = headers.some(value => value.includes('類型'));
  return hasDate && hasDescription && hasAmount && hasType ? 'standard' : undefined;
};

const indexOfHeader = (
  header: readonly unknown[],
  predicate: (value: string) => boolean,
): number => headerStrings(header).findIndex(predicate);

const parseBankRows = (
  header: readonly unknown[],
  rows: readonly (readonly unknown[])[],
  // Bank-header rows are strict in every format: exact hundredths, one
  // positive side, retained running balance/account/currency/reference.
  // Only CSV additionally carries physical source line numbers.
  csvLineNumbers = false,
): { acceptedRows: AccountingStatementRow[]; rejectedRows: AccountingStatementRejectedRow[] } => {
  const dateIndex = indexOfHeader(header, value => value.includes('交易日期') || value.includes('日期'));
  const summaryIndex = indexOfHeader(header, value => value.includes('摘要'));
  const withdrawalIndex = indexOfHeader(header, value => value.includes('提款'));
  const depositIndex = indexOfHeader(header, value => value.includes('存款'));
  const remarkIndex = indexOfHeader(header, value => value.includes('備註') || value.includes('轉入帳戶'));
  const balanceIndex = indexOfHeader(header, value => value.includes('餘額'));
  const accountIndex = indexOfHeader(header, value => /^(帳號|帳戶|accountId)$/i.test(value));
  const currencyIndex = indexOfHeader(header, value => /^(幣別|currency)$/i.test(value));
  const referenceIndex = indexOfHeader(header, value => /^(交易編號|交易序號|參考編號|referenceId|transactionId)$/i.test(value));
  const acceptedRows: AccountingStatementRow[] = [];
  const rejectedRows: AccountingStatementRejectedRow[] = [];

  rows.forEach((row, rowIndex) => {
    const rowNumber = csvLineNumbers ? csvRowStartLines.get(row) ?? rowIndex + 2 : rowIndex + 2;
    const date = normalizeRocDate(row[dateIndex]);
    if (date === undefined) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_date', 'Date must be a valid ROC date such as 114/10/03.'));
      return;
    }

    const bankAmount = (value: unknown): ParsedNumber => {
      
      if (textValue(value) === '') return { value: 0, present: false };
      const minor = statementMinorUnits(value);
      return minor === undefined || minor < 0
        ? { value: 0, present: true, issue: 'invalid_amount' }
        : { value: minor / 100, present: true };
    };
    const withdrawal = bankAmount(row[withdrawalIndex]);
    const deposit = bankAmount(row[depositIndex]);
    if (withdrawal.issue !== undefined || deposit.issue !== undefined) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_amount', 'Withdrawal and deposit amounts must be finite, non-negative numbers.'));
      return;
    }

    if (withdrawal.value > 0 && deposit.value > 0) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_amount', 'A bank statement row cannot contain both a positive withdrawal and deposit.'));
      return;
    }
    const rawBalance = balanceIndex < 0 ? '' : textValue(row[balanceIndex]);
    const referenceId = referenceIndex >= 0 ? textValue(row[referenceIndex]) : '';
    if (referenceId.length > 120 || /[\u0000-\u001f]/.test(referenceId)) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_reference', 'Transaction reference must be at most 120 characters without control characters.'));
      return;
    }
    const runningBalance = rawBalance !== '' ? statementMinorUnits(rawBalance) : undefined;
    if (rawBalance !== '' && runningBalance === undefined) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_amount', 'Running balance must be a complete decimal with at most two decimal places.'));
      return;
    }

    const isIncome = deposit.value > 0;
    const amount = isIncome ? deposit.value : withdrawal.value;
    if (!Number.isFinite(amount) || amount <= 0 || (!withdrawal.present && !deposit.present)) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_amount', 'A row must contain one positive finite amount.'));
      return;
    }

    const summary = textValue(row[summaryIndex]);
    const remark = textValue(row[remarkIndex]);
    // Blank source cells are unknown; only an explicit reconciliation scope can bind them.
    const accountId = accountIndex >= 0 ? textValue(row[accountIndex]) : '';
    const currency = currencyIndex >= 0 ? textValue(row[currencyIndex]) : '';
    const category = categorizeBankTransaction(summary);
    acceptedRows.push({
      rowNumber,
      date,
      type: isIncome ? 'income' : 'expense',
      amount,
      bank: '玉山銀行',
      member: '家用',
      mainCategory: category.main,
      subCategory: category.sub,
      description: `${summary}${remark ? ` - ${remark}` : ''}`,
      ...(runningBalance === undefined ? {} : { runningBalance: runningBalance / 100 }),
      ...(accountId ? { accountId } : {}),
      ...(currency ? { currency } : {}),
      ...(referenceId ? { referenceId } : {}),
    });
  });

  return { acceptedRows, rejectedRows };
};

const parseStandardRows = (
  rows: readonly (readonly unknown[])[],
): { acceptedRows: AccountingStatementRow[]; rejectedRows: AccountingStatementRejectedRow[] } => {
  const acceptedRows: AccountingStatementRow[] = [];
  const rejectedRows: AccountingStatementRejectedRow[] = [];

  rows.forEach((row, rowIndex) => {
    const rowNumber = rowIndex + 2;
    const modernFormat = row.length >= 8;
    if (row.length < 7) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_amount', 'A standard transaction row is missing required columns.'));
      return;
    }

    const date = normalizeStandardDate(row[0]);
    if (date === undefined) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_date', 'Date must be a real YYYY/MM/DD date.'));
      return;
    }

    const amountIndex = modernFormat ? 6 : 5;
    const typeIndex = modernFormat ? 7 : 6;
    const parsedAmount = parseNumber(row[amountIndex], { allowNegative: true });
    if (parsedAmount.issue !== undefined || !parsedAmount.present || parsedAmount.value === 0) {
      rejectedRows.push(rejectedRow(rowNumber, 'invalid_amount', 'Amount must be a finite non-zero number.'));
      return;
    }

    const typeLabel = textValue(row[typeIndex]);
    if (typeLabel !== '' && typeLabel !== '收入' && typeLabel !== '支出') {
      rejectedRows.push(rejectedRow(rowNumber, 'unsupported_transaction_type', 'Transaction type must be 收入 or 支出.'));
      return;
    }

    const rawAmount = typeof row[amountIndex] === 'number'
      ? row[amountIndex] as number
      : Number.parseFloat(textValue(row[amountIndex]).replaceAll(',', '').replace(/\s/g, ''));
    const type: TransactionType = typeLabel === '收入'
      ? 'income'
      : typeLabel === '支出'
        ? 'expense'
        : rawAmount > 0
          ? 'income'
          : 'expense';

    acceptedRows.push({
      rowNumber,
      date,
      type,
      amount: Math.abs(rawAmount),
      bank: textValue(row[1]) || '現金',
      mainCategory: textValue(row[2]) || 'Uncategorized',
      subCategory: textValue(row[3]),
      description: textValue(row[4]),
      member: modernFormat ? textValue(row[5]) || '家用' : '家用',
    });
  });

  return { acceptedRows, rejectedRows };
};

const isPdfBankHeader = (line: string): boolean =>
  ['交易日期', '摘要', '提款', '存款'].every(keyword => line.includes(keyword));

const splitPdfDelimitedRow = (line: string, delimiter: '|' | '\t'): string[] =>
  line.split(delimiter).map(value => textValue(value));

const pdfNumericToken = /^([+-]?)([\d,]+(?:\.\d+)?)$/;

const parsePdfLegacyRow = (line: string): string[] | undefined => {
  const dateMatch = /^(\d{3,4}\/\d{1,2}\/\d{1,2})\s+(.+)$/.exec(line.trim());
  if (dateMatch === null) return undefined;

  const tokens = dateMatch[2]!.split(/\s+/).filter(Boolean);
  const amountIndex = tokens.findIndex(token => pdfNumericToken.test(token));
  if (amountIndex <= 0) return undefined;

  const amountToken = tokens[amountIndex]!;
  const amountMatch = pdfNumericToken.exec(amountToken);
  if (amountMatch === null) return undefined;
  const amount = Number.parseFloat(amountMatch[2]!.replaceAll(',', ''));
  if (!Number.isFinite(amount) || amount <= 0) return undefined;

  const summary = tokens.slice(0, amountIndex).join(' ').trim();
  if (summary === '') return undefined;

  const income = /薪資|薪水|獎金|紅利|存入|利息|匯款存入|轉帳存入/.test(summary);
  const expense = /提款|支出|扣款|稅|費|信用卡|轉帳|匯款/.test(summary);
  const sign = amountMatch[1];
  const isIncome = sign === '+' || (sign === '' && income && !expense);
  const isExpense = sign === '-' || (sign === '' && expense && !income);
  if (!isIncome && !isExpense) return undefined;

  return [
    dateMatch[1]!,
    summary,
    isExpense ? String(amount) : '',
    isIncome ? String(amount) : '',
    tokens.slice(amountIndex + 1).join(' '),
  ];
};

const parsePdfTextMatrix = (text: string): readonly (readonly unknown[])[] | undefined => {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return undefined;

  const bankHeaderIndex = lines.findIndex(isPdfBankHeader);
  if (bankHeaderIndex >= 0) {
    const headerLine = lines[bankHeaderIndex]!;
    const statementLines = lines.slice(bankHeaderIndex);
    if (headerLine.includes(',')) {
      try {
        const matrix = parseCsv(statementLines.join('\n'));
        if (matrix[0] !== undefined && modeForHeader(matrix[0]) !== undefined) return matrix;
      } catch {
        return undefined;
      }
    }

    const delimiter = headerLine.includes('|') ? '|' : headerLine.includes('\t') ? '\t' : undefined;
    if (delimiter !== undefined) {
      return statementLines.map(line => splitPdfDelimitedRow(line, delimiter));
    }

    const rows = statementLines.slice(1)
      .map(parsePdfLegacyRow)
      .filter((row): row is string[] => row !== undefined);
    return [
      ['交易日期', '摘要', '提款', '存款', '轉入帳戶/備註'],
      ...rows,
    ];
  }

  const firstCommaLine = lines.findIndex(line => line.includes(','));
  if (firstCommaLine >= 0) {
    try {
      const matrix = parseCsv(lines.slice(firstCommaLine).join('\n'));
      if (matrix[0] !== undefined && modeForHeader(matrix[0]) !== undefined) return matrix;
    } catch {
      return undefined;
    }
  }

  return undefined;
};

const parsePdfBalanceCandidates = (
  text: string,
): {
  readonly acceptedBalances: AccountingStatementBalanceCandidate[];
  readonly rejectedBalances: AccountingStatementRejectedBalance[];
} => {
  const lines = text.split(/\r?\n/);
  const balanceLines = lines
    .map((line, index) => ({ line: line.trim(), lineNumber: index + 1 }))
    .filter(({ line }) => LEGACY_BALANCE_TYPES.some(type => line.includes(type)));
  if (balanceLines.length === 0) {
    return { acceptedBalances: [], rejectedBalances: [] };
  }

  const dateLine = lines.find(line => line.includes('資料日期'));
  const dateMatch = dateLine === undefined
    ? undefined
    : /資料日期[：:]?\s*(\d{4}\/\d{1,2}\/\d{1,2})/.exec(dateLine);
  const balanceDate = normalizeBalanceDate(dateMatch?.[1]);
  const dateIssue: AccountingStatementRejectedBalance['code'] | undefined = dateLine === undefined
    ? 'missing_balance_date'
    : balanceDate === undefined
      ? 'invalid_balance_date'
      : undefined;
  const dateReason = dateIssue === 'missing_balance_date'
    ? 'A balance snapshot requires a 資料日期 field.'
    : 'The balance snapshot date must be a real YYYY/MM/DD date.';
  const acceptedBalances: AccountingStatementBalanceCandidate[] = [];
  const rejectedBalances: AccountingStatementRejectedBalance[] = [];

  for (const { line, lineNumber } of balanceLines) {
    const match = LEGACY_BALANCE_ROW.exec(line);
    if (dateIssue !== undefined) {
      rejectedBalances.push({ lineNumber, code: dateIssue, reason: dateReason });
      continue;
    }
    if (match === null) {
      rejectedBalances.push({
        lineNumber,
        code: 'unsupported_balance_record',
        reason: 'The balance row does not match a supported masked-account balance format.',
      });
      continue;
    }

    const accountType = match[1];
    const accountNumber = match[2];
    const currency = match[3];
    const rawBalance = match[4];
    if (
      accountType === undefined
      || accountNumber === undefined
      || currency === undefined
      || rawBalance === undefined
      || balanceDate === undefined
    ) {
      rejectedBalances.push({
        lineNumber,
        code: 'unsupported_balance_record',
        reason: 'The balance row does not contain the supported balance fields.',
      });
      continue;
    }
    if (!LEGACY_BALANCE_IDENTIFIER.test(accountNumber)) {
      rejectedBalances.push({
        lineNumber,
        code: 'invalid_balance_account_identifier',
        reason: 'The balance account identifier must remain masked by the source statement.',
      });
      continue;
    }
    if (!LEGACY_BALANCE_CURRENCIES.has(currency)) {
      rejectedBalances.push({
        lineNumber,
        code: 'unsupported_balance_currency',
        reason: 'The balance currency is not supported by the recovered statement contract.',
      });
      continue;
    }
    if (!LEGACY_BALANCE_AMOUNT.test(rawBalance)) {
      rejectedBalances.push({
        lineNumber,
        code: 'invalid_balance_amount',
        reason: 'The balance must be a finite non-negative number.',
      });
      continue;
    }

    const balance = Number.parseFloat(rawBalance.replaceAll(',', ''));
    if (!Number.isFinite(balance)) {
      rejectedBalances.push({
        lineNumber,
        code: 'invalid_balance_amount',
        reason: 'The balance must be a finite non-negative number.',
      });
      continue;
    }

    acceptedBalances.push({
      lineNumber,
      date: balanceDate,
      accountType,
      accountNumber,
      currency,
      balance,
    });
  }

  return { acceptedBalances, rejectedBalances };
};

const parseMatrix = (
  format: AccountingStatementFormat,
  worksheetName: string | undefined,
  matrix: readonly (readonly unknown[])[],
): AccountingStatementParseResult => {
  if (matrix.length === 0 || matrix[0] === undefined || isBlankRow(matrix[0])) {
    return {
      format,
      ...(worksheetName === undefined ? {} : { worksheetName }),
      totalRowCount: 0,
      acceptedRows: [],
      rejectedRows: [],
      acceptedBalances: [],
      rejectedBalances: [],
      fileIssues: [fileIssue('empty_file', 'The statement contains no header or transaction rows.')],
    };
  }

  const header = matrix[0];
  const mode = modeForHeader(header);
  if (mode === undefined) {
    return {
      format,
      ...(worksheetName === undefined ? {} : { worksheetName }),
      totalRowCount: 0,
      acceptedRows: [],
      rejectedRows: [],
      acceptedBalances: [],
      rejectedBalances: [],
      fileIssues: [fileIssue(
        format === 'xlsx' ? 'no_valid_transaction_sheet' : 'missing_required_headers',
        format === 'xlsx'
          ? 'The selected worksheet has no supported transaction header row.'
          : 'The statement is missing the supported transaction headers.',
      )],
    };
  }

  const headers = headerStrings(header);
  if (mode === 'bank' && (
    !headers.some(value => value.includes('交易日期') || value.includes('日期'))
    || !headers.some(value => value.includes('摘要'))
    || !headers.some(value => value.includes('提款'))
    || !headers.some(value => value.includes('存款'))
  )) {
    return {
      format,
      ...(worksheetName === undefined ? {} : { worksheetName }),
      totalRowCount: 0,
      acceptedRows: [],
      rejectedRows: [],
      acceptedBalances: [],
      rejectedBalances: [],
      fileIssues: [fileIssue('missing_required_headers', 'The bank statement is missing a required date, summary, withdrawal, or deposit header.')],
    };
  }

  const dataRows = matrix.slice(1).filter(row => !isBlankRow(row));
  const parsed = mode === 'bank'
    ? parseBankRows(header, dataRows, format === 'csv')
    : parseStandardRows(dataRows);
  return {
    format,
    ...(worksheetName === undefined ? {} : { worksheetName }),
    totalRowCount: dataRows.length,
    acceptedRows: parsed.acceptedRows,
    rejectedRows: parsed.rejectedRows,
    acceptedBalances: [],
    rejectedBalances: [],
    fileIssues: [],
    ...(mode === 'bank' ? { bankStatement: true as const } : {}),
    ...(format === 'csv' && mode === 'bank' ? { bankCsv: true as const } : {}),
  };
};

const parseXlsx = (
  bytes: Uint8Array,
): { readonly worksheetName: string | undefined; readonly matrix?: readonly (readonly unknown[])[]; readonly issue?: AccountingStatementFileIssue } => {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4B || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return { worksheetName: undefined, issue: fileIssue('malformed_xlsx', 'The XLSX workbook could not be read safely.') };
  }
  try {
    const workbook = XLSX.read(Buffer.from(bytes), { type: 'buffer', cellDates: false });
    if (workbook.SheetNames.length === 0) {
      return { worksheetName: undefined, issue: fileIssue('no_valid_transaction_sheet', 'The workbook has no worksheets.') };
    }
    const worksheetName = workbook.SheetNames.includes('Transactions')
      ? 'Transactions'
      : workbook.SheetNames[0];
    if (worksheetName === undefined) {
      return { worksheetName: undefined, issue: fileIssue('no_valid_transaction_sheet', 'The workbook has no transaction worksheet.') };
    }
    const worksheet = workbook.Sheets[worksheetName];
    if (worksheet === undefined) {
      return { worksheetName, issue: fileIssue('no_valid_transaction_sheet', 'The selected transaction worksheet is unavailable.') };
    }
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
      header: 1,
      raw: true,
      defval: '',
    }) as unknown[][];
    return { worksheetName, matrix };
  } catch {
    return { worksheetName: undefined, issue: fileIssue('malformed_xlsx', 'The XLSX workbook could not be read safely.') };
  }
};

export interface AccountingStatementInput {
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly password?: string;
}

export async function parseAccountingStatement({
  fileName,
  bytes,
  password,
}: AccountingStatementInput): Promise<AccountingStatementParseResult> {
  if (typeof fileName !== 'string' || fileName.trim() === '') {
    return emptyResult(undefined, fileIssue('unsupported_extension', 'A .csv, .xlsx, or .pdf file name is required.'));
  }

  const format = isSupportedExtension(fileName);
  if (format === undefined) {
    return emptyResult(undefined, fileIssue('unsupported_extension', 'Only .csv, .xlsx, and .pdf statements are supported.'));
  }
  if (!(bytes instanceof Uint8Array)) {
    return emptyResult(format, fileIssue('empty_file', 'The uploaded statement bytes are unavailable.'));
  }
  if (bytes.byteLength > MAX_ACCOUNTING_STATEMENT_BYTES) {
    return emptyResult(format, fileIssue('file_too_large', 'The statement exceeds the bounded import size limit.'));
  }
  if (bytes.byteLength === 0) {
    return emptyResult(format, fileIssue('empty_file', 'The statement is empty.'));
  }

  let matrix: readonly (readonly unknown[])[];
  let worksheetName: string | undefined;
  let acceptedBalances: readonly AccountingStatementBalanceCandidate[] = [];
  let rejectedBalances: readonly AccountingStatementRejectedBalance[] = [];
  if (format === 'csv') {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      matrix = parseCsv(text);
    } catch {
      return emptyResult(format, fileIssue('malformed_csv', 'The CSV statement could not be parsed safely.'));
    }
  } else if (format === 'xlsx') {
    const workbookResult = parseXlsx(bytes);
    if (workbookResult.issue !== undefined) {
      return {
        format,
        ...(workbookResult.worksheetName === undefined
          ? {}
          : { worksheetName: workbookResult.worksheetName }),
        totalRowCount: 0,
        acceptedRows: [],
        rejectedRows: [],
        acceptedBalances: [],
        rejectedBalances: [],
        fileIssues: [workbookResult.issue],
      };
    }
    matrix = workbookResult.matrix ?? [];
    worksheetName = workbookResult.worksheetName;
  } else {
    const extracted = await extractAccountingPdfText(bytes, password);
    if (extracted.issue !== undefined) {
      return emptyResult(format, fileIssue(extracted.issue.code, extracted.issue.reason));
    }
    const balanceResult = parsePdfBalanceCandidates(extracted.text ?? '');
    acceptedBalances = balanceResult.acceptedBalances;
    rejectedBalances = balanceResult.rejectedBalances;
    const pdfMatrix = parsePdfTextMatrix(extracted.text ?? '');
    if (pdfMatrix === undefined) {
      if (acceptedBalances.length > 0 || rejectedBalances.length > 0) {
        return {
          format,
          totalRowCount: 0,
          acceptedRows: [],
          rejectedRows: [],
          acceptedBalances,
          rejectedBalances,
          fileIssues: [],
        };
      }
      return emptyResult(format, fileIssue('missing_required_headers', 'The PDF does not contain supported statement headers.'));
    }
    matrix = pdfMatrix;
  }

  if (matrix.length > MAX_ACCOUNTING_STATEMENT_ROWS + 1) {
    return {
      format,
      ...(worksheetName === undefined ? {} : { worksheetName }),
      totalRowCount: 0,
      acceptedRows: [],
      rejectedRows: [],
      acceptedBalances,
      rejectedBalances,
      fileIssues: [fileIssue('too_many_rows', 'The statement exceeds the bounded row limit.')],
    };
  }

  const parsed = parseMatrix(format, worksheetName, matrix);
  return {
    ...parsed,
    acceptedBalances,
    rejectedBalances,
  };
}
