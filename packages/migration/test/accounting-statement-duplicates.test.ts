import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Script } from 'node:vm';
import {
  createAccountingTrustedSessionResolver, createAccountingUserSurface,
  parseAccountingStatement, planAccountingMigration, SqliteAccountingMigrationRepository,
  commitAccountingMigration,
} from '../src/index.js';
import { createSessionWorkflowContext, type SessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import { syntheticActor } from './fixtures/accounting-authorization-service.js';

const actor = syntheticActor('synthetic-duplicate-household', 'synthetic-duplicate-subject');
const scope = { accountId: 'synthetic-account-a', currency: 'TWD', periodStart: '2025-10-01', periodEnd: '2025-10-31', openingBalance: '1000', closingBalance: '1150' };
const header = '交易日期,摘要,提款,存款,餘額,交易編號\n';
const first = Buffer.from(header + '114/10/03,synthetic deposit,,200,1200,deposit-a\n114/10/04,synthetic withdrawal,50,,1150,withdrawal-a\n');
const overlap = Buffer.from(header + '114/10/04,synthetic withdrawal,50,,1150,withdrawal-a\n114/10/05,synthetic next deposit,,75,1225,deposit-b\n');
const overlapScope = { ...scope, openingBalance: '1200', closingBalance: '1225' };
const different = Buffer.from(header + '114/10/04,synthetic withdrawal,50,,1150,withdrawal-other\n');
const singleScope = { ...scope, openingBalance: '1200', closingBalance: '1150' };

async function preview(ctx: SessionWorkflowContext, bytes = first, reconciliation = scope, who = actor) {
  const result = await ctx.workflow.startStatementPreview(who, { fileName: 'synthetic.csv', bytes, reconciliation });
  assert.equal(result.status, 'success'); if (result.status !== 'success') throw new Error(result.error.code);
  return result.value;
}
async function commit(ctx: SessionWorkflowContext, id: string, ack = false, who = actor, currency = 'TWD') {
  const plan = await ctx.workflow.prepareStatementPlan(who, id, currency, undefined, ack);
  assert.equal(plan.status, 'success'); if (plan.status !== 'success') throw new Error(plan.error.code);
  assert.equal(plan.value.ready, true);
  const result = await ctx.workflow.commitStatementPlan(who, plan.value.planSessionId);
  assert.equal(result.status, 'success'); if (result.status !== 'success') throw new Error(result.error.code);
  return result.value;
}
async function seed(ctx: SessionWorkflowContext) { const p = await preview(ctx); await commit(ctx, p.previewSessionId); }
const state = (ctx: SessionWorkflowContext, who = actor) => ({ transactions: ctx.repository.listActiveTransactions(who.householdId), runs: ctx.repository.listRuns(who.householdId) });
const post = (base: string, path: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function surface(t: TestContext, ctx = createSessionWorkflowContext()) {
  const app = createAccountingUserSurface({ workflow: ctx.workflow, resolveTrustedContext: createAccountingTrustedSessionResolver({ resolveVerifiedSession: () => ({
    subjectId: actor.subjectId, actor, authorizedHouseholdId: actor.householdId, authorizationEpoch: 'synthetic-duplicate-epoch', active: true, revoked: false,
  }) }) });
  const server = createServer((req, res) => { void app.handleRequest(req, res); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  t.after(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); app.close(); });
  return { base: `http://127.0.0.1:${address.port}`, ctx };
}
const body = (bytes = first, reconciliation = scope) => ({ fileName: 'synthetic.csv', contentBase64: bytes.toString('base64'), reconciliation });
function sqlite(t: TestContext) {
  // Keep owned temporary directories; this phase does not remove directories.
  const directory = mkdtempSync(join(tmpdir(), 'fp-statement-duplicates-test-'));
  const file = join(directory, 'synthetic.sqlite');
  const opened: SqliteAccountingMigrationRepository[] = [];
  const open = () => {
    const repository = new SqliteAccountingMigrationRepository(file); opened.push(repository);
    return createSessionWorkflowContext({ repository, sessionRepository: repository, sessionIdGenerator: { generate: () => randomUUID() } });
  };
  t.after(() => { for (const repository of opened) repository.close(); });
  return { file, open };
}

test('optional transaction references are parsed exactly; invalid reference is rejected safely', async () => {
  const parsed = await parseAccountingStatement({ fileName: 'synthetic.csv', bytes: first });
  assert.deepEqual(parsed.acceptedRows.map(row => row.referenceId), ['deposit-a', 'withdrawal-a']);
  const invalid = await parseAccountingStatement({ fileName: 'synthetic.csv', bytes: Buffer.from(first.toString().replace('deposit-a', 'x'.repeat(121))) });
  assert.equal(invalid.rejectedRows[0]?.code, 'invalid_reference');
});

test('overlapping file warns on one reference match without modifying ledger or dropping preview rows', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx); const before = state(ctx);
  const p = await preview(ctx, overlap, overlapScope);
  assert.equal(p.reconciliation.status, 'matched'); assert.equal(p.duplicateCount, 1);
  assert.equal(p.duplicateCheck.status, 'possible_duplicates'); assert.equal(p.acceptedRowCount, 2);
  assert.equal(p.duplicateCheck.matches[0]?.rowNumber, 2); assert.equal(p.duplicateCheck.matches[0]?.reason, 'same_reference');
  assert.deepEqual(state(ctx), before);
});

test('no acknowledgement preserves active preview; retry with explicit acknowledgement imports every row', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx); const p = await preview(ctx, overlap, overlapScope); const before = state(ctx);
  const denied = await ctx.workflow.prepareStatementPlan(actor, p.previewSessionId, 'TWD');
  assert.equal(denied.status, 'error'); if (denied.status === 'error') assert.equal(denied.error.code, 'duplicate_confirmation_required');
  assert.equal(ctx.sessionRepository.findPreviewSessionById(p.previewSessionId)?.status, 'active'); assert.deepEqual(state(ctx), before);
  const imported = await commit(ctx, p.previewSessionId, true);
  assert.equal(imported.committedTransactionCount, 2); assert.equal(state(ctx).transactions.length, 4);
  assert.equal(state(ctx).transactions.filter(row => row.sourceReferenceId === 'withdrawal-a').length, 2);
});

test('same date and amount with different reference IDs remains a different transaction', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx); const p = await preview(ctx, different, singleScope);
  assert.equal(p.duplicateCheck.status, 'no_candidates'); assert.equal(p.duplicateCount, 0);
  await commit(ctx, p.previewSessionId); assert.equal(state(ctx).transactions.length, 3);
});

test('matching reference still warns if description changed; different descriptions without matching references stay separate', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx);
  const changed = Buffer.from(overlap.toString().replace('synthetic withdrawal', 'synthetic changed description'));
  assert.equal((await preview(ctx, changed, overlapScope)).duplicateCount, 1);
  const separate = Buffer.from(different.toString().replace('synthetic withdrawal', 'synthetic separate purchase').replace('withdrawal-other', ''));
  assert.equal((await preview(ctx, separate, singleScope)).duplicateCount, 0);
});

test('missing references use matching details as suspicion without claiming certainty', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx);
  const p = await preview(ctx, Buffer.from(overlap.toString().replace('withdrawal-a', '')), overlapScope);
  assert.equal(p.duplicateCount, 1); assert.equal(p.duplicateCheck.matches[0]?.reason, 'same_details');
  assert.equal(state(ctx).transactions.length, 2);
});

test('account, currency, household and direction isolate otherwise identical amounts', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx);
  for (const reconciliation of [{ ...overlapScope, accountId: 'synthetic-account-b' }, { ...overlapScope, currency: 'USD' }]) {
    assert.equal((await preview(ctx, overlap, reconciliation)).duplicateCount, 0);
  }
  const other = syntheticActor('synthetic-other-household', 'synthetic-other-subject');
  assert.equal((await preview(ctx, overlap, overlapScope, other)).duplicateCount, 0);
  const income = Buffer.from(header + '114/10/04,synthetic withdrawal,,50,1250,withdrawal-a\n');
  assert.equal((await preview(ctx, income, { ...scope, openingBalance: '1200', closingBalance: '1250' })).duplicateCount, 0);
});

test('same-file rename and retry is existing with zero writes; changed bytes with the same transactions produces reminders', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx); const before = state(ctx);
  const renamed = await ctx.workflow.startStatementPreview(actor, { fileName: 'renamed-synthetic.csv', bytes: first, reconciliation: scope });
  assert.equal(renamed.status, 'success'); if (renamed.status !== 'success') throw new Error('preview failed');
  assert.equal(renamed.value.duplicateCheck.status, 'source_already_imported');
  const replay = await commit(ctx, renamed.value.previewSessionId); assert.equal(replay.status, 'existing'); assert.equal(replay.committedTransactionCount, 0);
  const changed = await preview(ctx, Buffer.from(first.toString().replaceAll('\n', '\r\n')));
  assert.equal(changed.duplicateCount, 2); assert.deepEqual(state(ctx), before);
});

test('HTTP rejects absent/false/string acknowledgements and injected proof; true acknowledgement imports all rows', async t => {
  const { base, ctx } = await surface(t);
  const firstP = await (await post(base, '/accounting/statement/preview', body())).json();
  assert.equal((await post(base, '/accounting/statement/commit', { previewSessionId: firstP.data.previewSessionId, currency: 'TWD' })).status, 200);
  const p = await (await post(base, '/accounting/statement/preview', body(overlap, overlapScope))).json(); const before = state(ctx);
  for (const extra of [{}, { acknowledgePossibleDuplicates: false }]) {
    const response = await post(base, '/accounting/statement/commit', { previewSessionId: p.data.previewSessionId, currency: 'TWD', ...extra });
    assert.equal(response.status, 409); assert.equal((await response.json()).error.code, 'duplicate_confirmation_required');
  }
  for (const extra of [{ acknowledgePossibleDuplicates: 'true' }, { duplicateCheck: { status: 'no_candidates' } }]) {
    assert.equal((await post(base, '/accounting/statement/commit', { previewSessionId: p.data.previewSessionId, currency: 'TWD', ...extra })).status, 400);
  }
  assert.deepEqual(state(ctx), before);
  assert.equal((await post(base, '/accounting/statement/commit', { previewSessionId: p.data.previewSessionId, currency: 'TWD', acknowledgePossibleDuplicates: true })).status, 200);
  assert.equal(state(ctx).transactions.length, 4);
});

test('generic planner cannot silently bypass a trusted possible-duplicate preview', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx); const p = await preview(ctx, overlap, overlapScope);
  const saved = ctx.sessionRepository.findPreviewSessionById(p.previewSessionId)!.preview!;
  const currencies = Object.fromEntries(saved.acceptedTransactions.map(row => [row.legacyId, 'TWD']));
  assert.equal(planAccountingMigration(saved, currencies).status, 'blocked');
  const result = await ctx.workflow.preparePlan(actor, p.previewSessionId, currencies);
  assert.equal(result.status, 'error'); assert.equal(state(ctx).transactions.length, 2);
});

test('new ledger matches after preview require a fresh review even if the client sends true', async () => {
  const ctx = createSessionWorkflowContext(); const early = await preview(ctx, overlap, overlapScope); assert.equal(early.duplicateCount, 0);
  await seed(ctx); const before = state(ctx);
  const denied = await ctx.workflow.prepareStatementPlan(actor, early.previewSessionId, 'TWD', undefined, true);
  assert.equal(denied.status, 'error'); if (denied.status === 'error') assert.equal(denied.error.code, 'duplicate_confirmation_required');
  assert.deepEqual(state(ctx), before);
  const fresh = await preview(ctx, overlap, overlapScope); await commit(ctx, fresh.previewSessionId, true); assert.equal(state(ctx).transactions.length, 4);
});

test('commit transaction detects matches created after plan and aborts without any extra ledger write', async () => {
  const ctx = createSessionWorkflowContext(); const p = await preview(ctx, overlap, overlapScope);
  const plan = await ctx.workflow.prepareStatementPlan(actor, p.previewSessionId, 'TWD');
  assert.equal(plan.status, 'success'); if (plan.status !== 'success') throw new Error('plan failed');
  await seed(ctx); const before = state(ctx);
  const result = await ctx.workflow.commitStatementPlan(actor, plan.value.planSessionId);
  assert.equal(result.status, 'error'); assert.deepEqual(state(ctx), before);
});

test('SQLite reopen retains reference IDs and warning sessions; no-write preview can be reviewed and retried after reopen', async t => {
  const fixture = sqlite(t); let ctx = fixture.open(); await seed(ctx); const p = await preview(ctx, overlap, overlapScope); const before = state(ctx);
  (ctx.repository as SqliteAccountingMigrationRepository).close(); ctx = fixture.open(); assert.deepEqual(state(ctx), before);
  assert.equal(ctx.sessionRepository.findPreviewSessionById(p.previewSessionId)?.preview?.statementDuplicateCheck?.possibleDuplicateCount, 1);
  assert.equal((await ctx.workflow.prepareStatementPlan(actor, p.previewSessionId, 'TWD')).status, 'error');
  await commit(ctx, p.previewSessionId, true); assert.equal(state(ctx).transactions.length, 4);
  (ctx.repository as SqliteAccountingMigrationRepository).close(); ctx = fixture.open();
  assert.deepEqual(state(ctx).transactions.map(row => row.sourceReferenceId), ['deposit-a', 'withdrawal-a', 'withdrawal-a', 'deposit-b']);
});

test('SQLite atomic commit also rejects ledger changes after a clear plan', async t => {
  const ctx = sqlite(t).open(); const p = await preview(ctx, overlap, overlapScope);
  const plan = await ctx.workflow.prepareStatementPlan(actor, p.previewSessionId, 'TWD');
  assert.equal(plan.status, 'success'); if (plan.status !== 'success') throw new Error('plan failed');
  await seed(ctx); const before = state(ctx);
  const saved = ctx.sessionRepository.findPlanSessionById(plan.value.planSessionId)!;
  const atomic = (ctx.repository as SqliteAccountingMigrationRepository).runAtomicPlanCommit({
    planSessionId: saved.planSessionId, subjectId: saved.subjectId, householdId: saved.householdId,
    authorizationEpoch: saved.authorizationEpoch, now: ctx.clock.now(), clock: ctx.clock,
  });
  assert.equal(atomic.status, 'duplicates_changed'); assert.deepEqual(state(ctx), before);
  assert.equal(ctx.sessionRepository.findPlanSessionById(saved.planSessionId)?.status, 'active');
});

test('direct core commit guard also aborts a stale reviewed plan inside an in-memory transaction', async () => {
  const ctx = createSessionWorkflowContext(); const p = await preview(ctx, overlap, overlapScope);
  const plan = await ctx.workflow.prepareStatementPlan(actor, p.previewSessionId, 'TWD');
  assert.equal(plan.status, 'success'); if (plan.status !== 'success') throw new Error('plan failed');
  const saved = ctx.sessionRepository.findPlanSessionById(plan.value.planSessionId)!.plan!;
  assert.equal(saved.status, 'ready'); if (saved.status !== 'ready') throw new Error('plan not ready');
  await seed(ctx); const before = state(ctx);
  const result = commitAccountingMigration({ plan: saved.plan, repository: ctx.repository, clock: ctx.clock });
  assert.equal(result.status, 'failed'); assert.deepEqual(state(ctx), before);
});

test('duplicate acknowledgement never overrides reconciliation mismatch or insufficient data', async () => {
  const ctx = createSessionWorkflowContext(); await seed(ctx); const before = state(ctx);
  for (const reconciliation of [{ ...overlapScope, closingBalance: '1220' }, { ...overlapScope, openingBalance: '' }]) {
    const p = await preview(ctx, overlap, reconciliation); assert.equal(p.duplicateCheck.status, 'not_checked');
    const plan = await ctx.workflow.prepareStatementPlan(actor, p.previewSessionId, 'TWD', undefined, true);
    assert.equal(plan.status, 'success'); if (plan.status === 'success') assert.equal(plan.value.ready, false);
  }
  assert.deepEqual(state(ctx), before);
});

test('Accounting page exposes explicit all-row confirmation and cancellation with valid scripts', async t => {
  const { base } = await surface(t); const html = await (await fetch(base + '/accounting')).text();
  for (const text of ['accounting-statement-duplicate-review', 'accounting-statement-duplicate-ack', 'accounting-statement-cancel-button', '不會自動排除交易', '仍匯入全部交易']) assert.ok(html.includes(text));
  for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script[1]!);
});
