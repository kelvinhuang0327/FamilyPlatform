import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { after, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import {
  ACCOUNTING_TRANSACTION_PATH,
  ACCOUNTING_TRANSACTION_NEW_PATH,
  createAccountingTrustedSessionResolver,
  createAccountingUserSurface,
  createOutcomeLabServer as createOutcomeLabServerBase,
  projectAccountingLedgerView,
  type AccountingTransactionInput,
} from '../src/index.js';
import { explicitTransactionCurrencies } from './fixtures/accounting-application-core.js';
import { createSessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import {
  createSqliteAccountingRepositoryFixture,
} from './fixtures/accounting-sqlite-migration-repository.js';
import {
  syntheticActor,
  syntheticBackup,
} from './fixtures/accounting-authorization-service.js';

const isolatedServerDirectories: string[] = [];
const createOutcomeLabServer = (options: NonNullable<Parameters<typeof createOutcomeLabServerBase>[0]> = {}) => {
  const directory = mkdtempSync(join(tmpdir(), 'fp2-pet22-transaction-crud-'));
  isolatedServerDirectories.push(directory);
  return createOutcomeLabServerBase({
    ...options,
    housekeepingDatabaseFilePath: options.housekeepingDatabaseFilePath ?? join(directory, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: options.householdInventoryDatabaseFilePath ?? join(directory, 'household-inventory.sqlite'),
    householdShoppingListDatabaseFilePath: options.householdShoppingListDatabaseFilePath ?? join(directory, 'household-shopping-list.sqlite'),
    inventoryShoppingDatabaseFilePath: options.inventoryShoppingDatabaseFilePath ?? join(directory, 'inventory-shopping.sqlite'),
    galleryDatabaseFilePath: options.galleryDatabaseFilePath ?? join(directory, 'gallery.sqlite'),
    galleryObjectRootPath: options.galleryObjectRootPath ?? join(directory, 'gallery-objects'),
  });
};
after(() => {
  for (const directory of isolatedServerDirectories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const transactionInput = (
  overrides: Partial<AccountingTransactionInput> = {},
): AccountingTransactionInput => ({
  date: '2026/08/01',
  type: 'income',
  amount: 120,
  currency: 'TWD',
  bank: 'Household Bank',
  member: 'Alex',
  mainCategory: 'Allowance',
  subCategory: 'Weekly',
  description: 'Manual transaction',
  ...overrides,
});

const commitBackup = async (
  context: ReturnType<typeof createSessionWorkflowContext>,
  actor: ReturnType<typeof syntheticActor>,
): Promise<void> => {
  const preview = await context.workflow.startPreview(actor, syntheticBackup());
  assert.equal(preview.status, 'success');
  if (preview.status !== 'success') return;
  const plan = await context.workflow.preparePlan(
    actor,
    preview.value.previewSessionId,
    explicitTransactionCurrencies,
  );
  assert.equal(plan.status, 'success');
  if (plan.status !== 'success') return;
  const commit = await context.workflow.commitPlan(actor, plan.value.planSessionId);
  assert.equal(commit.status, 'success');
};

const sessionFor = (actor: ReturnType<typeof syntheticActor>) => ({
  subjectId: actor.subjectId,
  actor,
  authorizedHouseholdId: actor.householdId,
  authorizationEpoch: `crud-${actor.householdId}`,
  active: true as const,
  revoked: false as const,
});

const resolverFor = (actor: ReturnType<typeof syntheticActor>) =>
  createAccountingTrustedSessionResolver({
    resolveVerifiedSession: () => sessionFor(actor),
  });

const postForm = (
  baseUrl: string,
  path: string,
  values: Record<string, string>,
  redirect: RequestRedirect = 'manual',
) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values).toString(),
  redirect,
});

test('canonical Accounting transaction CRUD preserves identity, audit runs, and household scope', async () => {
  const context = createSessionWorkflowContext();
  const actorA = syntheticActor('crud-household-a', 'crud-subject-a');
  const actorB = syntheticActor('crud-household-b', 'crud-subject-b');

  const created = await context.workflow.createTransaction(actorA, transactionInput());
  assert.equal(created.status, 'success');
  if (created.status !== 'success') return;

  const beforeEdit = await context.workflow.readLedger(actorA);
  assert.equal(beforeEdit.status, 'success');
  if (beforeEdit.status !== 'success') return;
  const createdRow = beforeEdit.value.transactions.find(row => row.recordId === created.value.transactionId);
  assert.ok(createdRow);
  assert.match(created.value.transactionId, /:crud:manual-/);

  const updated = await context.workflow.updateTransaction(
    actorA,
    created.value.transactionId,
    transactionInput({
      date: '2026/08/02',
      type: 'expense',
      amount: 42.5,
      bank: 'Updated Bank',
      member: 'Jamie',
      mainCategory: 'Food',
      subCategory: 'Lunch',
      description: 'Updated transaction',
    }),
  );
  assert.deepEqual(updated, {
    status: 'success',
    value: { status: 'updated', transactionId: created.value.transactionId },
  });

  const afterEdit = await context.workflow.readLedger(actorA);
  assert.equal(afterEdit.status, 'success');
  if (afterEdit.status !== 'success') return;
  const updatedRow = afterEdit.value.transactions.find(row => row.recordId === created.value.transactionId);
  assert.ok(updatedRow);
  assert.equal(updatedRow.recordId, createdRow.recordId);
  assert.equal(updatedRow.householdId, createdRow.householdId);
  assert.equal(updatedRow.migrationRunId, createdRow.migrationRunId);
  assert.equal(updatedRow.legacyId, createdRow.legacyId);
  assert.equal(updatedRow.currency, createdRow.currency);
  assert.equal(updatedRow.occurredOn, '2026/08/02');
  assert.equal(updatedRow.direction, 'expense');
  assert.equal(updatedRow.sourceMagnitude, 42.5);
  assert.equal(updatedRow.sourceDescription, 'Updated transaction');
  assert.equal(projectAccountingLedgerView(afterEdit.value).transactions[0]?.amount, 42.5);

  const otherCreated = await context.workflow.createTransaction(
    actorB,
    transactionInput({ description: 'Other household transaction' }),
  );
  assert.equal(otherCreated.status, 'success');
  if (otherCreated.status !== 'success') return;
  const crossHouseholdEdit = await context.workflow.updateTransaction(
    actorA,
    otherCreated.value.transactionId,
    transactionInput({ description: 'Forged cross-household edit' }),
  );
  const crossHouseholdDelete = await context.workflow.deleteTransaction(
    actorA,
    otherCreated.value.transactionId,
  );
  assert.equal(crossHouseholdEdit.status, 'error');
  assert.equal(crossHouseholdDelete.status, 'error');
  if (crossHouseholdEdit.status === 'error') {
    assert.equal(crossHouseholdEdit.error.code, 'transaction_not_found');
  }
  if (crossHouseholdDelete.status === 'error') {
    assert.equal(crossHouseholdDelete.error.code, 'transaction_not_found');
  }

  const otherHousehold = await context.workflow.readLedger(actorB);
  assert.equal(otherHousehold.status, 'success');
  if (otherHousehold.status !== 'success') return;
  assert.equal(otherHousehold.value.transactions.length, 1);
  assert.equal(otherHousehold.value.transactions[0]?.sourceDescription, 'Other household transaction');
  assert.equal(otherHousehold.value.migrationRuns.length, 1);

  const deleted = await context.workflow.deleteTransaction(actorA, created.value.transactionId);
  assert.deepEqual(deleted, {
    status: 'success',
    value: { status: 'deleted', transactionId: created.value.transactionId },
  });
  const afterDelete = await context.workflow.readLedger(actorA);
  assert.equal(afterDelete.status, 'success');
  if (afterDelete.status !== 'success') return;
  assert.deepEqual(afterDelete.value.transactions, []);
  assert.equal(afterDelete.value.migrationRuns.length, 1);
  assert.equal((await context.workflow.deleteTransaction(actorA, created.value.transactionId)).status, 'error');
});

test('transaction validation rejects malformed values, missing fields, internal fields, and unknown IDs', async () => {
  const context = createSessionWorkflowContext();
  const actor = syntheticActor('crud-validation-household', 'crud-validation-subject');
  const invalidInputs: unknown[] = [
    { ...transactionInput(), amount: 0 },
    { ...transactionInput(), amount: Number.NaN },
    { ...transactionInput(), date: '2026/02/30' },
    { ...transactionInput(), type: 'transfer' },
    { ...transactionInput(), bank: '' },
    { ...transactionInput(), householdId: 'forged-household' },
  ];
  const missingDescription = { ...transactionInput() } as Record<string, unknown>;
  delete missingDescription.description;
  invalidInputs.push(missingDescription);

  for (const input of invalidInputs) {
    const result = await context.workflow.createTransaction(
      actor,
      input as AccountingTransactionInput,
    );
    assert.equal(result.status, 'error');
    if (result.status === 'error') assert.equal(result.error.code, 'invalid_transaction');
  }

  const unknownId = 'family-platform:v2:crud-validation-household:crud:manual-unknown';
  const update = await context.workflow.updateTransaction(actor, unknownId, transactionInput());
  const remove = await context.workflow.deleteTransaction(actor, unknownId);
  assert.equal(update.status, 'error');
  assert.equal(remove.status, 'error');
  if (update.status === 'error') assert.equal(update.error.code, 'transaction_not_found');
  if (remove.status === 'error') assert.equal(remove.error.code, 'transaction_not_found');
  const ledger = await context.workflow.readLedger(actor);
  assert.equal(ledger.status, 'success');
  if (ledger.status === 'success') assert.deepEqual(ledger.value.transactions, []);
});

test('imported transaction rows remain editable while internal identity and import metadata stay stable', async () => {
  const context = createSessionWorkflowContext();
  const actor = syntheticActor('crud-import-household', 'crud-import-subject');
  await commitBackup(context, actor);

  const before = await context.workflow.readLedger(actor);
  assert.equal(before.status, 'success');
  if (before.status !== 'success') return;
  const imported = before.value.transactions.find(row => row.legacyId === 'tx-income-1');
  assert.ok(imported);
  assert.deepEqual(imported.sourceImportBatch, {
    id: 'batch-synthetic-1',
    label: 'Synthetic batch',
    sourceFileName: 'synthetic.csv',
    importedAt: 1_784_764_800_100,
  });

  const updated = await context.workflow.updateTransaction(
    actor,
    imported.recordId,
    transactionInput({
      date: '2026/08/03',
      type: 'expense',
      amount: 17,
      bank: 'Edited Imported Bank',
      member: 'Edited Member',
      mainCategory: 'Edited Category',
      subCategory: '',
      description: 'Edited imported row',
    }),
  );
  assert.equal(updated.status, 'success');

  const after = await context.workflow.readLedger(actor);
  assert.equal(after.status, 'success');
  if (after.status !== 'success') return;
  const edited = after.value.transactions.find(row => row.recordId === imported.recordId);
  assert.ok(edited);
  assert.equal(edited.migrationRunId, imported.migrationRunId);
  assert.equal(edited.legacyId, imported.legacyId);
  assert.equal(edited.currency, imported.currency);
  assert.deepEqual(edited.sourceImportBatch, imported.sourceImportBatch);
  assert.equal(edited.sourceBankLabel, 'Edited Imported Bank');
  assert.equal(edited.sourceDescription, 'Edited imported row');
});

test('manual transaction CRUD survives SQLite repository reopen', async t => {
  const fixture = await createSqliteAccountingRepositoryFixture(t);
  const actor = syntheticActor('crud-sqlite-household', 'crud-sqlite-subject');
  const firstRepository = fixture.openRepository();
  const first = createSessionWorkflowContext({ repository: firstRepository });
  const created = await first.workflow.createTransaction(actor, transactionInput());
  assert.equal(created.status, 'success');
  if (created.status !== 'success') return;
  firstRepository.close();

  const reopened = fixture.openRepository();
  const second = createSessionWorkflowContext({ repository: reopened });
  const read = await second.workflow.readLedger(actor);
  assert.equal(read.status, 'success');
  if (read.status !== 'success') return;
  assert.equal(read.value.transactions.length, 1);
  assert.equal(read.value.transactions[0]?.recordId, created.value.transactionId);

  const updated = await second.workflow.updateTransaction(
    actor,
    created.value.transactionId,
    transactionInput({ amount: 88, description: 'Persisted update' }),
  );
  assert.equal(updated.status, 'success');
  reopened.close();

  const finalRepository = fixture.openRepository();
  const final = createSessionWorkflowContext({ repository: finalRepository });
  const finalRead = await final.workflow.readLedger(actor);
  assert.equal(finalRead.status, 'success');
  if (finalRead.status !== 'success') return;
  assert.equal(finalRead.value.transactions[0]?.sourceMagnitude, 88);
  assert.equal(finalRead.value.transactions[0]?.sourceDescription, 'Persisted update');
  const deleted = await final.workflow.deleteTransaction(actor, created.value.transactionId);
  assert.equal(deleted.status, 'success');
  finalRepository.close();

  const afterDeleteRepository = fixture.openRepository();
  const afterDeleteContext = createSessionWorkflowContext({ repository: afterDeleteRepository });
  const afterDelete = await afterDeleteContext.workflow.readLedger(actor);
  assert.equal(afterDelete.status, 'success');
  if (afterDelete.status === 'success') assert.deepEqual(afterDelete.value.transactions, []);
});

test('Accounting transaction form routes use trusted household scope and never mutate on GET', async () => {
  const context = createSessionWorkflowContext();
  const actorA = syntheticActor('crud-http-household-a', 'crud-http-subject-a');
  const actorB = syntheticActor('crud-http-household-b', 'crud-http-subject-b');
  const serverA = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: resolverFor(actorA),
    }),
  });
  const serverB = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: resolverFor(actorB),
    }),
  });
  await serverA.start();
  await serverB.start();

  try {
    const form = await fetch(`${serverA.baseUrl}${ACCOUNTING_TRANSACTION_NEW_PATH}`);
    const formText = await form.text();
    assert.equal(form.status, 200);
    for (const name of ['date', 'type', 'amount', 'bank', 'member', 'mainCategory', 'subCategory', 'description']) {
      assert.match(formText, new RegExp(`name="${name}"`));
    }
    assert.doesNotMatch(formText, /migrationRunId|sourceMagnitude|householdId/);

    const invalid = await postForm(`${serverA.baseUrl}`, ACCOUNTING_TRANSACTION_PATH, {
      ...Object.fromEntries(Object.entries(transactionInput()).map(([key, value]) => [
        key,
        String(value),
      ])),
      householdId: actorB.householdId,
    });
    assert.equal(invalid.status, 400);
    assert.match(await invalid.text(), /Complete all transaction fields/);

    const created = await postForm(`${serverA.baseUrl}`, `${ACCOUNTING_TRANSACTION_PATH}?householdId=${encodeURIComponent(actorB.householdId)}`, {
      date: '2026-08-04',
      type: 'income',
      amount: '210',
      currency: 'TWD',
      bank: 'HTTP Bank',
      member: 'HTTP Member',
      mainCategory: 'HTTP Category',
      subCategory: '',
      description: 'HTTP created',
    });
    assert.equal(created.status, 303);
    assert.equal(created.headers.get('location'), '/accounting?created=1');

    const pageAfterCreate = await (await fetch(`${serverA.baseUrl}/accounting?created=1&householdId=${actorB.householdId}`)).text();
    assert.match(pageAfterCreate, /data-testid="accounting-transaction-created"/);
    assert.doesNotMatch(pageAfterCreate, /HTTP Bank|HTTP Member|HTTP created/);
    assert.match(pageAfterCreate, /data-testid="accounting-ledger-balance">210/);
    const idMatch = pageAfterCreate.match(/data-testid="accounting-edit-transaction" data-transaction-id="([^"]+)"/);
    assert.ok(idMatch?.[1]);
    const transactionId = idMatch[1];
    const createdEditForm = await fetch(`${serverA.baseUrl}${ACCOUNTING_TRANSACTION_PATH}/${encodeURIComponent(transactionId)}/edit`);
    const createdEditFormText = await createdEditForm.text();
    assert.equal(createdEditForm.status, 200);
    assert.match(createdEditFormText, /value="HTTP Bank"/);
    assert.match(createdEditFormText, /HTTP created/);

    const foreignPage = await (await fetch(`${serverB.baseUrl}/accounting`)).text();
    assert.match(foreignPage, /data-testid="accounting-transactions-empty"/);
    const foreignEdit = await fetch(`${serverB.baseUrl}${ACCOUNTING_TRANSACTION_PATH}/${encodeURIComponent(transactionId)}/edit`);
    assert.equal(foreignEdit.status, 404);
    assert.match(await foreignEdit.text(), /Transaction not found/);

    const getDelete = await fetch(`${serverA.baseUrl}${ACCOUNTING_TRANSACTION_PATH}/${encodeURIComponent(transactionId)}/delete`);
    assert.equal(getDelete.status, 405);
    const edited = await fetch(`${serverA.baseUrl}${ACCOUNTING_TRANSACTION_PATH}/${encodeURIComponent(transactionId)}/edit`);
    assert.equal(edited.status, 200);
    assert.match(await edited.text(), /value="HTTP Bank"/);

    const updated = await postForm(`${serverA.baseUrl}`, `${ACCOUNTING_TRANSACTION_PATH}/${encodeURIComponent(transactionId)}/edit`, {
      date: '2026-08-05',
      type: 'expense',
      amount: '80',
      currency: 'TWD',
      bank: 'HTTP Updated Bank',
      member: 'HTTP Updated Member',
      mainCategory: 'HTTP Updated Category',
      subCategory: 'HTTP Updated Subcategory',
      description: 'HTTP updated',
    });
    assert.equal(updated.status, 303);
    assert.equal(updated.headers.get('location'), '/accounting?updated=1');
    const pageAfterUpdate = await (await fetch(`${serverA.baseUrl}/accounting?updated=1`)).text();
    assert.doesNotMatch(pageAfterUpdate, /HTTP Updated Bank|HTTP Updated Member|HTTP updated/);
    assert.match(pageAfterUpdate, /data-testid="accounting-ledger-balance">-80/);
    const updatedEditForm = await fetch(`${serverA.baseUrl}${ACCOUNTING_TRANSACTION_PATH}/${encodeURIComponent(transactionId)}/edit`);
    const updatedEditFormText = await updatedEditForm.text();
    assert.equal(updatedEditForm.status, 200);
    assert.match(updatedEditFormText, /value="HTTP Updated Bank"/);
    assert.match(updatedEditFormText, /HTTP updated/);
    const exportResponse = await fetch(`${serverA.baseUrl}/accounting/export.xlsx?householdId=${actorB.householdId}`);
    assert.equal(exportResponse.status, 200);
    const exportWorkbook = XLSX.read(Buffer.from(await exportResponse.arrayBuffer()), { type: 'buffer' });
    const exportTransactionsSheet = exportWorkbook.Sheets.Transactions;
    if (exportTransactionsSheet === undefined) throw new Error('Transactions export sheet is missing.');
    const exportRows = XLSX.utils.sheet_to_json(exportTransactionsSheet, {
      header: 1,
      raw: true,
      defval: '',
    }) as Array<Array<string | number>>;
    assert.ok(exportRows.some(row => row.includes('HTTP updated') && row.includes(-80) && row.includes('支出')));

    const deleted = await fetch(`${serverA.baseUrl}${ACCOUNTING_TRANSACTION_PATH}/${encodeURIComponent(transactionId)}/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: '',
      redirect: 'manual',
    });
    assert.equal(deleted.status, 303);
    assert.equal(deleted.headers.get('location'), '/accounting?deleted=1');
    const pageAfterDelete = await (await fetch(`${serverA.baseUrl}/accounting?deleted=1`)).text();
    assert.match(pageAfterDelete, /data-testid="accounting-transaction-deleted"/);
    assert.match(pageAfterDelete, /data-testid="accounting-transaction-count">0/);
    assert.match(pageAfterDelete, /data-testid="accounting-transactions-empty"/);
    const deletedExport = await fetch(`${serverA.baseUrl}/accounting/export.xlsx`);
    const deletedWorkbook = XLSX.read(Buffer.from(await deletedExport.arrayBuffer()), { type: 'buffer' });
    const deletedTransactionsSheet = deletedWorkbook.Sheets.Transactions;
    if (deletedTransactionsSheet === undefined) throw new Error('Transactions export sheet is missing after delete.');
    const deletedRows = XLSX.utils.sheet_to_json(deletedTransactionsSheet, {
      header: 1,
      raw: true,
      defval: '',
    }) as Array<Array<string | number>>;
    assert.equal(deletedRows.some(row => row.includes('HTTP updated')), false);
    assert.equal(deletedRows.length, 1);
  } finally {
    await serverA.stop();
    await serverB.stop();
  }
});
