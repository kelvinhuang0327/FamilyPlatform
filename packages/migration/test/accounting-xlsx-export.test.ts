import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { after, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import {
  ACCOUNTING_EXPORT_PATH,
  createAccountingTrustedSessionResolver,
  createAccountingUserSurface,
  createAccountingXlsxBuffer,
  createOutcomeLabServer as createOutcomeLabServerBase,
} from '../src/index.js';
import { createRawAccountingLedger } from './fixtures/accounting-ledger-view.js';
import { createSessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import { explicitTransactionCurrencies } from './fixtures/accounting-application-core.js';
import { ObservedAccountingMigrationRepository, syntheticActor, syntheticBackup } from './fixtures/accounting-authorization-service.js';

const isolatedServerDirectories: string[] = [];
const createOutcomeLabServer = (options: NonNullable<Parameters<typeof createOutcomeLabServerBase>[0]> = {}) => {
  const directory = mkdtempSync(join(tmpdir(), 'fp2-pet22-xlsx-export-'));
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

type Cell = string | number;

const sheetRows = (sheet: XLSX.WorkSheet): Cell[][] =>
  XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: true,
    defval: '',
  }) as Cell[][];

const requiredSheet = (workbook: XLSX.WorkBook, name: string): XLSX.WorkSheet => {
  const sheet = workbook.Sheets[name];
  if (sheet === undefined) throw new Error(`Expected workbook sheet: ${name}`);
  return sheet;
};

const summaryValues = (workbook: XLSX.WorkBook): Record<string, Cell> =>
  Object.fromEntries(sheetRows(requiredSheet(workbook, 'Summary')).slice(1).map(row => [
    String(row[0]),
    row[1] ?? '',
  ]));

const backupWithDescription = (description: string): unknown => {
  const backup = syntheticBackup() as {
    domains: { accounting: { transactions: Array<Record<string, unknown>> } };
  };
  const transaction = backup.domains.accounting.transactions[0];
  if (transaction === undefined) throw new Error('Synthetic backup must contain a transaction.');
  transaction.description = description;
  return backup;
};

const commitBackup = async (
  context: ReturnType<typeof createSessionWorkflowContext>,
  actor: ReturnType<typeof syntheticActor>,
  backup: unknown,
): Promise<void> => {
  const preview = await context.workflow.startPreview(actor, backup);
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

const resolverFor = (actor: ReturnType<typeof syntheticActor>) =>
  createAccountingTrustedSessionResolver({
    resolveVerifiedSession: () => ({
      subjectId: actor.subjectId,
      actor,
      authorizedHouseholdId: actor.householdId,
      authorizationEpoch: `export-epoch-${actor.householdId}`,
      active: true as const,
      revoked: false as const,
    }),
  });

test('Accounting XLSX adapter reproduces the legacy workbook contract without internal fields', () => {
  const workbook = XLSX.read(createAccountingXlsxBuffer(createRawAccountingLedger()), {
    type: 'buffer',
  });

  assert.deepEqual(workbook.SheetNames, ['Transactions', 'Summary']);
  assert.deepEqual(sheetRows(requiredSheet(workbook, 'Transactions')), [
    ['日期', '銀行別', '主分類', '子分類', '說明', '成員', '金額', '類型'],
    [
      '2026-01-02',
      'Synthetic Private Bank',
      'Synthetic Private Category',
      'Synthetic Private Subcategory',
      'Synthetic Private Description',
      'Synthetic Private Member',
      -125.75,
      '支出',
    ],
    [
      '2026-01-03',
      'Second Synthetic Private Bank',
      'Second Synthetic Private Category',
      'Second Synthetic Private Subcategory',
      'Second Synthetic Private Description',
      'Second Synthetic Private Member',
      9876.5,
      '收入',
    ],
  ]);
  assert.deepEqual(summaryValues(workbook), {
    交易筆數: 2,
    收入總額: 9876.5,
    支出總額: -125.75,
    餘額: 9750.75,
    日期範圍: '2026-01-02 - 2026-01-03',
    展示月份: '2026-01',
    最高支出分類: 'Synthetic Private Category / Synthetic Private Subcategory',
    最高支出金額: -125.75,
    最高收入分類: 'Second Synthetic Private Category / Second Synthetic Private Subcategory',
    最高收入金額: 9876.5,
    本月淨額: 9750.75,
    最大單筆交易: 'Second Synthetic Private Description',
    最大單筆金額: 9876.5,
  });

  const serialized = JSON.stringify(sheetRows(requiredSheet(workbook, 'Transactions')));
  assert.equal(serialized.includes('household-alpha'), false);
  assert.equal(serialized.includes('run-committed'), false);
  assert.equal(serialized.includes('sourceFingerprint'), false);
  assert.equal(serialized.includes('transaction-first'), false);
});

test('Accounting XLSX route is trusted, isolated, zero-write, and valid for an empty ledger', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const context = createSessionWorkflowContext({ repository });
  const actorA = syntheticActor('household-export-a', 'subject-export-a');
  const actorB = syntheticActor('household-export-b', 'subject-export-b');
  await commitBackup(context, actorA, backupWithDescription('Household A export row'));
  await commitBackup(context, actorB, backupWithDescription('Household B export row'));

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
    const before = await context.workflow.readLedger(actorA);
    const transactionCallsBeforeExport = repository.transactionCalls;
    const page = await (await fetch(`${serverA.baseUrl}/accounting`)).text();
    assert.match(page, /data-testid="accounting-export-xlsx"/);

    const responseA = await fetch(`${serverA.baseUrl}${ACCOUNTING_EXPORT_PATH}?householdId=household-export-b`);
    const workbookA = XLSX.read(Buffer.from(await responseA.arrayBuffer()), { type: 'buffer' });
    assert.equal(responseA.status, 200);
    assert.equal(
      responseA.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    assert.match(
      responseA.headers.get('content-disposition') ?? '',
      /^attachment; filename="accounting_export_\d{4}-\d{2}-\d{2}\.xlsx"$/,
    );
    assert.ok(sheetRows(requiredSheet(workbookA, 'Transactions')).some(row => row.includes('Household A export row')));
    assert.equal(sheetRows(requiredSheet(workbookA, 'Transactions')).some(row => row.includes('Household B export row')), false);
    assert.deepEqual(workbookA.SheetNames, ['Transactions', 'Summary']);
    assert.equal(repository.transactionCalls, transactionCallsBeforeExport);

    const after = await context.workflow.readLedger(actorA);
    assert.deepEqual(after, before);

    const responseB = await fetch(`${serverB.baseUrl}${ACCOUNTING_EXPORT_PATH}`);
    const workbookB = XLSX.read(Buffer.from(await responseB.arrayBuffer()), { type: 'buffer' });
    assert.equal(responseB.status, 200);
    assert.ok(sheetRows(requiredSheet(workbookB, 'Transactions')).some(row => row.includes('Household B export row')));
    assert.equal(sheetRows(requiredSheet(workbookB, 'Transactions')).some(row => row.includes('Household A export row')), false);
  } finally {
    await serverA.stop();
    await serverB.stop();
  }

  const emptyContext = createSessionWorkflowContext();
  const emptyActor = syntheticActor('household-export-empty', 'subject-export-empty');
  const emptyServer = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: emptyContext.workflow,
      resolveTrustedContext: resolverFor(emptyActor),
    }),
  });
  await emptyServer.start();
  try {
    const response = await fetch(`${emptyServer.baseUrl}${ACCOUNTING_EXPORT_PATH}`);
    const workbook = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' });
    assert.equal(response.status, 200);
    assert.deepEqual(sheetRows(requiredSheet(workbook, 'Transactions')), [
      ['日期', '銀行別', '主分類', '子分類', '說明', '成員', '金額', '類型'],
    ]);
    assert.equal(summaryValues(workbook).交易筆數, 0);
    assert.equal(summaryValues(workbook).日期範圍, '');
    assert.equal(workbook.Sheets.Balances, undefined);
  } finally {
    await emptyServer.stop();
  }
});
