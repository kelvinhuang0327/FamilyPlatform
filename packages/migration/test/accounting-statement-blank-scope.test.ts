import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Script } from 'node:vm';
import {
  createAccountingTrustedSessionResolver, createAccountingUserSurface,
  parseAccountingStatement, reconcileBankCsv, SqliteAccountingMigrationRepository,
} from '../src/index.js';
import { createSessionWorkflowContext, type SessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import { syntheticActor } from './fixtures/accounting-authorization-service.js';

const actor = syntheticActor('synthetic-blank-scope-household', 'synthetic-blank-scope-subject');
const scope = { accountId: 'synthetic-manual-a', currency: 'TWD', periodStart: '2025-10-01', periodEnd: '2025-10-31', openingBalance: '1000', closingBalance: '1150' };
const header = '交易日期,摘要,提款,存款,餘額,帳戶,幣別,交易編號\n';
const csv = (a = '', currencyA = '', b = '', currencyB = '') => Buffer.from(header
  + `114/10/03,synthetic deposit,,200,1200,${a},${currencyA},deposit-a\n`
  + `114/10/04,synthetic withdrawal,50,,1150,${b},${currencyB},withdrawal-a\n`);
const bytes = csv(' ', ' ');
const changedBytes = Buffer.from(bytes.toString().replaceAll('\n', '\r\n'));
const state = (ctx: SessionWorkflowContext) => ({ transactions: ctx.repository.listActiveTransactions(actor.householdId), runs: ctx.repository.listRuns(actor.householdId) });
const post = (base: string, path: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const request = (reconciliation: unknown = scope, content = bytes) => ({ fileName: 'synthetic-unknown-account.csv', contentBase64: content.toString('base64'), reconciliation });
async function surface(t: TestContext, ctx = createSessionWorkflowContext()) {
  const app = createAccountingUserSurface({ workflow: ctx.workflow, resolveTrustedContext: createAccountingTrustedSessionResolver({ resolveVerifiedSession: () => ({
    subjectId: actor.subjectId, actor, authorizedHouseholdId: actor.householdId, authorizationEpoch: 'synthetic-blank-scope-epoch', active: true, revoked: false,
  }) }) });
  const server = createServer((req, res) => { void app.handleRequest(req, res); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  t.after(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); app.close(); });
  return { base: `http://127.0.0.1:${address.port}`, ctx };
}
async function preview(base: string, reconciliation: unknown = scope, content = bytes) {
  const response = await post(base, '/accounting/statement/preview', request(reconciliation, content));
  assert.equal(response.status, 200); const body = await response.json(); return body.data;
}
async function commit(base: string, previewSessionId: string, extra: Record<string, unknown> = {}) {
  return post(base, '/accounting/statement/commit', { previewSessionId, currency: 'TWD', ...extra });
}

test('blank-source fields are unknown; explicit manual account/currency reconciles 1000 + 200 - 50', async () => {
  const parsed = await parseAccountingStatement({ fileName: 'synthetic.csv', bytes });
  const result = reconcileBankCsv(parsed, scope);
  assert.equal(result.status, 'matched'); assert.equal(result.expectedClosingBalance, 1150); assert.equal(result.difference, 0);
  assert.deepEqual(parsed.acceptedRows.map(row => row.referenceId), ['deposit-a', 'withdrawal-a']);
  assert.ok(parsed.acceptedRows.every(row => row.accountId === undefined && row.currency === undefined));
});

test('blank-source missing manual account or currency still blocks commit and never guesses from bank labels', async t => {
  const { base, ctx } = await surface(t); const before = state(ctx);
  for (const reconciliation of [{ ...scope, accountId: '' }, { ...scope, currency: '' }, {}]) {
    const p = await preview(base, reconciliation);
    assert.equal(p.reconciliation.status, 'insufficient_data'); assert.equal(p.reconciliation.scope, undefined);
    assert.equal((await commit(base, p.previewSessionId)).status, 409);
  }
  assert.deepEqual(state(ctx), before);
});

test('blank-source explicit assignment recomputes correctly with zero preview writes and persists all rows only on commit', async t => {
  const { base, ctx } = await surface(t); const before = state(ctx);
  const p = await preview(base); assert.equal(p.reconciliation.status, 'matched'); assert.equal(p.duplicateCheck.status, 'no_candidates');
  assert.equal(p.reconciliation.depositTotal, 200); assert.equal(p.reconciliation.withdrawalTotal, 50); assert.deepEqual(state(ctx), before);
  assert.equal((await commit(base, p.previewSessionId)).status, 200); assert.equal(state(ctx).transactions.length, 2);
  for (const row of state(ctx).transactions) { assert.equal(row.sourceImportBatch?.statementScope?.accountId, scope.accountId); assert.equal(row.currency, 'TWD'); }
});

test('blank-source manual assignment keeps nonblank source conflicts and mixed accounts/currencies blocked', async () => {
  for (const [content, reason] of [[csv('synthetic-other'), 'account_mismatch'],
    [csv(scope.accountId, 'TWD', 'synthetic-other', 'TWD'), 'account_mismatch'],
    [csv('', 'USD'), 'currency_mismatch'], [csv(scope.accountId, 'TWD', '', 'USD'), 'currency_mismatch']] as const) {
    const result = reconcileBankCsv(await parseAccountingStatement({ fileName: 'synthetic.csv', bytes: content }), scope);
    assert.equal(result.status, 'insufficient_data'); assert.ok(result.reasons.includes(reason));
    assert.equal(result.expectedClosingBalance, null); assert.equal(result.depositTotal, null);
  }
  const consistent = reconcileBankCsv(await parseAccountingStatement({ fileName: 'synthetic.csv', bytes: csv(scope.accountId, 'TWD') }), scope);
  assert.equal(consistent.status, 'matched');
});

test('blank-source fresh account selection recalculates warnings; an existing preview cannot be retargeted', async t => {
  const { base, ctx } = await surface(t); const seed = await preview(base); assert.equal((await commit(base, seed.previewSessionId)).status, 200);
  const a = await preview(base, scope, changedBytes); assert.equal(a.duplicateCheck.possibleDuplicateCount, 2);
  const b = await preview(base, { ...scope, accountId: 'synthetic-manual-b' }, changedBytes);
  assert.equal(b.reconciliation.status, 'matched'); assert.equal(b.reconciliation.scope.accountId, 'synthetic-manual-b'); assert.equal(b.duplicateCheck.possibleDuplicateCount, 0);
  assert.equal((await commit(base, a.previewSessionId, { accountId: 'synthetic-manual-b' })).status, 400);
  assert.equal((await commit(base, a.previewSessionId)).status, 409);
  assert.equal((await commit(base, b.previewSessionId)).status, 200);
  assert.equal(state(ctx).transactions.filter(row => row.sourceImportBatch?.statementScope?.accountId === scope.accountId).length, 2);
  assert.equal(state(ctx).transactions.filter(row => row.sourceImportBatch?.statementScope?.accountId === 'synthetic-manual-b').length, 2);
});

test('blank-source unused preview and retry stay nonmutating; duplicate confirmation still imports every row explicitly', async t => {
  const { base, ctx } = await surface(t); const seed = await preview(base); assert.equal((await commit(base, seed.previewSessionId)).status, 200);
  const before = state(ctx); const abandoned = await preview(base, scope, changedBytes);
  assert.equal(abandoned.duplicateCheck.possibleDuplicateCount, 2); assert.deepEqual(state(ctx), before);
  const retry = await preview(base, scope, changedBytes); assert.notEqual(retry.previewSessionId, abandoned.previewSessionId);
  assert.equal(retry.duplicateCheck.possibleDuplicateCount, 2); assert.equal((await commit(base, retry.previewSessionId)).status, 409);
  assert.deepEqual(state(ctx), before);
  assert.equal((await commit(base, retry.previewSessionId, { acknowledgePossibleDuplicates: true })).status, 200);
  assert.equal(state(ctx).transactions.length, 4); assert.equal(state(ctx).transactions.filter(row => row.sourceReferenceId === 'deposit-a').length, 2);
});

test('blank-source manually bound scope and references survive SQLite reopen', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'fp-blank-scope-test-')); const file = join(directory, 'synthetic.sqlite');
  const repository = new SqliteAccountingMigrationRepository(file);
  t.after(() => repository.close());
  const ctx = createSessionWorkflowContext({ repository, sessionRepository: repository, sessionIdGenerator: { generate: () => randomUUID() } });
  const { base } = await surface(t, ctx); const p = await preview(base); assert.equal(p.reconciliation.status, 'matched');
  assert.equal((await commit(base, p.previewSessionId)).status, 200); const before = state(ctx); repository.close();
  const reopened = new SqliteAccountingMigrationRepository(file); t.after(() => reopened.close());
  assert.deepEqual(reopened.listActiveTransactions(actor.householdId), before.transactions);
  assert.deepEqual(before.transactions.map(row => row.sourceReferenceId), ['deposit-a', 'withdrawal-a']);
});

test('blank-source existing page explains manual assignment for absent or empty fields and keeps valid scripts', async t => {
  const { base } = await surface(t); const html = await (await fetch(base + '/accounting')).text();
  assert.ok(html.includes('欄位空白')); assert.ok(html.includes('人工指定'));
  for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script[1]!);
});
