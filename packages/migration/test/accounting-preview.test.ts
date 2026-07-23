import {
  deepStrictEqual,
  doesNotThrow,
  equal,
  match,
  notDeepStrictEqual,
  ok,
  throws,
} from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { describe, test } from 'node:test';
import { previewAccountingBackup } from '../src/accounting/preview.js';
import { invalidAccountingBackupV2 } from './fixtures/invalid-accounting-backup-v2.js';
import { validAccountingBackupV2 } from './fixtures/valid-accounting-backup-v2.js';

const cloneValid = () => structuredClone(validAccountingBackupV2);

const snapshotWorkspaceEntries = async (): Promise<string[]> => {
  const entries = await readdir(process.cwd(), { recursive: true });
  return entries.filter(entry => !entry.startsWith('.git/')).sort();
};

describe('Accounting Backup v2 preview', () => {
  test('accepts valid transactions and balances with deterministic counts', () => {
    const preview = previewAccountingBackup(cloneValid(), 'household-1');
    deepStrictEqual(preview.counts, {
      acceptedTransactions: 2,
      acceptedBalances: 1,
      duplicateRecords: 0,
      rejectedRecords: 0,
      unmappedFields: 2,
    });
  });

  test('scopes every accepted item to the required household', () => {
    const preview = previewAccountingBackup(cloneValid(), 'household-1');
    ok([...preview.acceptedTransactions, ...preview.acceptedBalances]
      .every(item => item.householdId === 'household-1'));
    throws(() => previewAccountingBackup(cloneValid(), '  '), /householdId/);
  });

  test('returns zero accepted items for an unsupported format', () => {
    const input = cloneValid();
    input.format = 'wrong-format' as typeof input.format;
    const preview = previewAccountingBackup(input, 'household-1');
    equal(preview.acceptedTransactions.length, 0);
    equal(preview.acceptedBalances.length, 0);
    equal(preview.issues[0]?.code, 'UNSUPPORTED_FORMAT');
  });

  test('returns zero accepted items for an unsupported version', () => {
    const input = cloneValid();
    input.version = 3 as typeof input.version;
    const preview = previewAccountingBackup(input, 'household-1');
    equal(preview.acceptedTransactions.length, 0);
    equal(preview.acceptedBalances.length, 0);
    equal(preview.issues[0]?.code, 'UNSUPPORTED_VERSION');
  });

  test('rejects non-array Accounting collections', () => {
    const preview = previewAccountingBackup(
      structuredClone(invalidAccountingBackupV2),
      'household-1',
    );
    equal(preview.acceptedTransactions.length, 0);
    equal(preview.acceptedBalances.length, 0);
    equal(preview.issues.filter(issue => issue.code === 'INVALID_COLLECTION').length, 2);
  });

  test('rejects NaN, Infinity, and other non-finite amounts', () => {
    const input = cloneValid();
    const transactions = input.domains.accounting.transactions as Array<Record<string, unknown>>;
    const balances = input.domains.accounting.accountBalances as Array<Record<string, unknown>>;
    transactions[0]!.amount = Number.NaN;
    transactions[1]!.amount = Number.POSITIVE_INFINITY;
    balances[0]!.balance = Number.NEGATIVE_INFINITY;
    const preview = previewAccountingBackup(input, 'household-1');
    equal(preview.counts.rejectedRecords, 3);
    equal(preview.counts.acceptedTransactions, 0);
    equal(preview.counts.acceptedBalances, 0);
  });

  test('rejects locale-ambiguous and impossible dates', () => {
    const input = cloneValid();
    const transactions = input.domains.accounting.transactions as Array<Record<string, unknown>>;
    transactions[0]!.date = '07/20/2026';
    transactions[1]!.date = '2026/02/30';
    const preview = previewAccountingBackup(input, 'household-1');
    equal(preview.counts.rejectedRecords, 2);
  });

  test('rejects empty legacy IDs', () => {
    const input = cloneValid();
    const transactions = input.domains.accounting.transactions as Array<Record<string, unknown>>;
    const balances = input.domains.accounting.accountBalances as Array<Record<string, unknown>>;
    transactions[0]!.id = '';
    balances[0]!.id = ' ';
    const preview = previewAccountingBackup(input, 'household-1');
    equal(preview.counts.rejectedRecords, 2);
  });

  test('reports duplicate transaction IDs without normalizing the duplicate', () => {
    const input = cloneValid();
    const transactions = input.domains.accounting.transactions as Array<Record<string, unknown>>;
    transactions.push(structuredClone(transactions[0]!));
    const preview = previewAccountingBackup(input, 'household-1');
    equal(preview.counts.acceptedTransactions, 2);
    equal(preview.counts.duplicateRecords, 1);
    equal(preview.duplicates[0]?.entityType, 'transaction');
  });

  test('reports duplicate balance IDs without normalizing the duplicate', () => {
    const input = cloneValid();
    const balances = input.domains.accounting.accountBalances as Array<Record<string, unknown>>;
    balances.push(structuredClone(balances[0]!));
    const preview = previewAccountingBackup(input, 'household-1');
    equal(preview.counts.acceptedBalances, 1);
    equal(preview.counts.duplicateRecords, 1);
    equal(preview.duplicates[0]?.entityType, 'account-balance');
  });

  test('produces stable idempotency keys on repeated calls', () => {
    const first = previewAccountingBackup(cloneValid(), 'household-1');
    const second = previewAccountingBackup(cloneValid(), 'household-1');
    deepStrictEqual(
      first.acceptedTransactions.map(item => item.idempotencyKey),
      second.acceptedTransactions.map(item => item.idempotencyKey),
    );
    match(
      first.acceptedTransactions[0]!.idempotencyKey,
      /^family-platform:v2:household-1:transaction:tx-income-1$/,
    );
  });

  test('changes idempotency keys when household scope changes', () => {
    const first = previewAccountingBackup(cloneValid(), 'household-1');
    const second = previewAccountingBackup(cloneValid(), 'household-2');
    notDeepStrictEqual(
      first.acceptedTransactions.map(item => item.idempotencyKey),
      second.acceptedTransactions.map(item => item.idempotencyKey),
    );
  });

  test('reports missing transaction currency as an unresolved mapping', () => {
    const preview = previewAccountingBackup(cloneValid(), 'household-1');
    equal(preview.unmappedFields.length, preview.acceptedTransactions.length);
    ok(preview.unmappedFields.every(issue => issue.field === 'currency'));
    equal(preview.warnings[0]?.code, 'TRANSACTION_CURRENCY_UNRESOLVED');
  });

  test('never inserts a default transaction currency', () => {
    const preview = previewAccountingBackup(cloneValid(), 'household-1');
    ok(preview.acceptedTransactions.every(transaction => !('currency' in transaction)));
  });

  test('does not normalize non-Accounting domains', () => {
    const preview = previewAccountingBackup(cloneValid(), 'household-1');
    const output = JSON.stringify(preview);
    for (const excluded of [
      'synthetic-photo',
      'synthetic-record',
      'synthetic-user',
      'synthetic-game',
      'synthetic-mission',
    ]) {
      equal(output.includes(excluded), false);
    }
  });

  test('performs no observable I/O for malformed input', async () => {
    const before = await snapshotWorkspaceEntries();
    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = (() => {
      networkCalls += 1;
      throw new Error('Network access is forbidden.');
    }) as typeof fetch;
    try {
      doesNotThrow(() =>
        previewAccountingBackup(structuredClone(invalidAccountingBackupV2), 'household-1'));
    } finally {
      globalThis.fetch = originalFetch;
    }
    const after = await snapshotWorkspaceEntries();
    deepStrictEqual(after, before);
    equal(networkCalls, 0);
    equal('indexedDB' in globalThis, false);
    equal('localStorage' in globalThis, false);
  });

  test('does not mutate the input object', () => {
    const input = cloneValid();
    const before = structuredClone(input);
    previewAccountingBackup(input, 'household-1');
    deepStrictEqual(input, before);
  });

  test('returns identical output for identical input', () => {
    const input = cloneValid();
    const first = previewAccountingBackup(input, 'household-1');
    const second = previewAccountingBackup(input, 'household-1');
    deepStrictEqual(second, first);
  });

  test('uses a key-order-independent deterministic source fingerprint', () => {
    const input = cloneValid();
    const reordered = {
      domains: input.domains,
      includedDomains: input.includedDomains,
      createdAt: input.createdAt,
      version: input.version,
      format: input.format,
    };
    equal(
      previewAccountingBackup(input, 'household-1').sourceFingerprint,
      previewAccountingBackup(reordered, 'household-1').sourceFingerprint,
    );
  });
});
