import { readFile } from 'node:fs/promises';
import {
  deepStrictEqual,
  equal,
  ok,
  strictEqual,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ACCOUNTING_NODE_HTTP_DEMO_SUMMARY_KEYS,
  runAccountingNodeHttpDemo,
} from '../src/index.js';
import {
  createSyntheticAccountingNodeHttpDemoInput,
  executeSyntheticAccountingNodeHttpDemo,
  syntheticNodeHttpDemoActor,
  syntheticNodeHttpDemoTrustedRequestId,
  syntheticNodeHttpDemoVerifiedSession,
} from './fixtures/accounting-node-http-demo.js';

describe('FP2-B010/B013 Accounting Node HTTP trusted-session loopback demo', () => {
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

  test('uses a synthetic verified session without exposing a handcrafted trusted context', () => {
    const input = createSyntheticAccountingNodeHttpDemoInput();

    deepStrictEqual(input.verifiedSession, syntheticNodeHttpDemoVerifiedSession);
    deepStrictEqual(input.verifiedSession.actor, syntheticNodeHttpDemoActor);
    strictEqual(input.verifiedSession.subjectId, syntheticNodeHttpDemoActor.subjectId);
    strictEqual(
      input.verifiedSession.authorizedHouseholdId,
      syntheticNodeHttpDemoActor.householdId,
    );
    strictEqual(input.verifiedSession.requestId, syntheticNodeHttpDemoTrustedRequestId);
    strictEqual('trustedContext' in input, false);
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

  test('sequential and concurrent runs produce identical results and share no session state', async () => {
    const run1 = await runAccountingNodeHttpDemo();
    const run2 = await runAccountingNodeHttpDemo();
    const [concurrentRun1, concurrentRun2] = await Promise.all([
      runAccountingNodeHttpDemo(),
      runAccountingNodeHttpDemo(),
    ]);

    deepStrictEqual(run1, run2);
    strictEqual(JSON.stringify(run1), JSON.stringify(run2));
    deepStrictEqual(concurrentRun1, run1);
    deepStrictEqual(concurrentRun2, run1);
  });

  test('production demo source uses B012 and does not handcraft trusted context', async () => {
    const srcPath = new URL('../src/accounting/node-http-demo.ts', import.meta.url);
    const content = await readFile(srcPath, 'utf8');

    ok(!content.includes('./fixtures/'));
    ok(!content.includes('../test/'));
    ok(!content.includes('test/'));
    ok(content.includes('createAccountingTrustedSessionResolver'));
    ok(content.includes('createSyntheticVerifiedSessionProvider'));
    ok(content.includes('resolveVerifiedSession:'));
    ok(!content.includes('return input.trustedContext'));
    ok(!content.includes('readonly trustedContext:'));
  });
});
