import {
  deepStrictEqual,
  equal,
  match,
  notEqual,
  ok,
  throws,
} from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import type {
  ResolvedAccountingMigrationPlan,
} from '@family-platform/domain';
import {
  commitAccountingMigration,
  readAccountingLedger,
  rollbackAccountingMigration,
  SqliteAccountingMigrationRepository,
} from '../src/index.js';
import {
  createResolvedSyntheticPlan,
  fixedClock,
} from './fixtures/accounting-application-core.js';
import {
  createSqliteAccountingRepositoryFixture,
} from './fixtures/accounting-sqlite-migration-repository.js';

const commitPlan = (
  repository: SqliteAccountingMigrationRepository,
  plan = createResolvedSyntheticPlan(),
) => commitAccountingMigration({ clock: fixedClock, plan, repository });

const withRawDatabase = <T>(
  databasePath: string,
  operation: (database: DatabaseSync) => T,
): T => {
  const database = new DatabaseSync(databasePath);
  try {
    return operation(database);
  } finally {
    database.close();
  }
};

describe('SQLite Accounting migration repository schema and ownership', () => {
  test('requires an explicit file-backed database path', () => {
    throws(
      () => new SqliteAccountingMigrationRepository(''),
      { message: 'An explicit SQLite database file path is required.' },
    );
    throws(
      () => new SqliteAccountingMigrationRepository(':memory:'),
      { message: 'An explicit SQLite database file path is required.' },
    );
  });

  test('creates schema version 2 idempotently without duplicating data', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const firstRepository = fixture.openRepository();
    const committed = commitPlan(firstRepository);
    equal(committed.status, 'committed');
    firstRepository.close();

    withRawDatabase(fixture.databasePath, database => {
      const version = database.prepare('PRAGMA user_version').get();
      equal(version?.user_version, 2);
      const tables = database.prepare(`
        SELECT name
        FROM sqlite_schema
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `).all();
      deepStrictEqual(tables.map(row => row.name), [
        'accounting_plan_sessions',
        'accounting_preview_sessions',
        'committed_balances',
        'committed_transactions',
        'migration_runs',
      ]);
    });

    const reopened = fixture.openRepository();
    equal(reopened.listRuns('household-alpha').length, 1);
    equal(reopened.listActiveTransactions('household-alpha').length, 2);
    equal(reopened.listActiveBalances('household-alpha').length, 1);
  });

  test('close is idempotent and closed repositories fail with a stable public error', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();
    repository.close();
    repository.close();
    throws(
      () => repository.listRuns('household-alpha'),
      { message: 'The Accounting migration SQLite repository is closed.' },
    );
  });

  test('rejects an incompatible stored schema version without a raw SQLite failure', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    withRawDatabase(fixture.databasePath, database => {
      database.exec('PRAGMA user_version = 2');
    });
    throws(
      () => fixture.openRepository(),
      { message: 'The Accounting migration SQLite schema is incompatible.' },
    );
  });

  test('fails closed on an unsupported schema version', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    withRawDatabase(fixture.databasePath, database => {
      database.exec('PRAGMA user_version = 99');
    });
    throws(
      () => fixture.openRepository(),
      { message: 'The Accounting migration SQLite schema is incompatible.' },
    );
  });

  test('upgrades a legacy schema version 1 database to version 2 without changing migration rows', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);

    const legacyRun = {
      migrationRunId: 'legacy-run-1',
      householdId: 'household-legacy',
      sourceSystem: 'family-platform',
      sourceVersion: 2,
      sourceFingerprint: 'legacy-fingerprint-1',
      status: 'committed',
      createdAt: 1_700_000_000_000,
      committedTransactionCount: 1,
      committedBalanceCount: 1,
    };
    const legacyTransaction = {
      recordId: 'legacy-tx-1',
      householdId: 'household-legacy',
      migrationRunId: 'legacy-run-1',
      legacyId: 'tx-1',
      occurredOn: '2026-01-01',
      direction: 'expense',
      sourceMagnitude: 100,
      currency: 'TWD',
      sourceBankLabel: 'Legacy Bank',
      sourceMemberLabel: 'Legacy Member',
      sourceMainCategoryLabel: 'Legacy Category',
      sourceSubCategoryLabel: 'Legacy Sub',
      sourceDescription: 'legacy',
    };
    const legacyBalance = {
      recordId: 'legacy-balance-1',
      householdId: 'household-legacy',
      migrationRunId: 'legacy-run-1',
      legacyId: 'balance-1',
      snapshotOn: '2026-01-01',
      sourceAccountTypeLabel: 'checking',
      sourceCurrency: 'TWD',
      sourceSignedBalance: 500,
    };

    withRawDatabase(fixture.databasePath, database => {
      database.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS migration_runs (
          entry_order INTEGER PRIMARY KEY,
          household_id TEXT NOT NULL,
          migration_run_id TEXT NOT NULL,
          source_fingerprint TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('committed', 'rolled_back')),
          payload TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS migration_runs_household_run
          ON migration_runs (household_id, migration_run_id);
        CREATE INDEX IF NOT EXISTS migration_runs_household_fingerprint
          ON migration_runs (household_id, source_fingerprint);
        CREATE TABLE IF NOT EXISTS committed_transactions (
          entry_order INTEGER PRIMARY KEY,
          household_id TEXT NOT NULL,
          migration_run_id TEXT NOT NULL,
          payload TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS committed_transactions_household_run
          ON committed_transactions (household_id, migration_run_id);
        CREATE TABLE IF NOT EXISTS committed_balances (
          entry_order INTEGER PRIMARY KEY,
          household_id TEXT NOT NULL,
          migration_run_id TEXT NOT NULL,
          payload TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS committed_balances_household_run
          ON committed_balances (household_id, migration_run_id);
        PRAGMA user_version = 1;
        COMMIT;
      `);
      database.prepare(`
        INSERT INTO migration_runs (household_id, migration_run_id, source_fingerprint, status, payload)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        legacyRun.householdId,
        legacyRun.migrationRunId,
        legacyRun.sourceFingerprint,
        legacyRun.status,
        JSON.stringify(legacyRun),
      );
      database.prepare(`
        INSERT INTO committed_transactions (household_id, migration_run_id, payload) VALUES (?, ?, ?)
      `).run(legacyTransaction.householdId, legacyTransaction.migrationRunId, JSON.stringify(legacyTransaction));
      database.prepare(`
        INSERT INTO committed_balances (household_id, migration_run_id, payload) VALUES (?, ?, ?)
      `).run(legacyBalance.householdId, legacyBalance.migrationRunId, JSON.stringify(legacyBalance));
    });

    const repository = fixture.openRepository();
    equal(repository.listRuns('household-legacy').length, 1);
    deepStrictEqual(repository.findRunById('household-legacy', 'legacy-run-1'), legacyRun);
    equal(repository.listActiveTransactions('household-legacy').length, 1);
    equal(repository.listActiveBalances('household-legacy').length, 1);
    repository.close();

    withRawDatabase(fixture.databasePath, database => {
      const version = database.prepare('PRAGMA user_version').get();
      equal(version?.user_version, 2);
      const tables = database.prepare(`
        SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name
      `).all();
      deepStrictEqual(tables.map(row => row.name), [
        'accounting_plan_sessions',
        'accounting_preview_sessions',
        'committed_balances',
        'committed_transactions',
        'migration_runs',
      ]);
      const preservedRun = database.prepare(
        'SELECT payload FROM migration_runs WHERE migration_run_id = ?',
      ).get('legacy-run-1');
      deepStrictEqual(JSON.parse(preservedRun?.payload as string), legacyRun);
    });

    const reopened = fixture.openRepository();
    equal(reopened.listRuns('household-legacy').length, 1);
    reopened.close();
  });
});

describe('SQLite Accounting migration persistence and compatibility', () => {
  test('restores runs, transactions, and balances after close and reopen', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const plan = createResolvedSyntheticPlan();
    const repository = fixture.openRepository();
    const committed = commitPlan(repository, plan);
    equal(committed.status, 'committed');
    if (committed.status !== 'committed') return;
    const expectedRun = structuredClone(committed.run);
    repository.close();

    const reopened = fixture.openRepository();
    deepStrictEqual(reopened.findRunById(plan.householdId, plan.migrationRunId), expectedRun);
    deepStrictEqual(reopened.listRuns(plan.householdId), [expectedRun]);
    deepStrictEqual(reopened.listActiveTransactions(plan.householdId), plan.transactions);
    deepStrictEqual(reopened.listActiveBalances(plan.householdId), plan.balances);
  });

  test('round-trips exact identifiers, dates, currency, amounts, and optional metadata', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const plan = structuredClone(createResolvedSyntheticPlan('household:精確'));
    plan.migrationRunId = 'run:精確/01';
    plan.sourceFingerprint = 'fingerprint:精確/01';
    for (const transaction of plan.transactions) {
      transaction.householdId = plan.householdId;
      transaction.migrationRunId = plan.migrationRunId;
    }
    for (const balance of plan.balances) {
      balance.householdId = plan.householdId;
      balance.migrationRunId = plan.migrationRunId;
    }
    const firstTransaction = plan.transactions[0];
    if (firstTransaction === undefined) throw new Error('Synthetic transaction missing.');
    firstTransaction.recordId = 'record:收入/精確';
    firstTransaction.occurredOn = '2026/07/20 UTC+08:00';
    firstTransaction.currency = 'TWD-新臺幣';
    firstTransaction.sourceMagnitude = -0;
    firstTransaction.sourceImportBatch = {
      id: '批次-01',
      importedAt: -0,
      label: '精確批次',
      sourceFileName: '精確.csv',
    };
    const firstBalance = plan.balances[0];
    if (firstBalance === undefined) throw new Error('Synthetic balance missing.');
    firstBalance.recordId = 'balance:精確/01';
    firstBalance.snapshotOn = '2026/07/21 exact';
    firstBalance.sourceCurrency = 'TWD-新臺幣';
    firstBalance.sourceSignedBalance = Number.MAX_VALUE;

    const repository = fixture.openRepository();
    const committed = commitPlan(repository, plan);
    equal(committed.status, 'committed');
    repository.close();

    const reopened = fixture.openRepository();
    deepStrictEqual(reopened.listActiveTransactions(plan.householdId), plan.transactions);
    deepStrictEqual(reopened.listActiveBalances(plan.householdId), plan.balances);
    ok(Object.is(
      reopened.listActiveTransactions(plan.householdId)[0]?.sourceMagnitude,
      -0,
    ));
    ok(Object.is(
      reopened.listActiveTransactions(plan.householdId)[0]?.sourceImportBatch?.importedAt,
      -0,
    ));
  });

  test('persists rollback audit while removing active rows across reopen', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();
    const committed = commitPlan(repository);
    equal(committed.status, 'committed');
    if (committed.status !== 'committed') return;
    const rolledBack = rollbackAccountingMigration({
      householdId: committed.run.householdId,
      migrationRunId: committed.run.migrationRunId,
      repository,
    });
    equal(rolledBack.status, 'rolled_back');
    repository.close();

    const reopened = fixture.openRepository();
    const ledger = readAccountingLedger(reopened, committed.run.householdId);
    equal(ledger.transactions.length, 0);
    equal(ledger.balances.length, 0);
    equal(ledger.migrationRuns.length, 1);
    equal(ledger.migrationRuns[0]?.status, 'rolled_back');
    equal(ledger.migrationRuns[0]?.committedTransactionCount, 2);
    equal(ledger.migrationRuns[0]?.committedBalanceCount, 1);
  });

  test('isolates all reads, commits, and rollback attempts by household', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();
    const alpha = commitPlan(repository, createResolvedSyntheticPlan('household-alpha'));
    const beta = commitPlan(repository, createResolvedSyntheticPlan('household-beta'));
    equal(alpha.status, 'committed');
    equal(beta.status, 'committed');
    if (alpha.status !== 'committed') return;

    equal(repository.findRunById('household-beta', alpha.run.migrationRunId), undefined);
    equal(repository.listRuns('household-alpha').length, 1);
    equal(repository.listRuns('household-beta').length, 1);
    equal(repository.listActiveTransactions('household-alpha').length, 2);
    equal(repository.listActiveTransactions('household-beta').length, 2);

    const crossHouseholdRollback = rollbackAccountingMigration({
      householdId: 'household-beta',
      migrationRunId: alpha.run.migrationRunId,
      repository,
    });
    equal(crossHouseholdRollback.status, 'not_found');
    equal(repository.listActiveTransactions('household-alpha').length, 2);
  });

  test('preserves commit, rollback, and recommit idempotency semantics', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();
    const plan = createResolvedSyntheticPlan();
    const first = commitPlan(repository, plan);
    const repeated = commitPlan(repository, plan);
    equal(first.status, 'committed');
    equal(repeated.status, 'existing');
    equal(repeated.createdTransactionCount, 0);
    equal(repeated.createdBalanceCount, 0);
    if (first.status !== 'committed') return;

    const rollbackInput = {
      householdId: plan.householdId,
      migrationRunId: first.run.migrationRunId,
      repository,
    };
    equal(rollbackAccountingMigration(rollbackInput).status, 'rolled_back');
    const repeatedRollback = rollbackAccountingMigration(rollbackInput);
    equal(repeatedRollback.status, 'existing');
    equal(repeatedRollback.removedTransactionCount, 0);
    equal(repeatedRollback.removedBalanceCount, 0);
    const recommit = commitPlan(repository, plan);
    equal(recommit.status, 'existing');
    equal(recommit.run.status, 'rolled_back');
    equal(repository.listActiveTransactions(plan.householdId).length, 0);
  });

  test('keeps different database files completely independent', async t => {
    const firstFixture = await createSqliteAccountingRepositoryFixture(t);
    const secondFixture = await createSqliteAccountingRepositoryFixture(t);
    notEqual(firstFixture.databasePath, secondFixture.databasePath);
    const firstRepository = firstFixture.openRepository();
    const secondRepository = secondFixture.openRepository();
    equal(commitPlan(firstRepository).status, 'committed');
    equal(secondRepository.listRuns('household-alpha').length, 0);
    equal(secondRepository.listActiveTransactions('household-alpha').length, 0);
    equal(secondRepository.listActiveBalances('household-alpha').length, 0);
  });
});

describe('SQLite Accounting migration atomicity and safe failures', () => {
  test('rolls back a multi-row commit after a natural NOT NULL constraint failure', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();
    const plan = structuredClone(createResolvedSyntheticPlan());
    const invalidTransaction = plan.transactions[1];
    if (invalidTransaction === undefined) throw new Error('Synthetic transaction missing.');
    (invalidTransaction as unknown as { householdId: null }).householdId = null;

    const result = commitPlan(repository, plan);
    equal(result.status, 'failed');
    if (result.status !== 'failed') return;
    equal(result.message, 'Accounting migration SQLite repository operation failed.');
    const ledger = readAccountingLedger(repository, plan.householdId);
    equal(ledger.migrationRuns.length, 0);
    equal(ledger.transactions.length, 0);
    equal(ledger.balances.length, 0);
    equal(/constraint|not null/i.test(result.message), false);
  });

  test('rolls back row deletion when SQLite naturally rejects the run audit update', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();
    const committed = commitPlan(repository);
    equal(committed.status, 'committed');
    if (committed.status !== 'committed') return;
    const before = readAccountingLedger(repository, committed.run.householdId);

    withRawDatabase(fixture.databasePath, database => {
      database.exec(`
        CREATE TRIGGER reject_rollback_audit
        BEFORE UPDATE ON migration_runs
        BEGIN
          SELECT RAISE(ABORT, 'synthetic rollback trigger');
        END;
      `);
    });

    const result = rollbackAccountingMigration({
      householdId: committed.run.householdId,
      migrationRunId: committed.run.migrationRunId,
      repository,
    });
    equal(result.status, 'failed');
    if (result.status !== 'failed') return;
    equal(result.message, 'Accounting migration SQLite repository operation failed.');
    deepStrictEqual(readAccountingLedger(repository, committed.run.householdId), before);
    equal(/trigger|abort/i.test(result.message), false);
  });

  test('fails safely when a stored transaction payload is malformed', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();
    equal(commitPlan(repository).status, 'committed');
    repository.close();

    withRawDatabase(fixture.databasePath, database => {
      database.prepare(`
        UPDATE committed_transactions
        SET payload = ?
        WHERE entry_order = (
          SELECT entry_order FROM committed_transactions ORDER BY entry_order LIMIT 1
        )
      `).run('not-json');
    });

    const reopened = fixture.openRepository();
    throws(
      () => reopened.listActiveTransactions('household-alpha'),
      { message: 'Stored Accounting migration data is malformed.' },
    );
  });

  test('does not consult environment variables or network APIs', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const source = await readFile(
      new URL('../src/accounting/sqlite-migration-repository.ts', import.meta.url),
      'utf8',
    );
    equal(source.includes('process.env'), false);
    equal(source.includes('fetch('), false);

    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = (() => {
      networkCalls += 1;
      throw new Error('Network access is forbidden.');
    }) as typeof fetch;
    try {
      const repository = fixture.openRepository();
      equal(commitPlan(repository).status, 'committed');
      repository.listRuns('household-alpha');
    } finally {
      globalThis.fetch = originalFetch;
    }
    equal(networkCalls, 0);
    match(fixture.databasePath, /^\/private\/tmp\/fp2-b014-sqlite-db\//);
  });
});
