import type {
  AccountingBudgetProgress,
  CommittedImportedTransaction,
  HouseholdBudget,
} from '@family-platform/domain';

export interface AccountingCategoryInsight {
  readonly label: string;
  readonly amount: number;
  readonly count: number;
}

export interface AccountingLargestTransactionInsight {
  readonly date: string;
  readonly description: string;
  readonly amount: number;
  readonly type: 'income' | 'expense';
  readonly categoryLabel: string;
}

export interface AccountingMonthlySummary {
  readonly month: string;
  readonly activeMonth: string;
  readonly status: 'positive' | 'negative' | 'balanced' | 'empty';
  readonly statusLabel: string;
  readonly headline: string;
  readonly transactionCount: number;
  readonly monthlyNetBalance: number;
  readonly dateRange: string;
  readonly topExpenseCategory: AccountingCategoryInsight | null;
  readonly topIncomeCategory: AccountingCategoryInsight | null;
  readonly largestTransaction: AccountingLargestTransactionInsight | null;
  readonly netAmount: number;
  readonly incomeTotal: number;
  readonly expenseTotal: number;
  readonly expenseToIncomeRatio: number | null;
  readonly primaryTakeaway: string;
  readonly highlightLines: readonly string[];
  readonly reviewLines: readonly string[];
  readonly budgetProgress?: AccountingBudgetProgress | null;
}

const MONTH_PATTERN = /^(\d{4})[-/](\d{2})$/;

export const parseMonth = (value: string | null | undefined): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const match = MONTH_PATTERN.exec(value);
  if (match === null) return undefined;

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || year < 1 || !Number.isInteger(month) || month < 1 || month > 12) {
    return undefined;
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
};

export const isValidAccountingMonth = (value: string | null | undefined): boolean =>
  typeof value === 'string' && /^\d{4}-\d{2}$/.test(value) && parseMonth(value) === value;

const currentMonth = (now: Date): string => {
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
  return `${safeNow.getUTCFullYear()}-${String(safeNow.getUTCMonth() + 1).padStart(2, '0')}`;
};

export const normalizeAccountingMonth = (
  value: string | null | undefined,
  now: Date = new Date(),
): string => parseMonth(value) ?? currentMonth(now);

export const shiftAccountingMonth = (month: string, offset: number): string => {
  const normalized = normalizeAccountingMonth(month);
  const parts = normalized.split('-');
  const year = Number(parts[0]);
  const monthNumber = Number(parts[1]);
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + offset, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
};

const legacyMonthLabel = (month: string): string => month.replace('-', '/');

const monthKeyFor = (date: string): string => date.slice(0, 7).replace('/', '-');

export const isLegacyForeignCurrencyTransaction = (
  transaction: CommittedImportedTransaction,
): boolean => {
  const description = transaction.sourceDescription || '';
  const descriptionLower = description.toLowerCase();

  return (descriptionLower.includes('usd') || description.includes('ＵＳＤ'))
    && (description.includes('結購')
      || description.includes('結售')
      || description.includes('買入')
      || description.includes('賣出')
      || description.includes('外幣'));
};


const categoryLabel = (transaction: CommittedImportedTransaction): string => {
  const mainCategory = transaction.sourceMainCategoryLabel.trim() || '未分類';
  const subCategory = transaction.sourceSubCategoryLabel.trim();
  return subCategory ? `${mainCategory} / ${subCategory}` : mainCategory;
};

const transactionAmount = (transaction: CommittedImportedTransaction): number =>
  Number.isFinite(transaction.sourceMagnitude) ? transaction.sourceMagnitude : 0;

const formatBriefCurrency = (amount: number, type?: 'income' | 'expense'): string => {
  const roundedAmount = Math.round(amount);
  const prefix = type === 'income'
    ? '+'
    : type === 'expense'
      ? '-'
      : roundedAmount > 0
        ? '+'
        : roundedAmount < 0
          ? '-'
          : '';

  return `${prefix}$${Math.abs(roundedAmount).toLocaleString()}`;
};

const formatUnsignedCurrency = (amount: number): string =>
  `$${Math.abs(Math.round(amount)).toLocaleString()}`;

const formatPercent = (ratio: number): string => `${Math.round(ratio * 100)}%`;

const pickTopCategory = (
  transactions: readonly CommittedImportedTransaction[],
  type: 'income' | 'expense',
): AccountingCategoryInsight | null => {
  const totals = new Map<string, AccountingCategoryInsight>();

  for (const transaction of transactions) {
    if (transaction.direction !== type) continue;

    const label = categoryLabel(transaction);
    const current = totals.get(label) ?? { label, amount: 0, count: 0 };
    totals.set(label, {
      label,
      amount: current.amount + transactionAmount(transaction),
      count: current.count + 1,
    });
  }

  return [...totals.values()].sort((left, right) => {
    if (right.amount !== left.amount) return right.amount - left.amount;
    if (right.count !== left.count) return right.count - left.count;
    return left.label < right.label ? -1 : left.label > right.label ? 1 : 0;
  })[0] ?? null;
};

const calculateDateRange = (transactions: readonly CommittedImportedTransaction[]): string => {
  const sortedDates = transactions
    .map(transaction => transaction.occurredOn)
    .filter(Boolean)
    .sort();

  return sortedDates.length > 0
    ? `${sortedDates[0]} - ${sortedDates[sortedDates.length - 1]}`
    : '尚無本地資料';
};

const largestTransactionFor = (
  transactions: readonly CommittedImportedTransaction[],
): AccountingLargestTransactionInsight | null => {
  const largest = [...transactions].sort((left, right) => {
    const amountDifference = transactionAmount(right) - transactionAmount(left);
    if (amountDifference !== 0) return amountDifference;
    if (left.occurredOn !== right.occurredOn) return left.occurredOn < right.occurredOn ? -1 : 1;
    return left.sourceDescription < right.sourceDescription
      ? -1
      : left.sourceDescription > right.sourceDescription
        ? 1
        : 0;
  })[0];

  if (largest === undefined) return null;

  return {
    date: largest.occurredOn,
    description: largest.sourceDescription || categoryLabel(largest),
    amount: transactionAmount(largest),
    type: largest.direction,
    categoryLabel: categoryLabel(largest),
  };
};

export const calculateAccountingBudgetProgress = (
  budget: HouseholdBudget | undefined | null,
  transactions: readonly CommittedImportedTransaction[],
  selectedMonth: string,
): AccountingBudgetProgress | null => {
  if (!budget) return null;

  const month = normalizeAccountingMonth(selectedMonth);
  const selectedTransactions = transactions.filter(transaction =>
    monthKeyFor(transaction.occurredOn) === month
    && transaction.direction === 'expense'
    && !isLegacyForeignCurrencyTransaction(transaction));

  const spent = Math.round(selectedTransactions.reduce(
    (sum, transaction) => sum + transactionAmount(transaction),
    0,
  ));
  const budgetAmount = budget.amount;
  const remaining = Math.max(0, budgetAmount - spent);
  const isOver = spent > budgetAmount;
  const overage = isOver ? spent - budgetAmount : 0;
  const percent = budgetAmount > 0 ? (spent / budgetAmount) * 100 : 0;

  return {
    month,
    budgetAmount,
    spent,
    remaining,
    percent,
    isOver,
    overage,
  };
};

export const calculateAccountingMonthlySummary = (
  transactions: readonly CommittedImportedTransaction[],
  selectedMonth: string,
  budget?: HouseholdBudget | null,
): AccountingMonthlySummary => {
  const month = normalizeAccountingMonth(selectedMonth);
  const activeMonth = legacyMonthLabel(month);
  const budgetProgress = calculateAccountingBudgetProgress(budget, transactions, month);
  const selectedTransactions = transactions.filter(transaction =>
    monthKeyFor(transaction.occurredOn) === month
    && !isLegacyForeignCurrencyTransaction(transaction));
  const incomeTotal = Math.round(selectedTransactions
    .filter(transaction => transaction.direction === 'income')
    .reduce((sum, transaction) => sum + transactionAmount(transaction), 0));
  const expenseTotal = Math.round(selectedTransactions
    .filter(transaction => transaction.direction === 'expense')
    .reduce((sum, transaction) => sum + transactionAmount(transaction), 0));
  const netAmount = incomeTotal - expenseTotal;
  const expenseToIncomeRatio = incomeTotal > 0 ? expenseTotal / incomeTotal : null;
  const topExpenseCategory = pickTopCategory(selectedTransactions, 'expense');
  const topIncomeCategory = pickTopCategory(selectedTransactions, 'income');
  const largestTransaction = largestTransactionFor(selectedTransactions);
  const dateRange = calculateDateRange(selectedTransactions);

  if (selectedTransactions.length === 0) {
    return {
      month,
      activeMonth,
      status: 'empty',
      statusLabel: '尚無資料',
      headline: `${activeMonth} 尚無可展示資料`,
      transactionCount: 0,
      monthlyNetBalance: 0,
      dateRange,
      topExpenseCategory: null,
      topIncomeCategory: null,
      largestTransaction: null,
      netAmount: 0,
      incomeTotal: 0,
      expenseTotal: 0,
      expenseToIncomeRatio: null,
      primaryTakeaway: '目前選取月份沒有本地交易資料。',
      highlightLines: [],
      reviewLines: [],
      budgetProgress,
    };
  }

  const status = netAmount > 0 ? 'positive' : netAmount < 0 ? 'negative' : 'balanced';
  const statusLabel = status === 'positive'
    ? '現金流正向'
    : status === 'negative'
      ? '支出高於收入'
      : '收支打平';
  const headline = `${activeMonth} ${statusLabel} ${formatBriefCurrency(netAmount)}`;

  let primaryTakeaway: string;
  if (incomeTotal > 0 && expenseTotal > 0 && expenseToIncomeRatio !== null) {
    primaryTakeaway = `收入 ${formatUnsignedCurrency(incomeTotal)}，支出 ${formatUnsignedCurrency(expenseTotal)}，支出約為收入 ${formatPercent(expenseToIncomeRatio)}。`;
  } else if (incomeTotal > 0) {
    primaryTakeaway = `本月目前只有收入資料，收入合計 ${formatUnsignedCurrency(incomeTotal)}。`;
  } else if (expenseTotal > 0) {
    primaryTakeaway = `本月目前只有支出資料，支出合計 ${formatUnsignedCurrency(expenseTotal)}。`;
  } else {
    primaryTakeaway = '本月交易金額合計為 0，適合先核對匯入資料。';
  }

  const highlightLines: string[] = [];
  if (topExpenseCategory !== null) {
    highlightLines.push(`最高支出分類是「${topExpenseCategory.label}」，${topExpenseCategory.count} 筆合計 ${formatBriefCurrency(topExpenseCategory.amount, 'expense')}。`);
  }
  if (topIncomeCategory !== null) {
    highlightLines.push(`最高收入分類是「${topIncomeCategory.label}」，${topIncomeCategory.count} 筆合計 ${formatBriefCurrency(topIncomeCategory.amount, 'income')}。`);
  }
  if (largestTransaction !== null) {
    highlightLines.push(`最大單筆交易是「${largestTransaction.description}」，金額 ${formatBriefCurrency(largestTransaction.amount, largestTransaction.type)}。`);
  }

  const reviewLines = [
    `核對日期範圍：${dateRange}。`,
    topExpenseCategory !== null
      ? `核對「${topExpenseCategory.label}」分類是否足夠明確。`
      : '目前沒有支出分類需要核對。',
    '匯出 Summary 工作表可對照本卡片數字。',
  ];

  return {
    month,
    activeMonth,
    status,
    statusLabel,
    headline,
    transactionCount: selectedTransactions.length,
    monthlyNetBalance: netAmount,
    dateRange,
    topExpenseCategory,
    topIncomeCategory,
    largestTransaction,
    netAmount,
    incomeTotal,
    expenseTotal,
    expenseToIncomeRatio,
    primaryTakeaway,
    highlightLines,
    reviewLines,
    budgetProgress,
  };
};

