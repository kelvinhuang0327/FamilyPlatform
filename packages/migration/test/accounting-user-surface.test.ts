import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createAccountingTrustedSessionResolver,
  createAccountingUserSurface,
  createOutcomeLabServer,
} from '../src/index.js';
import { createSessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import { ObservedAccountingMigrationRepository } from './fixtures/accounting-authorization-service.js';
import { explicitTransactionCurrencies, fixedClock } from './fixtures/accounting-application-core.js';
import { syntheticActor, syntheticBackup } from './fixtures/accounting-authorization-service.js';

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
