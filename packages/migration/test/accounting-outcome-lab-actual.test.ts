import { equal, match, ok } from 'node:assert/strict';
import { describe, test } from 'node:test';
import { executeSyntheticAccountingMigrationWorkflow } from '../src/index.js';

describe('Accounting Outcome Lab — Actual FP2-B016 Workflow Result', () => {
  test('executes a real synthetic FP2-B016 workflow and records verifiable lineage metrics', async () => {
    const actualResult = await executeSyntheticAccountingMigrationWorkflow();

    // Verify non-empty migration run ID
    ok(actualResult.migrationRunId.length > 0);

    // Verify accepted / rejected / duplicate counts from workflow
    equal(actualResult.acceptedCount, 3); // 2 transactions + 1 balance
    equal(actualResult.rejectedCount, 0);
    equal(actualResult.duplicateCount, 0);

    // Verify committed ledger row count
    equal(actualResult.committedLedgerRowCount, 3);

    // Verify restart persistence
    equal(actualResult.restartPersistenceObserved, true);

    // Verify committed replay (idempotency)
    equal(actualResult.committedReplayObserved, true);

    // Verify rollback audit visibility
    equal(actualResult.rollbackAuditVisible, true);
    equal(actualResult.removedTransactionCount, 2);
    equal(actualResult.removedBalanceCount, 1);

    // Verify household and authorization boundaries without sensitive payload
    equal(actualResult.householdBoundary, 'household-outcome-lab-actual');
    equal(actualResult.authorizationBoundary, 'subject:subject-outcome-lab-actual');
  });
});
