import {
  deepStrictEqual,
  equal,
  notStrictEqual,
  ok,
  rejects,
  throws,
} from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import type { AccountingAuthorizationPort } from '@family-platform/domain';
import {
  ACCOUNTING_MIGRATION_DEMO_SUMMARY_KEYS,
  createAccountingMigrationApplication,
  InMemoryAccountingMigrationRepository,
  runAccountingMigrationDemo,
} from '../src/index.js';
import {
  createSyntheticAccountingDemoContext,
  executeSyntheticAccountingDemo,
  syntheticDemoActor,
  syntheticDemoCapabilities,
  syntheticDemoClock,
  syntheticDemoHouseholdId,
} from './fixtures/accounting-composition-demo.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const stripKnownNodeSqliteWarning = (stderr: string): string =>
  stderr.replace(
    /\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time\r?\n\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\r?\n?/g,
    '',
  );

const snapshotWorkspaceEntries = async (): Promise<string[]> => {
  const entries = await readdir(packageRoot, { recursive: true });
  return entries.map(String).sort();
};

describe('Accounting migration composition root', () => {
  test('accepts the required explicit dependencies and returns the service facade', async () => {
    const context = createSyntheticAccountingDemoContext();
    const application = createAccountingMigrationApplication(context.input.dependencies);
    const result = await application.readAccountingLedger({
      actor: syntheticDemoActor,
      householdId: syntheticDemoHouseholdId,
    });
    equal(result.status, 'success');
    deepStrictEqual(
      context.authorizationRequests.map(request => request.capability),
      ['accounting.ledger.read'],
    );
  });

  test('creates no singleton and applications with separate repositories share no state', async () => {
    const first = createSyntheticAccountingDemoContext();
    const second = createSyntheticAccountingDemoContext();
    const firstApplication = createAccountingMigrationApplication(first.input.dependencies);
    const secondApplication = createAccountingMigrationApplication(second.input.dependencies);
    notStrictEqual(firstApplication, secondApplication);
    notStrictEqual(first.repository, second.repository);

    const firstSummary = await runAccountingMigrationDemo(first.input);
    equal(firstSummary.commitStatus, 'committed');
    equal(first.repository.listRuns(syntheticDemoHouseholdId).length, 1);
    equal(second.repository.listRuns(syntheticDemoHouseholdId).length, 0);

    const secondLedger = await secondApplication.readAccountingLedger({
      actor: syntheticDemoActor,
      householdId: syntheticDemoHouseholdId,
    });
    equal(secondLedger.status, 'success');
    if (secondLedger.status === 'success') {
      equal(secondLedger.value.migrationRuns.length, 0);
    }
  });

  test('requires authorization, repository, and clock rather than creating defaults', () => {
    const context = createSyntheticAccountingDemoContext();
    throws(
      () => createAccountingMigrationApplication({
        ...context.input.dependencies,
        authorization: undefined as unknown as AccountingAuthorizationPort,
      }),
      /authorization dependency is required/,
    );
    throws(
      () => createAccountingMigrationApplication({
        ...context.input.dependencies,
        repository: undefined as unknown as InMemoryAccountingMigrationRepository,
      }),
      /repository dependency is required/,
    );
    throws(
      () => createAccountingMigrationApplication({
        ...context.input.dependencies,
        clock: undefined as unknown as typeof syntheticDemoClock,
      }),
      /clock dependency is required/,
    );
  });

  test('does not replace a denying authorization adapter with default allow behavior', async () => {
    const context = createSyntheticAccountingDemoContext('accounting.backup.preview');
    const application = createAccountingMigrationApplication(context.input.dependencies);
    const result = await application.previewAccountingBackup({
      actor: syntheticDemoActor,
      householdId: syntheticDemoHouseholdId,
      backup: context.input.backup,
    });
    equal(result.status, 'error');
    equal(context.repository.listRuns(syntheticDemoHouseholdId).length, 0);
  });
});

describe('Synthetic authorized Accounting migration demo', () => {
  test('completes preview, explicit-currency plan, commit, ledger, rollback, and audit', async () => {
    const summary = await executeSyntheticAccountingDemo();
    deepStrictEqual(summary, {
      previewAcceptedTransactionCount: 2,
      previewAcceptedBalanceCount: 1,
      previewRejectedCount: 0,
      previewDuplicateCount: 0,
      previewUnmappedCount: 2,
      planStatus: 'ready',
      commitStatus: 'committed',
      migrationRunId: summary.migrationRunId,
      committedTransactionCount: 2,
      committedBalanceCount: 1,
      activeTransactionCountBeforeRollback: 2,
      activeBalanceCountBeforeRollback: 1,
      rollbackStatus: 'rolled_back',
      activeTransactionCountAfterRollback: 0,
      activeBalanceCountAfterRollback: 0,
      migrationRunFinalStatus: 'rolled_back',
    });
    ok(summary.migrationRunId.includes(syntheticDemoHouseholdId));
  });

  test('uses the authorized service for the five exact capabilities', async () => {
    const context = createSyntheticAccountingDemoContext();
    await runAccountingMigrationDemo(context.input);
    deepStrictEqual(
      context.authorizationRequests.map(request => request.capability),
      [
        'accounting.backup.preview',
        'accounting.migration.plan',
        'accounting.migration.commit',
        'accounting.ledger.read',
        'accounting.migration.rollback',
        'accounting.ledger.read',
      ],
    );
    deepStrictEqual(
      [...new Set(context.authorizationRequests.map(request => request.capability))].sort(),
      [...syntheticDemoCapabilities].sort(),
    );
    ok(context.authorizationRequests.every(request =>
      request.subjectId === syntheticDemoActor.subjectId
      && request.householdId === syntheticDemoHouseholdId));
  });

  test('uses explicit transaction currencies and preserves expected committed counts', async () => {
    const context = createSyntheticAccountingDemoContext();
    const summary = await runAccountingMigrationDemo(context.input);
    equal(summary.planStatus, 'ready');
    equal(summary.committedTransactionCount, 2);
    equal(summary.committedBalanceCount, 1);
  });

  test('fails closed before commit when the commit capability is denied', async () => {
    const context = createSyntheticAccountingDemoContext('accounting.migration.commit');
    await rejects(
      runAccountingMigrationDemo(context.input),
      /Synthetic Accounting migration demo invariant failed/,
    );
    equal(context.repository.listRuns(syntheticDemoHouseholdId).length, 0);
    equal(
      context.authorizationRequests.some(
        request => request.capability === 'accounting.ledger.read',
      ),
      false,
    );
  });

  test('returns deterministic equivalent summaries for isolated fixed dependencies', async () => {
    const first = await executeSyntheticAccountingDemo();
    const second = await executeSyntheticAccountingDemo();
    deepStrictEqual(second, first);
  });

  test('returns only the approved sanitized summary keys and values', async () => {
    const summary = await executeSyntheticAccountingDemo();
    deepStrictEqual(
      Object.keys(summary).sort(),
      [...ACCOUNTING_MIGRATION_DEMO_SUMMARY_KEYS].sort(),
    );
    const serialized = JSON.stringify(summary);
    for (const forbidden of [
      'Synthetic Bank',
      'Synthetic Member',
      'Income',
      'Salary',
      'Food',
      'Synthetic income',
      'SYNTHETIC-0000',
      'transactions',
      'accountBalances',
      'password',
      'token',
      'credentials',
      'stack',
    ]) {
      equal(serialized.includes(forbidden), false);
    }
  });

  test('performs no filesystem write or network request', async () => {
    const before = await snapshotWorkspaceEntries();
    const originalFetch = globalThis.fetch;
    let networkRequests = 0;
    globalThis.fetch = (() => {
      networkRequests += 1;
      throw new Error('Network access is forbidden.');
    }) as typeof fetch;
    try {
      await executeSyntheticAccountingDemo();
    } finally {
      globalThis.fetch = originalFetch;
    }
    const after = await snapshotWorkspaceEntries();
    deepStrictEqual(after, before);
    equal(networkRequests, 0);
  });

  test('production composition and demo modules have no forbidden runtime access or fixture coupling', async () => {
    const [compositionSource, demoSource] = await Promise.all([
      readFile(resolve(packageRoot, 'src/accounting/composition.ts'), 'utf8'),
      readFile(resolve(packageRoot, 'src/accounting/demo.ts'), 'utf8'),
    ]);
    const productionSource = `${compositionSource}\n${demoSource}`;
    for (const forbidden of [
      'node:fs',
      'node:http',
      'node:https',
      'node:net',
      'fetch(',
      'process.env',
      'Deno.env',
      'Bun.env',
      '/fixtures/',
      'valid-accounting-backup-v2',
    ]) {
      equal(productionSource.includes(forbidden), false);
    }
    equal(
      /from '\.\/(?:commit|ledger|rollback|repository|in-memory-repository)\.js'/.test(
        demoSource,
      ),
      false,
    );
    equal(demoSource.includes('new InMemoryAccountingMigrationRepository'), false);
  });

  test('workspace demo command exits zero and emits one sanitized JSON summary', () => {
    const result = spawnSync(
      'npm',
      ['run', '--silent', 'demo:accounting-migration'],
      {
        cwd: packageRoot,
        encoding: 'utf8',
      },
    );
    equal(result.status, 0, result.stderr);
    // Node 24 emits this exact runtime warning when the child imports node:sqlite.
    // Preserve all other stderr so application failures still fail the assertion.
    equal(stripKnownNodeSqliteWarning(result.stderr), '');
    const lines = result.stdout.trim().split('\n');
    equal(lines.length, 1);
    const summary = JSON.parse(lines[0]!) as Record<string, unknown>;
    deepStrictEqual(
      Object.keys(summary).sort(),
      [...ACCOUNTING_MIGRATION_DEMO_SUMMARY_KEYS].sort(),
    );
  });
});
