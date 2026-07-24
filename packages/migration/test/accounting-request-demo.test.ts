import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ACCOUNTING_REQUEST_DEMO_SUMMARY_KEYS,
  handleAccountingRequest,
  runAccountingRequestDemo,
  type AccountingRequestWorkflow,
} from '../src/index.js';
import {
  createSyntheticAccountingRequestDemoInput,
  executeSyntheticAccountingRequestDemo,
  syntheticRequestDemoSpoofedRequest,
  syntheticRequestDemoTrustedContext,
  syntheticRequestDemoTrustedRequestId,
} from './fixtures/accounting-request-demo.js';

describe('Accounting request-boundary headless demo', () => {
  test('the exact approved summary keys, nothing more', async () => {
    const summary = await executeSyntheticAccountingRequestDemo();
    deepStrictEqual(Object.keys(summary).sort(), [...ACCOUNTING_REQUEST_DEMO_SUMMARY_KEYS].sort());
  });

  test('passes end to end through the request adapter only', async () => {
    const summary = await executeSyntheticAccountingRequestDemo();
    deepStrictEqual(summary, {
      status: 'pass',
      spoofRejected: true,
      spoofSideEffectsPrevented: true,
      previewTransactionCount: 2,
      previewBalanceCount: 1,
      planStatus: 'ready',
      commitStatus: 'committed',
      migrationRunId: summary.migrationRunId,
      ledgerTransactionCountBeforeRollback: 2,
      ledgerBalanceCountBeforeRollback: 1,
      rollbackStatus: 'rolled_back',
      removedTransactionCount: 2,
      removedBalanceCount: 1,
      ledgerTransactionCountAfterRollback: 0,
      ledgerBalanceCountAfterRollback: 0,
      rolledBackAuditVisible: true,
      trustedRequestIdsEchoed: true,
    });
    ok(summary.migrationRunId.length > 0);
  });

  test('two isolated runs produce identical, deterministic summaries', async () => {
    const first = await executeSyntheticAccountingRequestDemo();
    const second = await executeSyntheticAccountingRequestDemo();
    deepStrictEqual(first, second);
  });

  test('two runs do not share repository or session state', async () => {
    const firstInput = createSyntheticAccountingRequestDemoInput();
    const secondInput = createSyntheticAccountingRequestDemoInput();
    const first = await runAccountingRequestDemo(firstInput);
    const second = await runAccountingRequestDemo(secondInput);
    equal(first.ledgerTransactionCountBeforeRollback, second.ledgerTransactionCountBeforeRollback);
    equal(first.commitStatus, 'committed');
    equal(second.commitStatus, 'committed');
  });

  test('the spoofed request is rejected with zero workflow calls before any legitimate call', async () => {
    let callCount = 0;
    const countingWorkflow: AccountingRequestWorkflow = {
      startPreview: () => {
        callCount += 1;
        throw new Error('must not be called for a spoofed request');
      },
      preparePlan: () => {
        callCount += 1;
        throw new Error('must not be called for a spoofed request');
      },
      commitPlan: () => {
        callCount += 1;
        throw new Error('must not be called for a spoofed request');
      },
      readLedgerView: () => {
        callCount += 1;
        throw new Error('must not be called for a spoofed request');
      },
      rollbackMigrationView: () => {
        callCount += 1;
        throw new Error('must not be called for a spoofed request');
      },
    };

    const result = await handleAccountingRequest(
      countingWorkflow,
      syntheticRequestDemoTrustedContext,
      syntheticRequestDemoSpoofedRequest,
    );

    deepStrictEqual(result, {
      ok: false,
      error: { code: 'invalid_request' },
      requestId: syntheticRequestDemoTrustedRequestId,
    });
    equal(callCount, 0);
  });

  test('a payload-carried request ID cannot affect the echoed trusted request ID', async () => {
    let callCount = 0;
    const countingWorkflow: AccountingRequestWorkflow = {
      startPreview: () => {
        callCount += 1;
        throw new Error('unreachable');
      },
      preparePlan: () => {
        callCount += 1;
        throw new Error('unreachable');
      },
      commitPlan: () => {
        callCount += 1;
        throw new Error('unreachable');
      },
      readLedgerView: () => {
        callCount += 1;
        throw new Error('unreachable');
      },
      rollbackMigrationView: () => {
        callCount += 1;
        throw new Error('unreachable');
      },
    };

    const result = await handleAccountingRequest(countingWorkflow, syntheticRequestDemoTrustedContext, {
      operation: 'read_ledger',
      payload: { requestId: 'attacker-supplied-request-id' },
    });

    deepStrictEqual(result, {
      ok: false,
      error: { code: 'invalid_request' },
      requestId: syntheticRequestDemoTrustedRequestId,
    });
    equal(callCount, 0);
  });

  test('the production demo module does not import test fixtures', async () => {
    const fs = await import('node:fs/promises');
    const url = new URL('../src/accounting/request-demo.ts', import.meta.url);
    const source = await fs.readFile(url, 'utf8');
    equal(/from ['"].*\/test\//.test(source), false);
    equal(source.includes("fixtures/"), false);
  });

  test('stdout of the executable demo is exactly one JSON line with the approved keys', async () => {
    const { execFileSync } = await import('node:child_process');
    const cwd = new URL('../', import.meta.url);
    const output = execFileSync(
      process.execPath,
      ['--import', 'tsx', 'test/fixtures/accounting-request-demo.ts'],
      { cwd, encoding: 'utf8' },
    );
    const lines = output.trim().split('\n');
    equal(lines.length, 1);
    const parsed = JSON.parse(lines[0] ?? '');
    deepStrictEqual(Object.keys(parsed).sort(), [...ACCOUNTING_REQUEST_DEMO_SUMMARY_KEYS].sort());
    equal(parsed.status, 'pass');

    // migrationRunId is an approved field and, by this codebase's existing deterministic-ID
    // format (see plan.ts), legitimately embeds the household ID — only the subject ID,
    // session IDs, and raw backup labels are actual disclosure violations here.
    const forbiddenSubstrings = [
      'subject-request-demo',
      'preview-session',
      'plan-session',
      'Synthetic Bank',
      'Synthetic Member',
      'description',
      'stack',
    ];
    for (const forbidden of forbiddenSubstrings) {
      equal(output.includes(forbidden), false, `stdout must not contain ${forbidden}`);
    }
  });

  test('two separate process invocations produce byte-identical stdout', async () => {
    const { execFileSync } = await import('node:child_process');
    const cwd = new URL('../', import.meta.url);
    const run = () =>
      execFileSync(process.execPath, ['--import', 'tsx', 'test/fixtures/accounting-request-demo.ts'], {
        cwd,
        encoding: 'utf8',
      });
    equal(run(), run());
  });
});
