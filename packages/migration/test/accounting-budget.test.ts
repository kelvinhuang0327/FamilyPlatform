import {
  deepStrictEqual,
  equal,
  match,
  notEqual,
  ok,
  strictEqual,
  throws,
} from 'node:assert/strict';
import * as http from 'node:http';
import { describe, test } from 'node:test';

import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  CommittedImportedTransaction,
  HouseholdBudget,
} from '@family-platform/domain';
import {
  calculateAccountingBudgetProgress,
  createAccountingMigrationService,
  createAccountingMigrationSessionWorkflow,
  createAccountingUserSurface,
  InMemoryAccountingMigrationRepository,
  InMemoryAccountingSessionRepository,
  SqliteAccountingMigrationRepository,
} from '../src/index.js';
import { fixedClock } from './fixtures/accounting-application-core.js';
import { createSqliteAccountingRepositoryFixture } from './fixtures/accounting-sqlite-migration-repository.js';

const ALLOW_ALL_AUTHORIZATION: AccountingAuthorizationPort = {
  authorize: async () => 'allow' as const,
};

const DENY_ALL_AUTHORIZATION: AccountingAuthorizationPort = {
  authorize: async () => 'deny' as const,
};

const actorFor = (householdId: string, subjectId = 'user-1'): AccountingActorContext => ({
  householdId,
  subjectId,
});

const sampleTransaction = (overrides: Partial<CommittedImportedTransaction> = {}): CommittedImportedTransaction => ({
  recordId: 'tx-1',
  householdId: 'household-1',
  migrationRunId: 'run-1',
  legacyId: 'leg-1',
  occurredOn: '2026-03-15',
  direction: 'expense',
  sourceMagnitude: 5000,
  currency: 'TWD',
  sourceBankLabel: 'Bank A',
  sourceMemberLabel: 'Member A',
  sourceMainCategoryLabel: 'Food',
  sourceSubCategoryLabel: 'Groceries',
  sourceDescription: 'Supermarket',
  ...overrides,
});

describe('Accounting Budget Domain Calculation', () => {
  test('returns null when no budget is configured', () => {
    const progress = calculateAccountingBudgetProgress(null, [sampleTransaction()], '2026-03');
    equal(progress, null);

    const progressUndefined = calculateAccountingBudgetProgress(undefined, [sampleTransaction()], '2026-03');
    equal(progressUndefined, null);
  });

  test('calculates budget progress accurately when spending is under budget', () => {
    const budget: HouseholdBudget = {
      householdId: 'household-1',
      month: '2026-03',
      amount: 20000,
      createdAt: 1000,
      updatedAt: 1000,
    };

    const transactions: CommittedImportedTransaction[] = [
      sampleTransaction({ recordId: 'tx-1', sourceMagnitude: 5000, direction: 'expense', occurredOn: '2026-03-01' }),
      sampleTransaction({ recordId: 'tx-2', sourceMagnitude: 3000, direction: 'expense', occurredOn: '2026-03-10' }),
      // Income should not be included in spent calculation
      sampleTransaction({ recordId: 'tx-3', sourceMagnitude: 50000, direction: 'income', occurredOn: '2026-03-05' }),
      // Transaction from different month should be ignored
      sampleTransaction({ recordId: 'tx-4', sourceMagnitude: 9000, direction: 'expense', occurredOn: '2026-04-01' }),
    ];

    const progress = calculateAccountingBudgetProgress(budget, transactions, '2026-03');
    ok(progress !== null);
    equal(progress.month, '2026-03');
    equal(progress.budgetAmount, 20000);
    equal(progress.spent, 8000);
    equal(progress.remaining, 12000);
    equal(progress.percent, 40);
    equal(progress.isOver, false);
    equal(progress.overage, 0);
  });

  test('calculates budget progress when spending exactly equals budget', () => {
    const budget: HouseholdBudget = {
      householdId: 'household-1',
      month: '2026-03',
      amount: 10000,
      createdAt: 1000,
      updatedAt: 1000,
    };

    const transactions: CommittedImportedTransaction[] = [
      sampleTransaction({ recordId: 'tx-1', sourceMagnitude: 10000, direction: 'expense', occurredOn: '2026-03-15' }),
    ];

    const progress = calculateAccountingBudgetProgress(budget, transactions, '2026-03');
    ok(progress !== null);
    equal(progress.budgetAmount, 10000);
    equal(progress.spent, 10000);
    equal(progress.remaining, 0);
    equal(progress.percent, 100);
    equal(progress.isOver, false);
    equal(progress.overage, 0);
  });

  test('calculates budget progress when spending exceeds budget (over-budget)', () => {
    const budget: HouseholdBudget = {
      householdId: 'household-1',
      month: '2026-03',
      amount: 10000,
      createdAt: 1000,
      updatedAt: 1000,
    };

    const transactions: CommittedImportedTransaction[] = [
      sampleTransaction({ recordId: 'tx-1', sourceMagnitude: 15000, direction: 'expense', occurredOn: '2026-03-20' }),
    ];

    const progress = calculateAccountingBudgetProgress(budget, transactions, '2026-03');
    ok(progress !== null);
    equal(progress.budgetAmount, 10000);
    equal(progress.spent, 15000);
    equal(progress.remaining, 0);
    equal(progress.percent, 150);
    equal(progress.isOver, true);
    equal(progress.overage, 5000);
  });

  test('excludes legacy foreign currency transactions from monthly budget spent', () => {
    const budget: HouseholdBudget = {
      householdId: 'household-1',
      month: '2026-03',
      amount: 20000,
      createdAt: 1000,
      updatedAt: 1000,
    };

    const transactions: CommittedImportedTransaction[] = [
      sampleTransaction({ recordId: 'tx-1', sourceMagnitude: 5000, direction: 'expense', occurredOn: '2026-03-01' }),
      // Foreign currency transaction
      sampleTransaction({
        recordId: 'tx-2',
        sourceMagnitude: 30000,
        direction: 'expense',
        occurredOn: '2026-03-10',
        sourceDescription: 'USD 買入 結購',
      }),
    ];

    const progress = calculateAccountingBudgetProgress(budget, transactions, '2026-03');
    ok(progress !== null);
    equal(progress.spent, 5000);
    equal(progress.remaining, 15000);
    equal(progress.isOver, false);
  });
});

describe('Accounting Migration Service Budget Operations', () => {
  test('creates, reads, updates, and isolates budgets across households', async () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const service = createAccountingMigrationService({
      authorization: ALLOW_ALL_AUTHORIZATION,
      repository,
      clock: fixedClock,
    });

    const actor1 = actorFor('household-1');
    const actor2 = actorFor('household-2');

    // 1. Initial read returns null
    const initialGet = await service.getBudget({ actor: actor1, householdId: 'household-1', month: '2026-03' });
    equal(initialGet.status, 'success');
    if (initialGet.status === 'success') {
      equal(initialGet.value, null);
    }

    // 2. Set budget for household-1
    const setRes1 = await service.setBudget({
      actor: actor1,
      householdId: 'household-1',
      input: { month: '2026-03', amount: 50000 },
    });
    equal(setRes1.status, 'success');
    if (setRes1.status === 'success') {
      equal(setRes1.value.householdId, 'household-1');
      equal(setRes1.value.month, '2026-03');
      equal(setRes1.value.amount, 50000);
      equal(setRes1.value.createdAt, fixedClock.now());
      equal(setRes1.value.updatedAt, fixedClock.now());
    }

    // 3. Read back
    const getRes1 = await service.getBudget({ actor: actor1, householdId: 'household-1', month: '2026-03' });
    equal(getRes1.status, 'success');
    if (getRes1.status === 'success') {
      ok(getRes1.value !== null);
      equal(getRes1.value.amount, 50000);
    }

    // 4. Household-2 has no budget for 2026-03 (strict isolation)
    const getRes2 = await service.getBudget({ actor: actor2, householdId: 'household-2', month: '2026-03' });
    equal(getRes2.status, 'success');
    if (getRes2.status === 'success') {
      equal(getRes2.value, null);
    }

    // 5. Update budget for household-1 (upsert semantics)
    const updateRes = await service.setBudget({
      actor: actor1,
      householdId: 'household-1',
      input: { month: '2026-03', amount: 65000 },
    });
    equal(updateRes.status, 'success');
    if (updateRes.status === 'success') {
      equal(updateRes.value.amount, 65000);
    }

    const getUpdated = await service.getBudget({ actor: actor1, householdId: 'household-1', month: '2026-03' });
    equal(getUpdated.status, 'success');
    if (getUpdated.status === 'success') {
      ok(getUpdated.value !== null);
      equal(getUpdated.value.amount, 65000);
    }
  });

  test('validates budget inputs strictly', async () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const service = createAccountingMigrationService({
      authorization: ALLOW_ALL_AUTHORIZATION,
      repository,
      clock: fixedClock,
    });
    const actor = actorFor('household-1');

    // Amount <= 0
    const zeroRes = await service.setBudget({
      actor,
      householdId: 'household-1',
      input: { month: '2026-03', amount: 0 },
    });
    equal(zeroRes.status, 'error');

    const negRes = await service.setBudget({
      actor,
      householdId: 'household-1',
      input: { month: '2026-03', amount: -100 },
    });
    equal(negRes.status, 'error');

    // Non-integer amount
    const floatRes = await service.setBudget({
      actor,
      householdId: 'household-1',
      input: { month: '2026-03', amount: 100.5 },
    });
    equal(floatRes.status, 'error');

    // Invalid month
    const badMonthRes = await service.setBudget({
      actor,
      householdId: 'household-1',
      input: { month: 'invalid-month', amount: 5000 },
    });
    equal(badMonthRes.status, 'error');

    const getBadMonth = await service.getBudget({
      actor,
      householdId: 'household-1',
      month: 'not-a-month',
    });
    equal(getBadMonth.status, 'error');
  });

  test('enforces authorization and household scope checks', async () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const service = createAccountingMigrationService({
      authorization: DENY_ALL_AUTHORIZATION,
      repository,
      clock: fixedClock,
    });
    const actor = actorFor('household-1');

    const getDenied = await service.getBudget({ actor, householdId: 'household-1', month: '2026-03' });
    equal(getDenied.status, 'error');
    if (getDenied.status === 'error') {
      equal(getDenied.error.code, 'not_authorized');
    }

    const setDenied = await service.setBudget({
      actor,
      householdId: 'household-1',
      input: { month: '2026-03', amount: 50000 },
    });
    equal(setDenied.status, 'error');
    if (setDenied.status === 'error') {
      equal(setDenied.error.code, 'not_authorized');
    }

    const authService = createAccountingMigrationService({
      authorization: ALLOW_ALL_AUTHORIZATION,
      repository,
      clock: fixedClock,
    });

    const scopeMismatch = await authService.getBudget({
      actor,
      householdId: 'household-other',
      month: '2026-03',
    });
    equal(scopeMismatch.status, 'error');
    if (scopeMismatch.status === 'error') {
      equal(scopeMismatch.error.code, 'household_scope_mismatch');
    }
  });
});

describe('Accounting Session Workflow and User Surface Budget Integration', () => {
  test('workflow wires budget methods seamlessly', async () => {
    const repository = new InMemoryAccountingMigrationRepository();
    const service = createAccountingMigrationService({
      authorization: ALLOW_ALL_AUTHORIZATION,
      repository,
      clock: fixedClock,
    });
    const workflow = createAccountingMigrationSessionWorkflow({
      service,
      sessionRepository: new InMemoryAccountingSessionRepository(),
      authorization: ALLOW_ALL_AUTHORIZATION,
      clock: fixedClock,
      sessionTtlMs: 60_000,
      sessionIdGenerator: { generate: () => 'sess-1' },
    });
    const actor = actorFor('household-1');

    const setRes = await workflow.setBudget(actor, { month: '2026-03', amount: 30000 });
    equal(setRes.status, 'success');

    const getRes = await workflow.getBudget(actor, '2026-03');
    equal(getRes.status, 'success');
    if (getRes.status === 'success') {
      ok(getRes.value !== null);
      equal(getRes.value.amount, 30000);
    }

    const progressRes = await workflow.getBudgetProgress(actor, '2026-03');
    equal(progressRes.status, 'success');
    if (progressRes.status === 'success') {
      ok(progressRes.value !== null);
      equal(progressRes.value.budgetAmount, 30000);
      equal(progressRes.value.spent, 0);
      equal(progressRes.value.remaining, 30000);
    }
  });

  test('user surface renders empty state, allows setting and updating budget, and displays progress', async t => {
    const fixture = await createSqliteAccountingRepositoryFixture(t);
    const repository = fixture.openRepository();

    const service = createAccountingMigrationService({
      authorization: ALLOW_ALL_AUTHORIZATION,
      repository,
      clock: fixedClock,
    });
    const workflow = createAccountingMigrationSessionWorkflow({
      service,
      sessionRepository: repository,
      authorization: ALLOW_ALL_AUTHORIZATION,
      clock: fixedClock,
      sessionTtlMs: 60_000,
      sessionIdGenerator: { generate: () => 'sess-1' },
    });


    const actor = actorFor('household-surface');
    const surface = createAccountingUserSurface({
      workflow,
      resolveTrustedContext: async () => ({
        actor,
        authorizationEpoch: 'budget-test-epoch',
      }),
    });

    const server = http.createServer((request, response) => {
      void surface.handleRequest(request, response);
    });

    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('Test server did not expose a TCP port.'));
          return;
        }
        resolve(address.port);
      });
    });

    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Initial GET on 2026-03: shows empty budget notice
      const initialGetRes = await fetch(`${baseUrl}/accounting?month=2026-03`);
      equal(initialGetRes.status, 200);
      const initialGetBody = await initialGetRes.text();
      ok(initialGetBody.includes('data-testid="accounting-budget-empty"'));
      ok(initialGetBody.includes('data-testid="accounting-budget-form"'));

      // 2. POST to save monthly budget
      const postRes = await fetch(`${baseUrl}/accounting/budget`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'month=2026-03&amount=40000',
        redirect: 'manual',
      });
      equal(postRes.status, 303);
      equal(postRes.headers.get('location'), '/accounting?month=2026-03&budgetSaved=1#accounting-monthly-budget');

      // 3. GET after saving: shows budget metrics
      const getAfterSaveRes = await fetch(`${baseUrl}/accounting?month=2026-03&budgetSaved=1`);
      equal(getAfterSaveRes.status, 200);
      const getAfterSaveBody = await getAfterSaveRes.text();
      ok(getAfterSaveBody.includes('data-testid="accounting-budget-success"'));
      ok(getAfterSaveBody.includes('data-testid="accounting-budget-amount"'));
      ok(getAfterSaveBody.includes('$40,000'));
      ok(getAfterSaveBody.includes('data-testid="accounting-budget-remaining"'));
      ok(getAfterSaveBody.includes('data-testid="accounting-budget-progress-bar"'));

      // 4. Add transactions and check spent/progress calculation
      const createTxRes = await workflow.createTransaction(actor, {
        date: '2026/03/10',
        type: 'expense',
        amount: 15000,
        currency: 'TWD',
        bank: 'Bank',
        member: 'Member',
        mainCategory: 'Food',
        subCategory: 'Dining',
        description: 'Dinner',
      });
      equal(createTxRes.status, 'success');

      const getWithSpendRes = await fetch(`${baseUrl}/accounting?month=2026-03`);
      equal(getWithSpendRes.status, 200);
      const getWithSpendBody = await getWithSpendRes.text();
      ok(getWithSpendBody.includes('-$15,000')); // Spent
      ok(getWithSpendBody.includes('$25,000')); // Remaining (40000 - 15000)
      ok(getWithSpendBody.includes('38%')); // 15000/40000 = 37.5 -> 38%

      // 5. Add larger transaction to trigger over-budget state
      await workflow.createTransaction(actor, {
        date: '2026/03/20',
        type: 'expense',
        amount: 30000,
        currency: 'TWD',
        bank: 'Bank',
        member: 'Member',
        mainCategory: 'Electronics',
        subCategory: 'Gadget',
        description: 'Phone',
      });



      const getOverBudgetRes = await fetch(`${baseUrl}/accounting?month=2026-03`);
      equal(getOverBudgetRes.status, 200);
      const getOverBudgetBody = await getOverBudgetRes.text();
      ok(getOverBudgetBody.includes('data-testid="accounting-budget-overage"'));
      ok(getOverBudgetBody.includes('已超支 $5,000')); // Spent 45000, budget 40000 -> over 5000
      ok(getOverBudgetBody.includes('over-budget'));

      // 6. Update budget to 60000
      const updatePostRes = await fetch(`${baseUrl}/accounting/budget`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'month=2026-03&amount=60000',
        redirect: 'manual',
      });
      equal(updatePostRes.status, 303);

      const getAfterUpdateRes = await fetch(`${baseUrl}/accounting?month=2026-03`);
      equal(getAfterUpdateRes.status, 200);
      const getAfterUpdateBody = await getAfterUpdateRes.text();
      ok(getAfterUpdateBody.includes('$60,000')); // New budget
      ok(getAfterUpdateBody.includes('$15,000')); // Remaining: 60000 - 45000
      equal(getAfterUpdateBody.includes('data-testid="accounting-budget-overage"'), false);
    } finally {
      surface.close();
      await new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      });
      repository.close();
    }
  });
});
