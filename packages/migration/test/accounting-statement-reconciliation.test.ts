import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Script } from 'node:vm';
import { createServer } from 'node:http';
import {
  createAccountingTrustedSessionResolver,
  createAccountingUserSurface,
  parseAccountingStatement,
  reconcileBankCsv,
  statementMinorUnits,
  planAccountingMigration,
  commitAccountingMigration,
  type AccountingStatementReconciliationInput,
} from '../src/index.js';
import { createAccountingIdempotencyKey } from '../src/accounting/idempotency.js';
import { createSessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import { syntheticActor } from './fixtures/accounting-authorization-service.js';
import { createSqliteAccountingRepositoryFixture } from './fixtures/accounting-sqlite-migration-repository.js';

const scope = {
  accountId: 'synthetic-account-a', currency: 'TWD',
  periodStart: '2025-10-01', periodEnd: '2025-10-31', openingBalance: 1000, closingBalance: 1150,
} satisfies AccountingStatementReconciliationInput;
const csv = (firstBalance = '1200', account = scope.accountId, currency = scope.currency): Uint8Array =>
  Buffer.from('交易日期,摘要,提款,存款,餘額,帳戶,幣別\n'
    + `114/10/03,synthetic deposit,,200,${firstBalance},${account},${currency}\n`
    + `114/10/04,synthetic withdrawal,50,,1150,${account},${currency}\n`);
const parsed = (bytes = csv()) => parseAccountingStatement({ fileName: 'synthetic-bank.csv', bytes });
const post = (base: string, path: string, body: unknown) => fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const previewBody = (reconciliation: unknown = scope, bytes = csv()) => ({
  fileName: 'synthetic-bank.csv', contentBase64: Buffer.from(bytes).toString('base64'), reconciliation,
});
async function surface(t: TestContext, context = createSessionWorkflowContext(), household = 'synthetic-household-a') {
  const actor = syntheticActor(household, household + '-subject');
  const app = createAccountingUserSurface({
    workflow: context.workflow,
    resolveTrustedContext: createAccountingTrustedSessionResolver({ resolveVerifiedSession: () => ({
      subjectId: actor.subjectId, actor, authorizedHouseholdId: actor.householdId,
      authorizationEpoch: 'synthetic-reconciliation-epoch',
      active: true, revoked: false,
    }) }),
  });
  const server = createServer((req, res) => { void app.handleRequest(req, res); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    app.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { base: `http://127.0.0.1:${address.port}`, context, actor };
}

test('bank CSV preserves available row balances and reconciles 1000 + 200 - 50 = 1150', async () => {
  const rows = await parsed();
  assert.deepEqual(rows.acceptedRows.map(row => row.runningBalance), [1200, 1150]);
  const result = reconcileBankCsv(rows, scope);
  assert.equal(result.status, 'matched'); assert.equal(result.required, true);
  assert.equal(result.expectedClosingBalance, 1150); assert.equal(result.sourceClosingBalance, 1150);
  assert.equal(result.difference, 0); assert.equal(result.depositTotal, 200);
  assert.equal(result.withdrawalTotal, 50); assert.equal(result.checkedRowCount, 2);
});

test('source closing 1140 reports a shortfall of 10', async () => {
  const result = reconcileBankCsv(await parsed(), { ...scope, closingBalance: 1140 });
  assert.equal(result.status, 'mismatch'); assert.equal(result.expectedClosingBalance, 1150);
  assert.equal(result.difference, -10); assert.equal(result.firstMismatchRow, undefined);
});

test('missing opening, closing or explicit scope cannot appear matched', async () => {
  for (const input of [undefined, { ...scope, openingBalance: '' }, { ...scope, closingBalance: '' },
    { ...scope, accountId: '' }, { ...scope, currency: '' }, { ...scope, periodStart: '' }]) {
    assert.equal(reconcileBankCsv(await parsed(), input).status, 'insufficient_data');
  }
  const missingOpening = reconcileBankCsv(await parsed(), { ...scope, openingBalance: '' });
  assert.equal(missingOpening.expectedClosingBalance, null); assert.equal(missingOpening.difference, null);
});

test('first inconsistent row is located even when overall closing agrees', async () => {
  const result = reconcileBankCsv(await parsed(csv('1201')), scope);
  assert.equal(result.status, 'mismatch'); assert.equal(result.difference, 0);
  assert.deepEqual(result.firstMismatchRow, { rowNumber: 2, expectedBalance: 1200, sourceBalance: 1201, difference: 1 });
});

test('row diagnosis retains physical source positions across blank and multiline CSV records', async () => {
  const value = Buffer.from('交易日期,摘要,提款,存款,餘額\r\n\r\n'
    + '114/10/03,"synthetic\nmultiline",,200,1200\r\n'
    + '114/10/04,synthetic,50,,1149\r\n');
  const result = reconcileBankCsv(await parsed(value), scope);
  assert.equal(result.status, 'mismatch'); assert.equal(result.firstMismatchRow?.rowNumber, 5);
});

test('foreign account/currency rows are not combined into a reconciled total', async () => {
  for (const [account, currency, reason] of [
    ['synthetic-account-b', 'TWD', 'account_mismatch'], ['synthetic-account-a', 'USD', 'currency_mismatch'],
  ]) {
    const result = reconcileBankCsv(await parsed(csv('1200', account, currency)), scope);
    assert.equal(result.status, 'insufficient_data'); assert.ok(result.reasons.includes(reason!));
    assert.equal(result.expectedClosingBalance, null); assert.equal(result.difference, null);
    assert.equal(result.depositTotal, null); assert.equal(result.withdrawalTotal, null);
  }
});

test('explicit period bounds, order and rejected rows prevent a false match', async () => {
  const cases = [
    { bytes: csv(), input: { ...scope, periodStart: '2025-10-04' }, reason: 'outside_period' },
    { bytes: csv(), input: { ...scope, periodStart: '2025-10-31', periodEnd: '2025-10-01' }, reason: 'missing_or_invalid_scope' },
    { bytes: Buffer.from(Buffer.from(csv()).toString().replace(',,200,', ',50,200,')), input: scope, reason: 'unparsed_rows' },
    { bytes: Buffer.from(Buffer.from(csv()).toString().replace(',,200,', ',,200oops,')), input: scope, reason: 'unparsed_rows' },
    { bytes: Buffer.from(Buffer.from(csv()).toString().replace('114/10/03', '114/10/05')), input: scope, reason: 'unordered_dates' },
  ];
  for (const item of cases) {
    const result = reconcileBankCsv(await parsed(item.bytes), item.input);
    assert.equal(result.status, 'insufficient_data'); assert.ok(result.reasons.includes(item.reason));
  }
});

test('decimal arithmetic is exact and malformed or unsafe money is rejected', async () => {
  assert.equal(statementMinorUnits('1,000.01'), 100001);
  for (const value of ['100abc', '1,00', '0.001', '1e3', '90071992547410', '90071992547409.91', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(statementMinorUnits(value), undefined);
  }
  const small = Buffer.from('交易日期,摘要,提款,存款,餘額\n114/10/03,synthetic,,0.2,0.3\n114/10/04,synthetic,0.1,,0.2\n');
  const result = reconcileBankCsv(await parsed(small), { ...scope, openingBalance: '0.1', closingBalance: '0.2' });
  assert.equal(result.status, 'matched'); assert.equal(result.difference, 0);
});

test('standard formats reconcile for real when a scope is declared, and stay unclaimed otherwise', async () => {
  const standard = Buffer.from('日期,銀行,成員,主分類,子分類,說明,金額,類型\n2025/10/03,synthetic,synthetic,synthetic,,synthetic,200,收入\n');
  const declared = reconcileBankCsv(await parsed(standard), scope);
  assert.equal(declared.required, true); assert.equal(declared.status, 'mismatch');
  assert.equal(declared.expectedClosingBalance, 1200); assert.equal(declared.difference, -50);
  const undeclared = reconcileBankCsv(await parsed(standard));
  assert.equal(undeclared.required, false); assert.equal(undeclared.status, 'insufficient_data');
  assert.ok(undeclared.reasons.includes('reconciliation_not_requested'));
});

test('HTTP preview has no ledger writes, exposes proof and commits only a matching trusted preview', async t => {
  const { base, context, actor } = await surface(t);
  const response = await post(base, '/accounting/statement/preview', previewBody());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.reconciliation.status, 'matched');
  assert.equal(body.data.reconciliation.expectedClosingBalance, 1150);
  assert.equal(context.repository.listActiveTransactions(actor.householdId).length, 0);
  assert.equal(context.repository.listActiveBalances(actor.householdId).length, 0);
  const commit = await post(base, '/accounting/statement/commit', { previewSessionId: body.data.previewSessionId, currency: 'TWD' });
  assert.equal(commit.status, 200);
  const transactions = context.repository.listActiveTransactions(actor.householdId);
  assert.equal(transactions.length, 2);
  assert.deepEqual(transactions.map(item => item.sourceRunningBalance), [1200, 1150]);
  assert.deepEqual(transactions[0]?.sourceImportBatch?.statementScope, {
    accountId: scope.accountId, currency: 'TWD', periodStart: scope.periodStart, periodEnd: scope.periodEnd,
  });
  const replay = await (await post(base, '/accounting/statement/preview', previewBody())).json();
  const replayCommit = await post(base, '/accounting/statement/commit', { previewSessionId: replay.data.previewSessionId, currency: 'TWD' });
  assert.equal((await replayCommit.json()).data.status, 'existing');
  assert.equal(context.repository.listActiveTransactions(actor.householdId).length, 2);
});

test('server rejects mismatch, row mismatch and omitted opening/scope without ledger writes', async t => {
  const { base, context, actor } = await surface(t);
  for (const body of [previewBody({ ...scope, closingBalance: 1140 }), previewBody(scope, csv('1201')),
    previewBody({ ...scope, openingBalance: '' }), { fileName: 'synthetic.csv', contentBase64: Buffer.from(csv()).toString('base64') }]) {
    const preview = await (await post(base, '/accounting/statement/preview', body)).json();
    assert.notEqual(preview.data.reconciliation.status, 'matched');
    const commit = await post(base, '/accounting/statement/commit', { previewSessionId: preview.data.previewSessionId, currency: 'TWD' });
    assert.equal(commit.status, 409); assert.equal((await commit.json()).error.code, 'plan_not_ready');
  }
  assert.equal(context.repository.listActiveTransactions(actor.householdId).length, 0);
  assert.equal(context.repository.listActiveBalances(actor.householdId).length, 0);
});

test('forged proof fields and changed currency cannot bypass server-side reconciliation', async t => {
  const { base, context, actor } = await surface(t);
  const forgedPreview = await post(base, '/accounting/statement/preview', previewBody({ ...scope, closingBalance: 1140, status: 'matched' }));
  assert.equal(forgedPreview.status, 400);
  const preview = await (await post(base, '/accounting/statement/preview', previewBody({ ...scope, closingBalance: 1140 }))).json();
  const forgedCommit = await post(base, '/accounting/statement/commit', {
    previewSessionId: preview.data.previewSessionId, currency: 'TWD', reconciliation: { status: 'matched', difference: 0 },
  });
  assert.equal(forgedCommit.status, 400);
  const session = context.sessionRepository.findPreviewSessionById(preview.data.previewSessionId)!;
  const currencies = Object.fromEntries(session.preview!.acceptedTransactions.map(item => [item.legacyId, 'TWD']));
  const genericPlan = await context.workflow.preparePlan(actor, preview.data.previewSessionId, currencies, 'synthetic-reconciliation-epoch');
  assert.equal(genericPlan.status, 'success');
  if (genericPlan.status === 'success') {
    assert.equal(genericPlan.value.ready, false);
    const committed = await context.workflow.commitPlan(actor, genericPlan.value.planSessionId, 'synthetic-reconciliation-epoch');
    assert.equal(committed.status, 'error');
  }
  const matched = await (await post(base, '/accounting/statement/preview', previewBody())).json();
  const wrongCurrency = await post(base, '/accounting/statement/commit', { previewSessionId: matched.data.previewSessionId, currency: 'USD' });
  assert.equal(wrongCurrency.status, 409);
  assert.equal(context.repository.listActiveTransactions(actor.householdId).length, 0);
});

test('scope is bound to household and separate account/currency previews', async t => {
  const shared = createSessionWorkflowContext();
  const a = await surface(t, shared, 'synthetic-household-a');
  const b = await surface(t, shared, 'synthetic-household-b');
  const previewA = await (await post(a.base, '/accounting/statement/preview', previewBody())).json();
  assert.equal((await post(b.base, '/accounting/statement/commit', {
    previewSessionId: previewA.data.previewSessionId, currency: 'TWD',
  })).status, 409);
  assert.equal((await post(a.base, '/accounting/statement/commit', {
    previewSessionId: previewA.data.previewSessionId, currency: 'TWD',
  })).status, 200);
  const scopeB = { ...scope, accountId: 'synthetic-account-b', currency: 'USD' };
  const previewB = await (await post(b.base, '/accounting/statement/preview', previewBody(scopeB, csv('1200', scopeB.accountId, 'USD')))).json();
  assert.equal(previewB.data.reconciliation.status, 'matched');
  assert.equal((await post(b.base, '/accounting/statement/commit', {
    previewSessionId: previewB.data.previewSessionId, currency: 'USD',
  })).status, 200);
  assert.ok(shared.repository.listActiveTransactions(a.actor.householdId).every(item => item.currency === 'TWD'));
  assert.ok(shared.repository.listActiveTransactions(b.actor.householdId).every(item => item.currency === 'USD'));
});

test('identical declared-only CSV bytes remain isolated across account/currency scopes in one household', async t => {
  const { base, context, actor } = await surface(t);
  const value = Buffer.from('交易日期,摘要,提款,存款,餘額\n114/10/03,synthetic,,200,1200\n114/10/04,synthetic,50,,1150\n');
  for (const declaration of [scope, { ...scope, accountId: 'synthetic-account-b', currency: 'USD' }]) {
    const preview = await (await post(base, '/accounting/statement/preview', previewBody(declaration, value))).json();
    assert.equal(preview.data.reconciliation.status, 'matched');
    const commit = await post(base, '/accounting/statement/commit', {
      previewSessionId: preview.data.previewSessionId, currency: declaration.currency,
    });
    assert.equal(commit.status, 200); assert.equal((await commit.json()).data.status, 'committed');
  }
  const transactions = context.repository.listActiveTransactions(actor.householdId);
  assert.equal(transactions.length, 4);
  assert.equal(transactions.filter(item => item.sourceImportBatch?.statementScope?.accountId === scope.accountId && item.currency === 'TWD').length, 2);
  assert.equal(transactions.filter(item => item.sourceImportBatch?.statementScope?.accountId === 'synthetic-account-b' && item.currency === 'USD').length, 2);
});

test('historical bytes-only import replays as existing without duplicate rows or rewritten scope', async () => {
  const context = createSessionWorkflowContext();
  const actor = syntheticActor('synthetic-legacy-household', 'synthetic-legacy-subject');
  const input = { fileName: 'synthetic.csv', bytes: csv(), reconciliation: scope };
  const initial = await context.workflow.startStatementPreview(actor, input);
  assert.equal(initial.status, 'success'); if (initial.status !== 'success') return;
  const legacy = structuredClone(context.sessionRepository.findPreviewSessionById(initial.value.previewSessionId)!.preview!);
  legacy.sourceFingerprint = legacy.statementFileFingerprint!;
  delete legacy.statementFileFingerprint; delete legacy.statementReconciliation;
  legacy.acceptedTransactions.forEach((item, index) => {
    item.legacyId = `${legacy.sourceFingerprint}:row-${index + 2}`;
    item.idempotencyKey = createAccountingIdempotencyKey(actor.householdId, 'transaction', item.legacyId);
    delete item.runningBalance;
    if (item.importBatch) delete item.importBatch.statementScope;
  });
  const legacyPlan = planAccountingMigration(legacy,
    Object.fromEntries(legacy.acceptedTransactions.map(item => [item.legacyId, 'TWD'])));
  assert.equal(legacyPlan.status, 'ready'); if (legacyPlan.status !== 'ready') return;
  assert.equal(commitAccountingMigration({ plan: legacyPlan.plan, repository: context.repository, clock: context.clock }).status, 'committed');
  const next = await context.workflow.startStatementPreview(actor, input);
  assert.equal(next.status, 'success'); if (next.status !== 'success') return;
  const plan = await context.workflow.prepareStatementPlan(actor, next.value.previewSessionId, 'TWD');
  assert.equal(plan.status, 'success'); if (plan.status !== 'success') return;
  const replay = await context.workflow.commitStatementPlan(actor, plan.value.planSessionId);
  assert.equal(replay.status, 'success'); if (replay.status !== 'success') return;
  assert.equal(replay.value.status, 'existing'); assert.equal(replay.value.committedTransactionCount, 0);
  const transactions = context.repository.listActiveTransactions(actor.householdId);
  assert.equal(transactions.length, 2);
  assert.ok(transactions.every(item => item.sourceImportBatch?.statementScope === undefined));
});

test('SQLite reopen keeps scoped source balances and its preview causes no ledger writes', async t => {
  const fixture = await createSqliteAccountingRepositoryFixture(t);
  const repository = fixture.openRepository();
  const context = createSessionWorkflowContext({ repository, sessionRepository: repository });
  const actor = syntheticActor('synthetic-durable-household', 'synthetic-durable-subject');
  const preview = await context.workflow.startStatementPreview(actor, { fileName: 'synthetic.csv', bytes: csv(), reconciliation: scope });
  assert.equal(preview.status, 'success');
  assert.equal(repository.listActiveTransactions(actor.householdId).length, 0);
  assert.equal(repository.listActiveBalances(actor.householdId).length, 0);
  if (preview.status !== 'success') return;
  repository.close();
  const reopened = fixture.openRepository();
  const resumed = createSessionWorkflowContext({ repository: reopened, sessionRepository: reopened });
  const plan = await resumed.workflow.prepareStatementPlan(actor, preview.value.previewSessionId, 'TWD');
  assert.equal(plan.status, 'success');
  if (plan.status !== 'success') return;
  assert.equal(plan.value.ready, true);
  assert.equal((await resumed.workflow.commitStatementPlan(actor, plan.value.planSessionId)).status, 'success');
  assert.deepEqual(reopened.listActiveTransactions(actor.householdId).map(item => item.sourceRunningBalance), [1200, 1150]);
});

test('existing Accounting page exposes reconciliation controls and valid inline scripts', async t => {
  const { base } = await surface(t);
  const html = await (await fetch(base + '/accounting')).text();
  for (const marker of ['accounting-statement-reconciliation-inputs', 'data-reconciliation="accountId"',
    'data-reconciliation="openingBalance"', 'data-reconciliation="closingBalance"', 'data-reconciliation="periodStart"',
    'data-reconciliation="periodEnd"', '預期期末', '來源期末', '第一個不符列']) assert.ok(html.includes(marker), marker);
  for (const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(match[1]!);
  assert.ok(html.includes('/\\.csv$/i'));
});
