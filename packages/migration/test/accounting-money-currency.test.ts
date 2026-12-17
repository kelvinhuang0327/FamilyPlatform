import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  addMoney,
  isCurrencyCode,
  isExactMoneyAmount,
  moneyFromDecimal,
  moneyMinorUnits,
  moneyToDecimal,
  planAccountingMigration,
  resolveCurrencyMapping,
  statementMinorUnits,
  subtractMoney,
} from '../src/index.js';
import {
  createSyntheticPreview,
  explicitTransactionCurrencies,
} from './fixtures/accounting-application-core.js';

describe('F12 currency mapping: explicit or blocked, never defaulted', () => {
  const cases: readonly {
    readonly name: string;
    readonly mapping: Readonly<Record<string, string | undefined>>;
    readonly blockedLegacyIds: readonly string[];
  }[] = [
    { name: 'complete mapping', mapping: explicitTransactionCurrencies, blockedLegacyIds: [] },
    { name: 'empty mapping', mapping: {}, blockedLegacyIds: ['tx-income-1', 'tx-expense-1'] },
    {
      name: 'one missing',
      mapping: { 'tx-income-1': 'USD' },
      blockedLegacyIds: ['tx-expense-1'],
    },
    {
      name: 'explicit undefined',
      mapping: { 'tx-income-1': 'USD', 'tx-expense-1': undefined },
      blockedLegacyIds: ['tx-expense-1'],
    },
    {
      name: 'stale entry for unknown transaction',
      mapping: { ...explicitTransactionCurrencies, 'tx-ghost': 'USD' },
      blockedLegacyIds: ['tx-ghost'],
    },
    {
      name: 'only stale entries',
      mapping: { 'tx-ghost': 'USD' },
      blockedLegacyIds: ['tx-income-1', 'tx-expense-1', 'tx-ghost'],
    },
  ];

  for (const { name, mapping, blockedLegacyIds } of cases) {
    test(`plan: ${name}`, () => {
      const result = planAccountingMigration(createSyntheticPreview(), mapping);
      if (blockedLegacyIds.length === 0) {
        assert.equal(result.status, 'ready');
        return;
      }
      assert.equal(result.status, 'blocked');
      if (result.status !== 'blocked') return;
      assert.equal(result.committableTransactionCount, 0);
      assert.deepEqual(result.issues.map(issue => issue.legacyId), blockedLegacyIds);
      assert.ok(result.issues.every(issue => issue.code === 'TRANSACTION_CURRENCY_MISSING'));
      assert.equal('plan' in result, false);
    });
  }

  test('resolveCurrencyMapping classifies missing, invalid, and unknown entries', () => {
    const { resolved, issues } = resolveCurrencyMapping(
      ['a', 'b', 'c'],
      { a: 'TWD', b: 'twd', ghost: 'USD' },
    );
    assert.deepEqual([...resolved.entries()], [['a', 'TWD']]);
    assert.deepEqual(issues, [
      { legacyId: 'b', code: 'invalid' },
      { legacyId: 'c', code: 'missing' },
      { legacyId: 'ghost', code: 'unknown_transaction' },
    ]);
  });

  test('currency codes are exactly three uppercase letters', () => {
    for (const valid of ['TWD', 'USD', 'JPY', 'EUR']) assert.equal(isCurrencyCode(valid), true, valid);
    for (const invalid of ['', ' ', 'twd', 'TW', 'TWDD', 'NT$', '台幣', ' TWD', 'TWD ', 123, null, undefined]) {
      assert.equal(isCurrencyCode(invalid), false, JSON.stringify(invalid));
    }
  });
});

describe('F13 money representation: integer hundredths, exact or rejected', () => {
  const exact: readonly (readonly [unknown, number])[] = [
    ['0', 0], ['0.1', 10], ['0.10', 10], ['1,234.56', 123456], ['-50.25', -5025],
    [120, 12000], [0.2, 20],
  ];
  for (const [value, minor] of exact) {
    test(`parses ${JSON.stringify(value)} to ${minor} hundredths`, () => {
      assert.equal(moneyMinorUnits(value), minor);
      assert.equal(statementMinorUnits(value), minor);
    });
  }

  const inexact: readonly unknown[] = [
    '1.234', '0.001', '1e3', '.5', '5.', '', 'abc', '1,23.45', '12,34',
    Number.NaN, Number.POSITIVE_INFINITY, 1.005, 0.1 + 0.2,
    '90071992547409.91', '90071992547409.92', null, undefined, {}, [],
  ];
  for (const value of inexact) {
    test(`rejects inexact ${JSON.stringify(value) ?? String(value)} without rounding`, () => {
      assert.equal(moneyMinorUnits(value), undefined);
      assert.equal(isExactMoneyAmount(value), false);
    });
  }

  test('money arithmetic is same-currency only and overflow-safe', () => {
    const a = moneyFromDecimal('TWD', '0.1');
    const b = moneyFromDecimal('TWD', '0.2');
    assert.ok(a && b);
    const sum = addMoney(a, b);
    assert.equal(sum?.amountMinor, 30);
    assert.equal(sum && moneyToDecimal(sum), 0.3);
    assert.equal(subtractMoney(b, a)?.amountMinor, 10);
    assert.equal(addMoney(a, { currency: 'USD', amountMinor: 10 }), undefined);
    assert.equal(
      addMoney(
        { currency: 'TWD', amountMinor: Number.MAX_SAFE_INTEGER },
        { currency: 'TWD', amountMinor: 1 },
      ),
      undefined,
    );
    assert.equal(moneyFromDecimal('twd', '1'), undefined);
    assert.equal(moneyFromDecimal(undefined, '1'), undefined);
  });

  test('plan blocks inexact transaction and balance amounts', () => {
    const preview = createSyntheticPreview();
    const inexactTx = {
      ...preview,
      acceptedTransactions: preview.acceptedTransactions.map((tx, index) =>
        index === 0 ? { ...tx, amount: 1.234 } : tx),
    };
    const txResult = planAccountingMigration(inexactTx, explicitTransactionCurrencies);
    assert.equal(txResult.status, 'blocked');
    if (txResult.status === 'blocked') {
      assert.deepEqual(txResult.issues.map(issue => issue.code), ['MONEY_AMOUNT_NOT_EXACT']);
      assert.equal(txResult.issues[0]?.legacyId, 'tx-income-1');
    }

    const inexactBalance = {
      ...preview,
      acceptedBalances: preview.acceptedBalances.map(balance => ({ ...balance, balance: 10.999 })),
    };
    const balanceResult = planAccountingMigration(inexactBalance, explicitTransactionCurrencies);
    assert.equal(balanceResult.status, 'blocked');
    if (balanceResult.status === 'blocked') {
      assert.deepEqual(balanceResult.issues.map(issue => issue.code), ['MONEY_AMOUNT_NOT_EXACT']);
    }
  });
});

describe('F12 manual transactions: no implicit currency', () => {
  test('create rejects missing/malformed currency and inexact amounts, accepts explicit', async () => {
    const { createAccountingTransaction, InMemoryAccountingMigrationRepository } =
      await import('../src/index.js');
    const { fixedClock } = await import('./fixtures/accounting-application-core.js');
    const base = {
      date: '2026/08/01', type: 'income' as const, amount: 120, currency: 'USD',
      bank: 'Bank', member: 'Alex', mainCategory: 'Allowance', subCategory: '',
      description: 'Manual',
    };
    const variants: readonly Record<string, unknown>[] = [
      { ...base, currency: undefined },
      { ...base, currency: '' },
      { ...base, currency: 'usd' },
      { ...base, amount: 1.234 },
      { ...base, amount: 0.1 + 0.2 },
    ];
    for (const input of variants) {
      const repository = new InMemoryAccountingMigrationRepository();
      const result = createAccountingTransaction({
        repository, householdId: 'household-alpha', input, clock: fixedClock,
      });
      assert.equal(result.status, 'error', JSON.stringify(input));
    }
    const repository = new InMemoryAccountingMigrationRepository();
    const created = createAccountingTransaction({
      repository, householdId: 'household-alpha', input: base, clock: fixedClock,
    });
    assert.equal(created.status, 'success');
  });
});
