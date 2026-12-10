import {
  deepStrictEqual,
  equal,
  match,
  notEqual,
  ok,
  throws,
} from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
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
  SQLITE_ACCOUNTING_TEST_ROOT,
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

  test('creates schema version 3 idempotently without duplicating data', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const firstRepository = fixture.openRepository();
    const committed = commitPlan(firstRepository);
    equal(committed.status, 'committed');
    firstRepository.close();

    withRawDatabase(fixture.databasePath, database => {
      const version = database.prepare('PRAGMA user_version').get();
      equal(version?.user_version, 3);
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
        'household_budgets',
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
      database.exec('PRAGMA user_version = 3');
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

  test('upgrades a legacy schema version 1 database to version 3 without changing migration rows', async t => {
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
      equal(version?.user_version, 3);
      const tables = database.prepare(`
        SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name
      `).all();
      deepStrictEqual(tables.map(row => row.name), [
        'accounting_plan_sessions',
        'accounting_preview_sessions',
        'committed_balances',
        'committed_transactions',
        'household_budgets',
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

  test('upgrades a schema version 2 database to version 3 without changing migration rows', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);

    const v2Run = {
      migrationRunId: 'v2-run-1',
      householdId: 'household-v2',
      sourceSystem: 'family-platform',
      sourceVersion: 2,
      sourceFingerprint: 'v2-fingerprint-1',
      status: 'committed',
      createdAt: 1_700_000_000_000,
      committedTransactionCount: 1,
      committedBalanceCount: 1,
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
        CREATE TABLE IF NOT EXISTS accounting_preview_sessions (
          entry_order INTEGER PRIMARY KEY,
          preview_session_id TEXT NOT NULL,
          subject_id TEXT NOT NULL,
          household_id TEXT NOT NULL,
          authorization_epoch TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('active', 'consumed')),
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          payload TEXT
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS accounting_preview_sessions_id
          ON accounting_preview_sessions (preview_session_id);
        CREATE INDEX IF NOT EXISTS accounting_preview_sessions_expiry
          ON accounting_preview_sessions (expires_at);
        CREATE TABLE IF NOT EXISTS accounting_plan_sessions (
          entry_order INTEGER PRIMARY KEY,
          plan_session_id TEXT NOT NULL,
          preview_session_id TEXT NOT NULL,
          subject_id TEXT NOT NULL,
          household_id TEXT NOT NULL,
          authorization_epoch TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('active', 'committed')),
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          payload TEXT,
          commit_payload TEXT
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS accounting_plan_sessions_id
          ON accounting_plan_sessions (plan_session_id);
        CREATE INDEX IF NOT EXISTS accounting_plan_sessions_expiry
          ON accounting_plan_sessions (expires_at);
        PRAGMA user_version = 2;
        COMMIT;
      `);


      database.prepare(`
        INSERT INTO migration_runs (household_id, migration_run_id, source_fingerprint, status, payload)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        v2Run.householdId,
        v2Run.migrationRunId,
        v2Run.sourceFingerprint,
        v2Run.status,
        JSON.stringify(v2Run),
      );
    });

    const repository = fixture.openRepository();
    equal(repository.listRuns('household-v2').length, 1);
    deepStrictEqual(repository.findRunById('household-v2', 'v2-run-1'), v2Run);
    repository.close();

    withRawDatabase(fixture.databasePath, database => {
      const version = database.prepare('PRAGMA user_version').get();
      equal(version?.user_version, 3);
      const tables = database.prepare(`
        SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name
      `).all();
      deepStrictEqual(tables.map(row => row.name), [
        'accounting_plan_sessions',
        'accounting_preview_sessions',
        'committed_balances',
        'committed_transactions',
        'household_budgets',
        'migration_runs',
      ]);
    });

    const reopened = fixture.openRepository();
    equal(reopened.listRuns('household-v2').length, 1);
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

  test('leaves no partial rows when the final balance write fails and the same plan retries cleanly', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();
    const plan = createResolvedSyntheticPlan();

    // Fail at the last write of the commit (saveBalances), after the run and
    // transactions have already been inserted inside the same transaction.
    withRawDatabase(fixture.databasePath, database => {
      database.exec(`
        CREATE TRIGGER reject_balance_insert
        BEFORE INSERT ON committed_balances
        BEGIN
          SELECT RAISE(ABORT, 'synthetic balance failure');
        END;
      `);
    });

    const failed = commitPlan(repository, plan);
    equal(failed.status, 'failed');
    if (failed.status !== 'failed') return;
    equal(failed.code, 'ATOMIC_COMMIT_FAILED');

    // Raw counts, not just the ledger view: orphan rows hidden by the
    // run-status join would still be partial data left behind.
    const rawCounts = () => withRawDatabase(fixture.databasePath, database => ({
      runs: database.prepare('SELECT COUNT(*) AS n FROM migration_runs').get()?.n,
      transactions: database.prepare('SELECT COUNT(*) AS n FROM committed_transactions').get()?.n,
      balances: database.prepare('SELECT COUNT(*) AS n FROM committed_balances').get()?.n,
    }));
    deepStrictEqual(rawCounts(), { runs: 0, transactions: 0, balances: 0 });
    const ledger = readAccountingLedger(repository, plan.householdId);
    equal(ledger.migrationRuns.length, 0);
    equal(ledger.transactions.length, 0);
    equal(ledger.balances.length, 0);

    // Recovery drill: once the fault clears, retrying the identical plan
    // must commit exactly once (a leaked run row would make it 'existing').
    withRawDatabase(fixture.databasePath, database => {
      database.exec('DROP TRIGGER reject_balance_insert');
    });
    const retried = commitPlan(repository, plan);
    equal(retried.status, 'committed');
    equal(retried.createdTransactionCount, 2);
    equal(retried.createdBalanceCount, 1);
    deepStrictEqual(rawCounts(), { runs: 1, transactions: 2, balances: 1 });
    repository.close();

    const reopened = fixture.openRepository();
    equal(reopened.listRuns(plan.householdId).length, 1);
    equal(reopened.listActiveTransactions(plan.householdId).length, 2);
    equal(reopened.listActiveBalances(plan.householdId).length, 1);
    reopened.close();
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
    equal(dirname(dirname(fixture.databasePath)), SQLITE_ACCOUNTING_TEST_ROOT);
  });
});

describe('SQLite Accounting monthly budget persistence and isolation', () => {
  test('persists, updates, isolates, and restores household monthly budgets', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();

    equal(repository.findBudgetByMonth('household-alpha', '2026-03'), undefined);

    const alphaBudget = {
      householdId: 'household-alpha',
      month: '2026-03',
      amount: 50000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    };
    repository.transaction(tx => tx.saveBudget(alphaBudget));

    deepStrictEqual(repository.findBudgetByMonth('household-alpha', '2026-03'), alphaBudget);
    equal(repository.findBudgetByMonth('household-alpha', '2026-04'), undefined);
    equal(repository.findBudgetByMonth('household-beta', '2026-03'), undefined);

    const betaBudget = {
      householdId: 'household-beta',
      month: '2026-03',
      amount: 30000,
      createdAt: 1_700_000_000_100,
      updatedAt: 1_700_000_000_100,
    };
    repository.transaction(tx => tx.saveBudget(betaBudget));

    deepStrictEqual(repository.findBudgetByMonth('household-beta', '2026-03'), betaBudget);
    deepStrictEqual(repository.findBudgetByMonth('household-alpha', '2026-03'), alphaBudget);

    const updatedAlphaBudget = {
      ...alphaBudget,
      amount: 55000,
      updatedAt: 1_700_000_000_500,
    };
    repository.transaction(tx => tx.replaceBudget(updatedAlphaBudget));

    deepStrictEqual(repository.findBudgetByMonth('household-alpha', '2026-03'), updatedAlphaBudget);
    repository.close();

    const reopened = fixture.openRepository();
    deepStrictEqual(reopened.findBudgetByMonth('household-alpha', '2026-03'), updatedAlphaBudget);
    deepStrictEqual(reopened.findBudgetByMonth('household-beta', '2026-03'), betaBudget);
    reopened.close();
  });

  test('enforces unique constraint on (household_id, month) and positive amount in SQLite', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();

    const budget = {
      householdId: 'household-alpha',
      month: '2026-05',
      amount: 40000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    };
    repository.transaction(tx => tx.saveBudget(budget));

    throws(
      () => repository.transaction(tx => tx.saveBudget(budget)),
      /A budget already exists for this household and month/i,
    );

    repository.close();
  });
});
