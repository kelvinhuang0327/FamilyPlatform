import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { after, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAccountingTrustedSessionResolver,
  createAccountingUserSurface,
  createOutcomeLabServer as createOutcomeLabServerBase,
} from '../src/index.js';
import { createSessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import { ObservedAccountingMigrationRepository } from './fixtures/accounting-authorization-service.js';
import { explicitTransactionCurrencies, fixedClock } from './fixtures/accounting-application-core.js';
import { syntheticActor, syntheticBackup } from './fixtures/accounting-authorization-service.js';

const isolatedServerDirectories: string[] = [];
const createOutcomeLabServer = (options: NonNullable<Parameters<typeof createOutcomeLabServerBase>[0]> = {}) => {
  const directory = mkdtempSync(join(tmpdir(), 'fp2-pet22-accounting-surface-'));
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

const sessionFor = (actor: { readonly subjectId: string; readonly householdId: string }) => ({
  subjectId: actor.subjectId,
  actor,
  authorizedHouseholdId: actor.householdId,
  authorizationEpoch: 'surface-authorization-epoch',
  active: true as const,
  revoked: false as const,
});

const resolverFor = (actor: { readonly subjectId: string; readonly householdId: string }) =>
  createAccountingTrustedSessionResolver({ resolveVerifiedSession: () => sessionFor(actor) });

const postJson = (baseUrl: string, path: string, payload: unknown) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});

test('Accounting surface renders the authorized canonical ledger view and no raw source fields', async () => {
  const actor = syntheticActor('household-surface', 'subject-surface');
  const context = createSessionWorkflowContext();
  const preview = await context.workflow.startPreview(actor, syntheticBackup());
  assert.equal(preview.status, 'success');
  if (preview.status !== 'success') return;
  const plan = await context.workflow.preparePlan(actor, preview.value.previewSessionId, explicitTransactionCurrencies);
  assert.equal(plan.status, 'success');
  if (plan.status !== 'success') return;
  const commit = await context.workflow.commitPlan(actor, plan.value.planSessionId);
  assert.equal(commit.status, 'success');

  const server = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: resolverFor(actor),
    }),
  });
  await server.start();
  try {
    const home = await (await fetch(`${server.baseUrl}/`)).text();
    assert.match(home, /href="\/accounting"/);
    const response = await fetch(`${server.baseUrl}/accounting?householdId=attacker-household`);
    const page = await response.text();
    assert.equal(response.status, 200);
    assert.match(page, /data-testid="accounting-page"/);
    assert.match(page, /data-testid="accounting-transactions"/);
    assert.match(page, /data-testid="accounting-export-xlsx"/);
    assert.match(page, /50000/);
    assert.match(page, /TWD/);
    assert.match(page, /migration/);
    assert.doesNotMatch(page, /Synthetic Bank|Synthetic Member|sourceDescription|sourceFingerprint|householdId|Outcome Lab/);
  } finally {
    await server.stop();
  }
});

test('Accounting surface renders canonical empty and sanitized unavailable states', async () => {
  const emptyActor = syntheticActor('household-empty-surface', 'subject-empty-surface');
  const emptyContext = createSessionWorkflowContext();
  const emptyServer = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: emptyContext.workflow,
      resolveTrustedContext: resolverFor(emptyActor),
    }),
  });
  await emptyServer.start();
  try {
    const response = await fetch(`${emptyServer.baseUrl}/accounting`);
    const page = await response.text();
    assert.equal(response.status, 200);
    assert.match(page, /data-testid="accounting-empty"/);
    assert.match(page, /data-testid="accounting-transactions-empty"/);
  } finally {
    await emptyServer.stop();
  }

  const deniedContext = createSessionWorkflowContext({
    decide: () => 'deny',
  });
  const deniedServer = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: deniedContext.workflow,
      resolveTrustedContext: resolverFor(syntheticActor('household-denied-surface', 'subject-denied-surface')),
    }),
  });
  await deniedServer.start();
  try {
    const response = await fetch(`${deniedServer.baseUrl}/accounting`);
    const page = await response.text();
    assert.equal(response.status, 403);
    assert.match(page, /data-testid="accounting-error"/);
    assert.doesNotMatch(page, /not_authorized|synthetic-private|household-denied-surface/);
  } finally {
    await deniedServer.stop();
  }
});

test('GET Accounting reads without repository transaction writes', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const actor = syntheticActor('household-read-only', 'subject-read-only');
  const context = createSessionWorkflowContext({ repository });
  const server = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: resolverFor(actor),
    }),
  });
  await server.start();
  try {
    const response = await fetch(`${server.baseUrl}/accounting`);
    assert.equal(response.status, 200);
    assert.equal(repository.transactionCalls, 0);
    assert.ok(repository.readCalls > 0);
  } finally {
    await server.stop();
  }
  assert.equal(fixedClock.now(), 1_784_937_600_000);
});

test('Accounting import preview is zero-write and explicit commit refreshes the canonical ledger', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const actor = syntheticActor('household-import-surface', 'subject-import-surface');
  const context = createSessionWorkflowContext({ repository });
  const server = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: resolverFor(actor),
    }),
  });
  await server.start();
  try {
    const malformed = await postJson(`${server.baseUrl}`, '/accounting/preview?householdId=attacker', {
      backup: { format: 'unsupported-source' },
    });
    const malformedBody = await malformed.json() as Record<string, unknown>;
    assert.equal(malformed.status, 400);
    assert.deepEqual(malformedBody.error, { code: 'invalid_source' });
    assert.equal(JSON.stringify(malformedBody).includes('stack'), false);
    assert.equal(repository.transactionCalls, 0);

    const previewResponse = await postJson(`${server.baseUrl}`, '/accounting/preview?householdId=attacker', {
      backup: syntheticBackup(),
    });
    const previewBody = await previewResponse.json() as {
      ok: boolean;
      data: {
        previewSessionId: string;
        acceptedTransactionCount: number;
        acceptedBalanceCount: number;
        errorCount: number;
      };
    };
    assert.equal(previewResponse.status, 200);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.data.acceptedTransactionCount, 2);
    assert.equal(previewBody.data.acceptedBalanceCount, 1);
    assert.equal(previewBody.data.errorCount, 0);
    assert.equal(repository.transactionCalls, 0);

    const beforeCommit = await (await fetch(`${server.baseUrl}/accounting`)).text();
    assert.match(beforeCommit, /data-testid="accounting-transactions-empty"/);
    assert.equal(repository.transactionCalls, 0);

    const commitResponse = await postJson(`${server.baseUrl}`, '/accounting/commit', {
      previewSessionId: previewBody.data.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const commitBody = await commitResponse.json() as {
      ok: boolean;
      data: { status: string; committedTransactionCount: number; committedBalanceCount: number };
    };
    assert.equal(commitResponse.status, 200);
    assert.equal(commitBody.ok, true);
    assert.equal(commitBody.data.status, 'committed');
    assert.equal(commitBody.data.committedTransactionCount, 2);
    assert.equal(commitBody.data.committedBalanceCount, 1);
    assert.equal(repository.transactionCalls, 1);

    const afterCommit = await (await fetch(`${server.baseUrl}/accounting?imported=1`)).text();
    assert.match(afterCommit, /data-testid="accounting-import-success"/);
    assert.match(afterCommit, /data-testid="accounting-transactions"/);
    assert.match(afterCommit, /50000/);
    assert.match(afterCommit, /TWD/);

    const replayPreviewResponse = await postJson(`${server.baseUrl}`, '/accounting/preview', {
      backup: syntheticBackup(),
    });
    const replayPreviewBody = await replayPreviewResponse.json() as {
      data: { previewSessionId: string };
    };
    const replayResponse = await postJson(`${server.baseUrl}`, '/accounting/commit', {
      previewSessionId: replayPreviewBody.data.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const replayBody = await replayResponse.json() as {
      data: { status: string; committedTransactionCount: number; committedBalanceCount: number };
    };
    assert.equal(replayResponse.status, 200);
    assert.equal(replayBody.data.status, 'existing');
    assert.equal(replayBody.data.committedTransactionCount, 0);
    assert.equal(replayBody.data.committedBalanceCount, 0);
    assert.equal(repository.transactionCalls, 2);
  } finally {
    await server.stop();
  }
});

test('Accounting import keeps trusted household context authoritative across preview and commit', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const context = createSessionWorkflowContext({ repository });
  const householdA = syntheticActor('household-import-a', 'subject-import-a');
  const householdB = syntheticActor('household-import-b', 'subject-import-b');
  const serverA = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: resolverFor(householdA),
    }),
  });
  const serverB = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: resolverFor(householdB),
    }),
  });
  await serverA.start();
  await serverB.start();
  try {
    const previewResponse = await postJson(`${serverA.baseUrl}`, '/accounting/preview?householdId=household-import-b', {
      backup: syntheticBackup(),
    });
    const previewBody = await previewResponse.json() as { data: { previewSessionId: string } };

    const forgedCommit = await postJson(`${serverB.baseUrl}`, '/accounting/commit', {
      previewSessionId: previewBody.data.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const forgedBody = await forgedCommit.json() as { ok: boolean; error: { code: string } };
    assert.equal(forgedCommit.status, 409);
    assert.deepEqual(forgedBody.error, { code: 'session_unavailable' });
    assert.equal(repository.transactionCalls, 0);

    const authorizedCommit = await postJson(`${serverA.baseUrl}`, '/accounting/commit', {
      previewSessionId: previewBody.data.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    assert.equal(authorizedCommit.status, 200);
    const householdBPage = await (await fetch(`${serverB.baseUrl}/accounting`)).text();
    assert.match(householdBPage, /accounting-transactions-empty/);
    const householdAPage = await (await fetch(`${serverA.baseUrl}/accounting`)).text();
    assert.match(householdAPage, /50000/);
  } finally {
    await serverA.stop();
    await serverB.stop();
  }
});
