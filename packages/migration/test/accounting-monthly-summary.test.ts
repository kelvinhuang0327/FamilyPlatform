import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CommittedImportedTransaction } from '@family-platform/domain';
import {
  calculateAccountingMonthlySummary,
  normalizeAccountingMonth,
  shiftAccountingMonth,
} from '../src/accounting/monthly-summary.js';

const transaction = (
  overrides: Partial<CommittedImportedTransaction> = {},
): CommittedImportedTransaction => ({
  recordId: overrides.recordId ?? `${overrides.occurredOn ?? '2025/10/01'}-${overrides.sourceDescription ?? 'transaction'}`,
  householdId: overrides.householdId ?? 'household-summary',
  migrationRunId: overrides.migrationRunId ?? 'run-summary',
  legacyId: overrides.legacyId ?? `${overrides.sourceDescription ?? 'transaction'}-legacy`,
  occurredOn: overrides.occurredOn ?? '2025/10/01',
  direction: overrides.direction ?? 'expense',
  sourceMagnitude: overrides.sourceMagnitude ?? 0,
  currency: overrides.currency ?? 'TWD',
  sourceBankLabel: overrides.sourceBankLabel ?? 'Synthetic Bank',
  sourceMemberLabel: overrides.sourceMemberLabel ?? '家用',
  sourceMainCategoryLabel: overrides.sourceMainCategoryLabel ?? '其他',
  sourceSubCategoryLabel: overrides.sourceSubCategoryLabel ?? '',
  sourceDescription: overrides.sourceDescription ?? '',
});

test('monthly summary reproduces legacy metric, category, and deterministic brief semantics', () => {
  const summary = calculateAccountingMonthlySummary([
    transaction({
      occurredOn: '2025/10/03',
      direction: 'income',
      sourceMagnitude: 41250,
      sourceMainCategoryLabel: '收入',
      sourceSubCategoryLabel: '獎金',
      sourceDescription: '獎金紅利',
    }),
    transaction({
      occurredOn: '2025/10/04',
      direction: 'expense',
      sourceMagnitude: 3000,
      sourceMainCategoryLabel: '提款',
      sourceSubCategoryLabel: '現金提款',
      sourceDescription: 'ATM跨提優',
    }),
    transaction({
      occurredOn: '2025/10/05',
      direction: 'expense',
      sourceMagnitude: 1377,
      sourceMainCategoryLabel: '信用卡',
      sourceSubCategoryLabel: '信用卡繳款',
      sourceDescription: '網路繳信用卡',
    }),
    transaction({
      occurredOn: '2025/10/05',
      direction: 'expense',
      sourceMagnitude: 4592,
      sourceMainCategoryLabel: '其他',
      sourceDescription: '華南銀行信用',
    }),
    transaction({
      occurredOn: '2025/10/15',
      direction: 'income',
      sourceMagnitude: 82378,
      sourceMainCategoryLabel: '收入',
      sourceSubCategoryLabel: '薪資',
      sourceDescription: '薪資轉帳',
    }),
    transaction({
      occurredOn: '2025/10/16',
      direction: 'expense',
      sourceMagnitude: 799,
      sourceMainCategoryLabel: '生活費用',
      sourceSubCategoryLabel: '電信費',
      sourceDescription: '遠傳電信費',
    }),
    transaction({
      occurredOn: '2025/10/20',
      direction: 'expense',
      sourceMagnitude: 13000,
      sourceMainCategoryLabel: '轉帳',
      sourceSubCategoryLabel: '銀行轉帳',
      sourceDescription: '網路非約轉帳',
    }),
    transaction({
      occurredOn: '2025/10/20',
      direction: 'expense',
      sourceMagnitude: 27000,
      sourceMainCategoryLabel: '其他',
      sourceDescription: '行銀非約跨優',
    }),
    transaction({
      occurredOn: '2025/10/21',
      direction: 'income',
      sourceMagnitude: 9999,
      sourceMainCategoryLabel: '外幣',
      sourceDescription: 'USD 結購 外幣',
    }),
  ], '2025-10');

  assert.deepEqual({
    month: summary.month,
    activeMonth: summary.activeMonth,
    transactionCount: summary.transactionCount,
    monthlyNetBalance: summary.monthlyNetBalance,
    dateRange: summary.dateRange,
    topExpenseCategory: summary.topExpenseCategory,
    topIncomeCategory: summary.topIncomeCategory,
    largestTransaction: summary.largestTransaction,
    status: summary.status,
    statusLabel: summary.statusLabel,
    headline: summary.headline,
    incomeTotal: summary.incomeTotal,
    expenseTotal: summary.expenseTotal,
    netAmount: summary.netAmount,
    primaryTakeaway: summary.primaryTakeaway,
    highlightLines: summary.highlightLines,
    reviewLines: summary.reviewLines,
  }, {
    month: '2025-10',
    activeMonth: '2025/10',
    transactionCount: 8,
    monthlyNetBalance: 73860,
    dateRange: '2025/10/03 - 2025/10/20',
    topExpenseCategory: { label: '其他', amount: 31592, count: 2 },
    topIncomeCategory: { label: '收入 / 薪資', amount: 82378, count: 1 },
    largestTransaction: {
      date: '2025/10/15',
      description: '薪資轉帳',
      amount: 82378,
      type: 'income',
      categoryLabel: '收入 / 薪資',
    },
    status: 'positive',
    statusLabel: '現金流正向',
    headline: '2025/10 現金流正向 +$73,860',
    incomeTotal: 123628,
    expenseTotal: 49768,
    netAmount: 73860,
    primaryTakeaway: '收入 $123,628，支出 $49,768，支出約為收入 40%。',
    highlightLines: [
      '最高支出分類是「其他」，2 筆合計 -$31,592。',
      '最高收入分類是「收入 / 薪資」，1 筆合計 +$82,378。',
      '最大單筆交易是「薪資轉帳」，金額 +$82,378。',
    ],
    reviewLines: [
      '核對日期範圍：2025/10/03 - 2025/10/20。',
      '核對「其他」分類是否足夠明確。',
      '匯出 Summary 工作表可對照本卡片數字。',
    ],
  });
  assert.equal(summary.expenseToIncomeRatio, 49768 / 123628);
});

test('monthly summary uses calendar boundaries, safe empty states, and finite ratio output', () => {
  const transactions = [
    transaction({ occurredOn: '2025/12/31', direction: 'income', sourceMagnitude: 100 }),
    transaction({ occurredOn: '2026/01/01', direction: 'expense', sourceMagnitude: 50 }),
  ];
  const december = calculateAccountingMonthlySummary(transactions, '2025-12');
  const january = calculateAccountingMonthlySummary(transactions, '2026-01');
  const empty = calculateAccountingMonthlySummary([], '2026-02');
  const expenseOnly = calculateAccountingMonthlySummary([
    transaction({ occurredOn: '2026/02/02', direction: 'expense', sourceMagnitude: 50 }),
  ], '2026-02');

  assert.equal(december.transactionCount, 1);
  assert.equal(december.incomeTotal, 100);
  assert.equal(january.transactionCount, 1);
  assert.equal(january.expenseTotal, 50);
  assert.equal(empty.status, 'empty');
  assert.deepEqual(empty.highlightLines, []);
  assert.deepEqual(empty.reviewLines, []);
  assert.equal(expenseOnly.expenseToIncomeRatio, null);
  assert.doesNotMatch(`${expenseOnly.headline} ${expenseOnly.primaryTakeaway}`, /NaN|Infinity/);
  assert.equal(normalizeAccountingMonth('2026/02'), '2026-02');
  assert.equal(normalizeAccountingMonth('2026-13', new Date('2026-08-11T00:00:00Z')), '2026-08');
  assert.equal(shiftAccountingMonth('2025-12', -1), '2025-11');
  assert.equal(shiftAccountingMonth('2025-12', 1), '2026-01');
});
