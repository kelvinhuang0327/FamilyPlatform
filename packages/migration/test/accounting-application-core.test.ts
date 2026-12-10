import {
  deepStrictEqual,
  equal,
  match,
  notDeepStrictEqual,
  ok,
} from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { describe, test } from 'node:test';
import {
  commitAccountingMigration,
  InMemoryAccountingMigrationRepository,
  planAccountingMigration,
  readAccountingLedger,
  rollbackAccountingMigration,
} from '../src/index.js';
import { previewAccountingBackup } from '../src/accounting/preview.js';
import {
  createResolvedSyntheticPlan,
  createSyntheticPreview,
  explicitTransactionCurrencies,
  fixedClock,
} from './fixtures/accounting-application-core.js';
import { validAccountingBackupV2 } from './fixtures/valid-accounting-backup-v2.js';

const commitSyntheticPlan = (
  repository: InMemoryAccountingMigrationRepository,
  householdId = 'household-alpha',
) => commitAccountingMigration({
  plan: createResolvedSyntheticPlan(householdId),
  repository,
  clock: fixedClock,
});

const snapshotWorkspaceEntries = async (): Promise<string[]> => {
  const entries = await readdir(process.cwd(), { recursive: true });
  return entries.filter(entry => !entry.startsWith('.git/')).sort();
};

describe('Accounting migration resolution plan', () => {
  test('creates a ready plan only when every transaction currency is explicit', () => {
    const result = planAccountingMigration(
      createSyntheticPreview(),
      explicitTransactionCurrencies,
    );
    equal(result.status, 'ready');
    if (result.status !== 'ready') return;
    equal(result.committableTransactionCount, 2);
    equal(result.committableBalanceCount, 1);
    deepStrictEqual(result.plan.transactions.map(item => item.currency), ['TWD', 'TWD']);
  });

  test('reports every missing currency and exposes zero committable records', () => {
    const result = planAccountingMigration(createSyntheticPreview(), {});
    equal(result.status, 'blocked');
    if (result.status !== 'blocked') return;
    equal(result.committableTransactionCount, 0);
    equal(result.committableBalanceCount, 0);
    deepStrictEqual(
      result.issues.map(issue => issue.legacyId),
      ['tx-income-1', 'tx-expense-1'],
    );
    ok(result.issues.every(issue => issue.code === 'TRANSACTION_CURRENCY_MISSING'));
    equal('plan' in result, false);
  });

  test('does not default a missing or whitespace transaction currency', () => {
    const result = planAccountingMigration(createSyntheticPreview(), {
      'tx-income-1': 'USD',
      'tx-expense-1': ' ',
    });
    equal(result.status, 'blocked');
    if (result.status !== 'blocked') return;
    equal(result.issues.length, 1);
    equal(result.issues[0]?.legacyId, 'tx-expense-1');
    equal('plan' in result, false);
  });

  test('blocks malformed currency codes instead of persisting them verbatim', () => {
    for (const malformed of ['twd', 'Twd', 'TW', 'TWDD', 'NT$', '台幣', ' TWD', 'TWD ']) {
      const result = planAccountingMigration(createSyntheticPreview(), {
        'tx-income-1': 'USD',
        'tx-expense-1': malformed,
      });
      equal(result.status, 'blocked', `currency ${JSON.stringify(malformed)} must be blocked`);
      if (result.status !== 'blocked') return;
      equal(result.issues.length, 1);
      equal(result.issues[0]?.code, 'TRANSACTION_CURRENCY_MISSING');
      equal(result.issues[0]?.legacyId, 'tx-expense-1');
      equal('plan' in result, false);
    }
  });

  test('accepts any three-letter uppercase currency code', () => {
    const result = planAccountingMigration(createSyntheticPreview(), {
      'tx-income-1': 'JPY',
      'tx-expense-1': 'EUR',
    });
    equal(result.status, 'ready');
    if (result.status !== 'ready') return;
    deepStrictEqual(result.plan.transactions.map(item => item.currency), ['JPY', 'EUR']);
  });

  test('preserves direction, positive source magnitude, exact date, and source labels', () => {
    const plan = createResolvedSyntheticPlan();
    const [income, expense] = plan.transactions;
    equal(income?.direction, 'income');
    equal(income?.sourceMagnitude, 50_000);
    equal(income?.occurredOn, '2026/07/20');
    equal(expense?.direction, 'expense');
    equal(expense?.sourceMagnitude, 1_250);
    equal(expense?.occurredOn, '2026/07/21');
    equal(expense?.sourceBankLabel, 'Synthetic Bank');
    equal(expense?.sourceMemberLabel, 'Synthetic Member');
    equal(expense?.sourceMainCategoryLabel, 'Food');
    equal(expense?.sourceSubCategoryLabel, '');
    equal(expense?.sourceDescription, '');
    equal('accountId' in (expense ?? {}), false);
    equal('memberId' in (expense ?? {}), false);
    equal('categoryId' in (expense ?? {}), false);
  });

  test('retains balance source currency and signed value without creating an account aggregate', () => {
    const balance = createResolvedSyntheticPlan().balances[0];
    equal(balance?.snapshotOn, '2026/07/21');
    equal(balance?.sourceAccountTypeLabel, 'checking');
    equal(balance?.sourceCurrency, 'TWD');
    equal(balance?.sourceSignedBalance, 48_750);
    equal('accountNumber' in (balance ?? {}), false);
    equal('accountId' in (balance ?? {}), false);
  });

  test('does not mutate preview or currency resolution input', () => {
    const preview = createSyntheticPreview();
    const currencies: Record<string, string> = { ...explicitTransactionCurrencies };
    const previewBefore = structuredClone(preview);
    const currenciesBefore = structuredClone(currencies);
    planAccountingMigration(preview, currencies);
    deepStrictEqual(preview, previewBefore);
    deepStrictEqual(currencies, currenciesBefore);
  });

  test('uses household-scoped deterministic migration and record keys', () => {
    const alphaFirst = createResolvedSyntheticPlan('household-alpha');
    const alphaSecond = createResolvedSyntheticPlan('household-alpha');
    const beta = createResolvedSyntheticPlan('household-beta');
    deepStrictEqual(alphaSecond, alphaFirst);
    notDeepStrictEqual(beta.migrationRunId, alphaFirst.migrationRunId);
    notDeepStrictEqual(beta.transactions[0]?.recordId, alphaFirst.transactions[0]?.recordId);
    match(alphaFirst.transactions[0]?.recordId ?? '', /household-alpha/);
  });
});

describe('Accounting migration commit and household ledger', () => {
  test('commits one run and the expected household-scoped records', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const result = commitSyntheticPlan(repository);
    equal(result.status, 'committed');
    equal(result.run.createdAt, fixedClock.now());
    equal(result.run.committedTransactionCount, 2);
    equal(result.run.committedBalanceCount, 1);
    equal(result.createdTransactionCount, 2);
    equal(result.createdBalanceCount, 1);

    const ledger = readAccountingLedger(repository, 'household-alpha');
    equal(ledger.migrationRuns.length, 1);
    equal(ledger.transactions.length, 2);
    equal(ledger.balances.length, 1);
    ok([...ledger.transactions, ...ledger.balances].every(record =>
      record.householdId === 'household-alpha'
      && record.migrationRunId === result.run.migrationRunId));
  });

  test('returns an existing run with zero writes for a repeated household fingerprint', () => {
    let repositoryWrites = 0;
    const repository = new InMemoryAccountingMigrationRepository({
      beforeTransactionCommit: () => {
        repositoryWrites += 1;
      },
    });
    const first = commitSyntheticPlan(repository);
    const writesAfterFirst = repositoryWrites;
    const second = commitSyntheticPlan(repository);
    equal(first.status, 'committed');
    equal(second.status, 'existing');
    equal(repositoryWrites, writesAfterFirst);
    equal(second.createdTransactionCount, 0);
    equal(second.createdBalanceCount, 0);
    equal(readAccountingLedger(repository, 'household-alpha').transactions.length, 2);
  });

  test('allows the same source fingerprint in a different household', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const alpha = commitSyntheticPlan(repository, 'household-alpha');
    const beta = commitSyntheticPlan(repository, 'household-beta');
    equal(alpha.status, 'committed');
    equal(beta.status, 'committed');
    equal(readAccountingLedger(repository, 'household-alpha').transactions.length, 2);
    equal(readAccountingLedger(repository, 'household-beta').transactions.length, 2);
  });

  test('isolates ledger records and migration-run lookup by household', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const alpha = commitSyntheticPlan(repository, 'household-alpha');
    commitSyntheticPlan(repository, 'household-beta');
    if (alpha.status === 'failed') return;
    equal(readAccountingLedger(repository, 'household-alpha').transactions.length, 2);
    equal(readAccountingLedger(repository, 'household-beta').transactions.length, 2);
    equal(repository.findRunById('household-beta', alpha.run.migrationRunId), undefined);
  });

  test('uses copy-on-write so an injected commit failure leaves no business state', () => {
    const repository = new InMemoryAccountingMigrationRepository({
      beforeTransactionCommit: () => {
        throw new Error('synthetic commit failure');
      },
    });
    const result = commitSyntheticPlan(repository);
    equal(result.status, 'failed');
    const ledger = readAccountingLedger(repository, 'household-alpha');
    equal(ledger.migrationRuns.length, 0);
    equal(ledger.transactions.length, 0);
    equal(ledger.balances.length, 0);
  });

  test('is deterministic with an injected clock and deterministic IDs', () => {
    const firstRepository = new InMemoryAccountingMigrationRepository();
    const secondRepository = new InMemoryAccountingMigrationRepository();
    const first = commitSyntheticPlan(firstRepository);
    const second = commitSyntheticPlan(secondRepository);
    deepStrictEqual(second, first);
    deepStrictEqual(
      readAccountingLedger(secondRepository, 'household-alpha'),
      readAccountingLedger(firstRepository, 'household-alpha'),
    );
  });
});

describe('Accounting migration rollback', () => {
  test('rejects cross-household rollback', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const committed = commitSyntheticPlan(repository, 'household-alpha');
    if (committed.status === 'failed') return;
    const result = rollbackAccountingMigration({
      householdId: 'household-beta',
      migrationRunId: committed.run.migrationRunId,
      repository,
    });
    equal(result.status, 'not_found');
    equal(readAccountingLedger(repository, 'household-alpha').transactions.length, 2);
  });

  test('rolls back only the selected run and retains its audit metadata', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const first = commitSyntheticPlan(repository);
    if (first.status === 'failed') return;

    const secondInput = structuredClone(validAccountingBackupV2);
    secondInput.createdAt += 1;
    const secondPreview = previewAccountingBackup(secondInput, 'household-alpha');
    const secondPlanResult = planAccountingMigration(
      secondPreview,
      explicitTransactionCurrencies,
    );
    if (secondPlanResult.status !== 'ready') return;
    const second = commitAccountingMigration({
      plan: secondPlanResult.plan,
      repository,
      clock: fixedClock,
    });
    equal(second.status, 'committed');

    const rolledBack = rollbackAccountingMigration({
      householdId: 'household-alpha',
      migrationRunId: first.run.migrationRunId,
      repository,
    });
    equal(rolledBack.status, 'rolled_back');
    if (rolledBack.status !== 'rolled_back') return;
    equal(rolledBack.removedTransactionCount, 2);
    equal(rolledBack.removedBalanceCount, 1);

    const ledger = readAccountingLedger(repository, 'household-alpha');
    equal(ledger.transactions.length, 2);
    equal(ledger.balances.length, 1);
    equal(ledger.migrationRuns.length, 2);
    equal(
      ledger.migrationRuns.find(run => run.migrationRunId === first.run.migrationRunId)?.status,
      'rolled_back',
    );
  });

  test('is idempotent and changes no additional state on a second rollback', () => {
    let repositoryWrites = 0;
    const repository = new InMemoryAccountingMigrationRepository({
      beforeTransactionCommit: () => {
        repositoryWrites += 1;
      },
    });
    const committed = commitSyntheticPlan(repository);
    if (committed.status === 'failed') return;
    const input = {
      householdId: 'household-alpha',
      migrationRunId: committed.run.migrationRunId,
      repository,
    };
    const first = rollbackAccountingMigration(input);
    const writesAfterFirstRollback = repositoryWrites;
    const second = rollbackAccountingMigration(input);
    equal(first.status, 'rolled_back');
    equal(second.status, 'existing');
    equal(repositoryWrites, writesAfterFirstRollback);
    if (second.status !== 'existing') return;
    equal(second.removedTransactionCount, 0);
    equal(second.removedBalanceCount, 0);
  });

  test('returns the existing rolled-back run with zero writes on recommit', () => {
    let repositoryWrites = 0;
    const repository = new InMemoryAccountingMigrationRepository({
      beforeTransactionCommit: () => {
        repositoryWrites += 1;
      },
    });
    const committed = commitSyntheticPlan(repository);
    if (committed.status === 'failed') return;
    rollbackAccountingMigration({
      householdId: 'household-alpha',
      migrationRunId: committed.run.migrationRunId,
      repository,
    });
    const writesBeforeRecommit = repositoryWrites;
    const recommit = commitSyntheticPlan(repository);
    equal(recommit.status, 'existing');
    equal(repositoryWrites, writesBeforeRecommit);
    equal(recommit.run.status, 'rolled_back');
    equal(readAccountingLedger(repository, 'household-alpha').transactions.length, 0);
  });

  test('uses copy-on-write so an injected rollback failure preserves active state', () => {
    let fail = false;
    const repository = new InMemoryAccountingMigrationRepository({
      beforeTransactionCommit: () => {
        if (fail) throw new Error('synthetic rollback failure');
      },
    });
    const committed = commitSyntheticPlan(repository);
    if (committed.status === 'failed') return;
    const before = readAccountingLedger(repository, 'household-alpha');
    fail = true;
    const result = rollbackAccountingMigration({
      householdId: 'household-alpha',
      migrationRunId: committed.run.migrationRunId,
      repository,
    });
    equal(result.status, 'failed');
    deepStrictEqual(readAccountingLedger(repository, 'household-alpha'), before);
  });
});

describe('Accounting application-core purity and fixture safety', () => {
  test('performs no observable filesystem, network, database, or browser write', async () => {
    const before = await snapshotWorkspaceEntries();
    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = (() => {
      networkCalls += 1;
      throw new Error('Network access is forbidden.');
    }) as typeof fetch;
    try {
      const repository = new InMemoryAccountingMigrationRepository();
      const committed = commitSyntheticPlan(repository);
      if (committed.status !== 'failed') {
        readAccountingLedger(repository, 'household-alpha');
        rollbackAccountingMigration({
          householdId: 'household-alpha',
          migrationRunId: committed.run.migrationRunId,
          repository,
        });
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
    const after = await snapshotWorkspaceEntries();
    deepStrictEqual(after, before);
    equal(networkCalls, 0);
    equal('indexedDB' in globalThis, false);
    equal('localStorage' in globalThis, false);
  });

  test('contains synthetic labels and no credential-like fixture fields', () => {
    const serialized = JSON.stringify({
      validAccountingBackupV2,
      explicitTransactionCurrencies,
    }).toLowerCase();
    ok(serialized.includes('synthetic'));
    for (const forbidden of ['password', 'token', 'secret', 'api-key', 'api_key']) {
      equal(serialized.includes(forbidden), false);
    }
  });
});
