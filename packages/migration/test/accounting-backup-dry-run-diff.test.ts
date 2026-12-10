import { deepStrictEqual, equal } from 'node:assert/strict';
import { describe, test } from 'node:test';
import { commitAccountingMigration } from '../src/accounting/commit.js';
import {
  diffAccountingBackupPreview,
  readAccountingBackupDryRunDiff,
} from '../src/accounting/dry-run-diff.js';
import { InMemoryAccountingMigrationRepository } from '../src/accounting/in-memory-repository.js';
import { readAccountingLedger } from '../src/accounting/ledger.js';
import { planAccountingMigration } from '../src/accounting/plan.js';
import { previewAccountingBackup } from '../src/accounting/preview.js';
import { rollbackAccountingMigration } from '../src/accounting/rollback.js';
import {
  explicitTransactionCurrencies,
  fixedClock,
} from './fixtures/accounting-application-core.js';
import { validAccountingBackupV2 } from './fixtures/valid-accounting-backup-v2.js';

const HOUSEHOLD = 'household-alpha';

const previewOf = (backup: unknown = structuredClone(validAccountingBackupV2)) =>
  previewAccountingBackup(backup, HOUSEHOLD);

const commitPreview = (
  repository: InMemoryAccountingMigrationRepository,
  preview = previewOf(),
) => {
  const planned = planAccountingMigration(preview, explicitTransactionCurrencies);
  if (planned.status !== 'ready') throw new Error('Synthetic preview must plan.');
  return commitAccountingMigration({ plan: planned.plan, repository, clock: fixedClock });
};

describe('Accounting Backup dry-run diff', () => {
  test('predicts creation counts for a new source and matches the actual commit', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const preview = previewOf();

    const diff = readAccountingBackupDryRunDiff(preview, repository);
    equal(diff.replay, 'new_source');
    equal(diff.existingRun, undefined);
    equal(diff.wouldCreateTransactionCount, 2);
    equal(diff.wouldCreateBalanceCount, 1);
    deepStrictEqual(diff.newTransactionLegacyIds, ['tx-income-1', 'tx-expense-1']);
    deepStrictEqual(diff.newBalanceLegacyIds, ['balance-1']);
    deepStrictEqual(diff.alreadyActiveTransactionLegacyIds, []);
    deepStrictEqual(diff.alreadyActiveBalanceLegacyIds, []);

    const committed = commitPreview(repository, preview);
    equal(committed.status, 'committed');
    equal(committed.createdTransactionCount, diff.wouldCreateTransactionCount);
    equal(committed.createdBalanceCount, diff.wouldCreateBalanceCount);
  });

  test('reports an idempotent replay as zero-create and the replay writes nothing', () => {
    let repositoryWrites = 0;
    const repository = new InMemoryAccountingMigrationRepository({
      beforeTransactionCommit: () => {
        repositoryWrites += 1;
      },
    });
    const preview = previewOf();
    const first = commitPreview(repository, preview);
    equal(first.status, 'committed');
    const ledgerBefore = readAccountingLedger(repository, HOUSEHOLD);
    const writesBefore = repositoryWrites;

    const diff = readAccountingBackupDryRunDiff(previewOf(), repository);
    equal(diff.replay, 'existing_run');
    equal(diff.existingRun?.status, 'committed');
    equal(diff.existingRun?.migrationRunId, first.run.migrationRunId);
    equal(diff.wouldCreateTransactionCount, 0);
    equal(diff.wouldCreateBalanceCount, 0);
    deepStrictEqual(diff.alreadyActiveTransactionLegacyIds, ['tx-income-1', 'tx-expense-1']);
    deepStrictEqual(diff.alreadyActiveBalanceLegacyIds, ['balance-1']);
    deepStrictEqual(diff.newTransactionLegacyIds, []);
    deepStrictEqual(diff.newBalanceLegacyIds, []);
    equal(repositoryWrites, writesBefore, 'dry-run diff must not write');

    const replay = commitPreview(repository, previewOf());
    equal(replay.status, 'existing');
    equal(replay.createdTransactionCount, diff.wouldCreateTransactionCount);
    equal(replay.createdBalanceCount, diff.wouldCreateBalanceCount);
    equal(repositoryWrites, writesBefore, 'replay must not write');
    deepStrictEqual(readAccountingLedger(repository, HOUSEHOLD), ledgerBefore);
  });

  test('surfaces legacy-ID overlap for a modified backup that commit would re-create', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    commitPreview(repository);

    const modified = structuredClone(validAccountingBackupV2);
    modified.createdAt += 1;
    const modifiedPreview = previewOf(modified);

    const diff = readAccountingBackupDryRunDiff(modifiedPreview, repository);
    equal(diff.replay, 'new_source');
    deepStrictEqual(diff.alreadyActiveTransactionLegacyIds, ['tx-income-1', 'tx-expense-1']);
    deepStrictEqual(diff.alreadyActiveBalanceLegacyIds, ['balance-1']);
    // Idempotency is fingerprint-scoped, so the diff must not promise dedupe
    // the commit path does not perform.
    equal(diff.wouldCreateTransactionCount, 2);
    equal(diff.wouldCreateBalanceCount, 1);

    const committed = commitPreview(repository, modifiedPreview);
    equal(committed.status, 'committed');
    equal(committed.createdTransactionCount, diff.wouldCreateTransactionCount);
    equal(readAccountingLedger(repository, HOUSEHOLD).transactions.length, 4);
  });

  test('still reports zero-create after the existing run was rolled back', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const committed = commitPreview(repository);
    equal(committed.status, 'committed');
    rollbackAccountingMigration({
      householdId: HOUSEHOLD,
      migrationRunId: committed.run.migrationRunId,
      repository,
    });

    const diff = readAccountingBackupDryRunDiff(previewOf(), repository);
    equal(diff.replay, 'existing_run');
    equal(diff.existingRun?.status, 'rolled_back');
    equal(diff.wouldCreateTransactionCount, 0);
    equal(diff.wouldCreateBalanceCount, 0);
    deepStrictEqual(diff.alreadyActiveTransactionLegacyIds, []);
  });

  test('ignores existing state belonging to another household', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    commitPreview(repository, previewAccountingBackup(
      structuredClone(validAccountingBackupV2),
      'household-beta',
    ));

    const diff = diffAccountingBackupPreview(previewOf(), {
      runs: repository.listRuns('household-beta'),
      transactions: repository.listActiveTransactions('household-beta'),
      balances: repository.listActiveBalances('household-beta'),
    });
    equal(diff.replay, 'new_source');
    equal(diff.wouldCreateTransactionCount, 2);
    deepStrictEqual(diff.alreadyActiveTransactionLegacyIds, []);
  });

  test('does not mutate the preview or the existing snapshot', () => {
    const repository = new InMemoryAccountingMigrationRepository();
    commitPreview(repository);
    const preview = previewOf();
    const existing = {
      runs: repository.listRuns(HOUSEHOLD),
      transactions: repository.listActiveTransactions(HOUSEHOLD),
      balances: repository.listActiveBalances(HOUSEHOLD),
    };
    const previewBefore = structuredClone(preview);
    const existingBefore = structuredClone(existing);

    diffAccountingBackupPreview(preview, existing);

    deepStrictEqual(preview, previewBefore);
    deepStrictEqual(existing, existingBefore);
  });
});
