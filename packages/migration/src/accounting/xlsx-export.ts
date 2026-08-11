import * as XLSX from 'xlsx';
import type { AccountingLedger } from '@family-platform/domain';

export const ACCOUNTING_EXPORT_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const ACCOUNTING_EXPORT_FILENAME_PREFIX = 'accounting_export_';

const TRANSACTION_HEADERS = [
  '日期',
  '銀行別',
  '主分類',
  '子分類',
  '說明',
  '成員',
  '金額',
  '類型',
] as const;

type AccountingExportTransactionRow = {
  readonly 日期: string;
  readonly 銀行別: string;
  readonly 主分類: string;
  readonly 子分類: string;
  readonly 說明: string;
  readonly 成員: string;
  readonly 金額: number;
  readonly 類型: '收入' | '支出';
};

type AccountingSummaryRow = {
  readonly 項目: string;
  readonly 值: string | number;
};

const signedAmount = (transaction: AccountingLedger['transactions'][number]): number =>
  transaction.direction === 'expense'
    ? -transaction.sourceMagnitude
    : transaction.sourceMagnitude;

const categoryLabel = (
  transaction: AccountingLedger['transactions'][number],
): string => [
  transaction.sourceMainCategoryLabel,
  transaction.sourceSubCategoryLabel,
].filter(value => value.length > 0).join(' / ');

const resolveActiveMonth = (
  transactions: readonly AccountingLedger['transactions'][number][],
): string => {
  const firstDate = transactions
    .map(transaction => transaction.occurredOn)
    .filter(Boolean)
    .sort()[0];
  return firstDate === undefined ? '' : firstDate.slice(0, 7);
};

const buildTransactionRows = (
  ledger: AccountingLedger,
): AccountingExportTransactionRow[] => ledger.transactions.map(transaction => ({
  日期: transaction.occurredOn,
  銀行別: transaction.sourceBankLabel,
  主分類: transaction.sourceMainCategoryLabel,
  子分類: transaction.sourceSubCategoryLabel,
  說明: transaction.sourceDescription,
  成員: transaction.sourceMemberLabel,
  金額: signedAmount(transaction),
  類型: transaction.direction === 'income' ? '收入' : '支出',
}));

const findTopCategory = (
  transactions: readonly AccountingLedger['transactions'][number][],
  direction: 'income' | 'expense',
): { readonly label: string; readonly amount: number } | undefined => {
  const totals = new Map<string, number>();
  const labels = new Map<string, string>();

  for (const transaction of transactions) {
    if (transaction.direction !== direction) continue;
    const key = `${transaction.sourceMainCategoryLabel}\u0000${transaction.sourceSubCategoryLabel}`;
    totals.set(key, (totals.get(key) ?? 0) + transaction.sourceMagnitude);
    labels.set(key, categoryLabel(transaction));
  }

  let best: { readonly label: string; readonly amount: number } | undefined;
  for (const [key, amount] of totals) {
    if (best === undefined || amount > best.amount) {
      best = { label: labels.get(key) ?? '', amount };
    }
  }
  return best;
};

const buildSummaryRows = (
  ledger: AccountingLedger,
  activeMonth = resolveActiveMonth(ledger.transactions),
): AccountingSummaryRow[] => {
  const transactionRows = buildTransactionRows(ledger);
  const signedAmounts = transactionRows.map(row => row.金額);
  const incomeTotal = signedAmounts
    .filter(amount => amount > 0)
    .reduce((sum, amount) => sum + amount, 0);
  const expenseTotal = signedAmounts
    .filter(amount => amount < 0)
    .reduce((sum, amount) => sum + amount, 0);
  const sortedDates = ledger.transactions
    .map(transaction => transaction.occurredOn)
    .filter(Boolean)
    .sort();
  const activeTransactions = ledger.transactions.filter(transaction =>
    activeMonth.length > 0 && transaction.occurredOn.startsWith(activeMonth));
  const activeSignedTotal = activeTransactions.reduce(
    (sum, transaction) => sum + signedAmount(transaction),
    0,
  );
  const topExpenseCategory = findTopCategory(activeTransactions, 'expense');
  const topIncomeCategory = findTopCategory(activeTransactions, 'income');
  const largestTransaction = activeTransactions.reduce<
    AccountingLedger['transactions'][number] | undefined
  >((largest, transaction) => largest === undefined
    || transaction.sourceMagnitude > largest.sourceMagnitude ? transaction : largest, undefined);

  return [
    { 項目: '交易筆數', 值: ledger.transactions.length },
    { 項目: '收入總額', 值: incomeTotal },
    { 項目: '支出總額', 值: expenseTotal },
    { 項目: '餘額', 值: incomeTotal + expenseTotal },
    {
      項目: '日期範圍',
      值: sortedDates.length > 0 ? `${sortedDates[0]} - ${sortedDates[sortedDates.length - 1]}` : '',
    },
    { 項目: '展示月份', 值: activeMonth },
    { 項目: '最高支出分類', 值: topExpenseCategory?.label ?? '' },
    { 項目: '最高支出金額', 值: topExpenseCategory === undefined ? 0 : -topExpenseCategory.amount },
    { 項目: '最高收入分類', 值: topIncomeCategory?.label ?? '' },
    { 項目: '最高收入金額', 值: topIncomeCategory?.amount ?? 0 },
    { 項目: '本月淨額', 值: activeSignedTotal },
    { 項目: '最大單筆交易', 值: largestTransaction?.sourceDescription ?? '' },
    { 項目: '最大單筆金額', 值: largestTransaction?.sourceMagnitude ?? 0 },
  ];
};

export function createAccountingXlsxWorkbook(
  ledger: AccountingLedger,
  activeMonth?: string,
): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  const transactionRows = buildTransactionRows(ledger);
  const transactionsSheet = XLSX.utils.aoa_to_sheet([
    [...TRANSACTION_HEADERS],
    ...transactionRows.map(row => TRANSACTION_HEADERS.map(header => row[header])),
  ]);
  const summaryRows = buildSummaryRows(ledger, activeMonth);
  const summarySheet = XLSX.utils.aoa_to_sheet([
    ['項目', '值'],
    ...summaryRows.map(row => [row.項目, row.值]),
  ]);

  XLSX.utils.book_append_sheet(workbook, transactionsSheet, 'Transactions');
  XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');
  return workbook;
}

export function createAccountingXlsxBuffer(
  ledger: AccountingLedger,
  activeMonth?: string,
): Buffer {
  const output = XLSX.write(createAccountingXlsxWorkbook(ledger, activeMonth), {
    bookType: 'xlsx',
    type: 'buffer',
  });
  return Buffer.isBuffer(output) ? Buffer.from(output) : Buffer.from(output as Uint8Array);
}
