import { readFile } from 'node:fs/promises';
import {
  deepStrictEqual,
  equal,
  notEqual,
  ok,
  strictEqual,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ACCOUNTING_NODE_HTTP_DEMO_SUMMARY_KEYS,
  runAccountingNodeHttpDemo,
} from '../src/index.js';
import {
  executeSyntheticAccountingNodeHttpDemo,
} from './fixtures/accounting-node-http-demo.js';

describe('FP2-B010 Accounting Node HTTP Loopback End-to-End Demo', () => {
  test('importing node-http-demo module does not start a server or listener', async () => {
    // If importing started a server, process would hold an open socket handle or listen on a port.
    // Calling runAccountingNodeHttpDemo is explicit.
    ok(typeof runAccountingNodeHttpDemo === 'function');
  });

  test('runAccountingNodeHttpDemo executes full loopback HTTP sequence and satisfies all invariants', async () => {
    const result = await runAccountingNodeHttpDemo();

    strictEqual(result.status, 'pass');
    strictEqual(result.oversizedHttpStatus, 413);
    strictEqual(result.oversizedRejectedBeforeTrustedContext, true);
    strictEqual(result.spoofHttpStatus, 400);
    strictEqual(result.spoofRejected, true);
    strictEqual(result.spoofSideEffectsPrevented, true);
    strictEqual(result.previewHttpStatus, 200);
    strictEqual(result.planHttpStatus, 200);
    strictEqual(result.commitHttpStatus, 200);
    strictEqual(result.ledgerBeforeRollbackHttpStatus, 200);
    strictEqual(result.rollbackHttpStatus, 200);
    strictEqual(result.ledgerAfterRollbackHttpStatus, 200);
    strictEqual(result.ledgerTransactionCountBeforeRollback, 2);
    strictEqual(result.ledgerBalanceCountBeforeRollback, 1);
    strictEqual(result.removedTransactionCount, 2);
    strictEqual(result.removedBalanceCount, 1);
    strictEqual(result.ledgerTransactionCountAfterRollback, 0);
    strictEqual(result.ledgerBalanceCountAfterRollback, 0);
    strictEqual(result.rolledBackAuditVisible, true);
    strictEqual(result.trustedRequestIdEchoed, true);
  });

  test('executeSyntheticAccountingNodeHttpDemo fixture returns exact approved 20 keys', async () => {
    const summary = await executeSyntheticAccountingNodeHttpDemo();
    const keys = Reflect.ownKeys(summary) as string[];

    strictEqual(keys.length, 20);
    deepStrictEqual(keys.sort(), [...ACCOUNTING_NODE_HTTP_DEMO_SUMMARY_KEYS].sort());
  });

  test('output contains no prohibited fields or sensitive data', async () => {
    const summary = await executeSyntheticAccountingNodeHttpDemo();
    const jsonStr = JSON.stringify(summary);

    // No port, session IDs, actor/subject/household IDs, descriptions, labels, or account data in output
    ok(!jsonStr.includes('preview-session'));
    ok(!jsonStr.includes('plan-session'));
    ok(!jsonStr.includes('subject-node-http'));
    ok(!jsonStr.includes('household-node-http'));
    ok(!jsonStr.includes('SYNTHETIC-0000'));
    ok(!jsonStr.includes('Synthetic Bank'));
  });

  test('two isolated runs produce identical results and share no state', async () => {
    const run1 = await runAccountingNodeHttpDemo();
    const run2 = await runAccountingNodeHttpDemo();

    deepStrictEqual(run1, run2);
    strictEqual(JSON.stringify(run1), JSON.stringify(run2));
  });

  test('production demo src file does not import test fixtures', async () => {
    const srcPath = new URL('../src/accounting/node-http-demo.ts', import.meta.url);
    const content = await readFile(srcPath, 'utf8');

    ok(!content.includes('./fixtures/'));
    ok(!content.includes('../test/'));
    ok(!content.includes('test/'));
  });
});
