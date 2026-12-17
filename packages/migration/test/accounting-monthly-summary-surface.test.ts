import * as http from 'node:http';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  HouseholdId,
} from '@family-platform/domain';
import { createAccountingMigrationService } from '../src/accounting/service.js';
import { createAccountingMigrationSessionWorkflow } from '../src/accounting/session-workflow.js';
import { InMemoryAccountingMigrationRepository } from '../src/accounting/in-memory-repository.js';
import { InMemoryAccountingSessionRepository } from '../src/accounting/in-memory-session-repository.js';
import { createAccountingTrustedSessionResolver } from '../src/accounting/trusted-session-resolver.js';
import { createAccountingUserSurface } from '../src/accounting/user-surface.js';
import type { AccountingTransactionInput } from '../src/accounting/transactions.js';
import type { AccountingMigrationSessionWorkflow } from '../src/accounting/session-workflow.js';
import type {
  AccountingMigrationRepository,
  AccountingMigrationRepositoryTransaction,
} from '../src/accounting/repository.js';

const syntheticActor = (householdId: HouseholdId, subjectId: string): AccountingActorContext => ({
  subjectId,
  householdId,
  requestId: `request-${subjectId}-${householdId}`,
});

class ObservedRepository implements AccountingMigrationRepository {
  readonly inner = new InMemoryAccountingMigrationRepository();
  transactionCalls = 0;
  readCalls = 0;

  transaction<T>(operation: (transaction: AccountingMigrationRepositoryTransaction) => T): T {
    this.transactionCalls += 1;
    return this.inner.transaction(operation);
  }

  findRunById(householdId: HouseholdId, migrationRunId: string) {
    this.readCalls += 1;
    return this.inner.findRunById(householdId, migrationRunId);
  }

  listRuns(householdId: HouseholdId) {
    this.readCalls += 1;
    return this.inner.listRuns(householdId);
  }

  listActiveTransactions(householdId: HouseholdId) {
    this.readCalls += 1;
    return this.inner.listActiveTransactions(householdId);
  }

  listActiveBalances(householdId: HouseholdId) {
    this.readCalls += 1;
    return this.inner.listActiveBalances(householdId);
  }

  findBudgetByMonth(householdId: HouseholdId, month: string) {
    this.readCalls += 1;
    return this.inner.findBudgetByMonth(householdId, month);
  }
}

interface LocalWorkflowContext {
  readonly workflow: AccountingMigrationSessionWorkflow;
  readonly repository: ObservedRepository;
}

const createWorkflowContext = (repository = new ObservedRepository()): LocalWorkflowContext => {
  const clock = { now: () => 1_784_937_600_000 };
  let sessionCounter = 0;
  const sessionIdGenerator = {
    generate: () => `monthly-summary-session-${++sessionCounter}`,
  };
  const authorization: AccountingAuthorizationPort = {
    authorize: () => 'allow' as const,
  };
  const service = createAccountingMigrationService({ authorization, repository, clock });
  const workflow = createAccountingMigrationSessionWorkflow({
    service,
    sessionRepository: new InMemoryAccountingSessionRepository(),
    authorization,
    clock,
    sessionIdGenerator,
    sessionTtlMs: 5 * 60 * 1000,
  });
  return { workflow, repository };
};

const sessionFor = (actor: AccountingActorContext) => ({
  subjectId: actor.subjectId,
  actor,
  authorizedHouseholdId: actor.householdId,
  authorizationEpoch: 'monthly-summary-surface-epoch',
  active: true as const,
  revoked: false as const,
});

const startSurface = async (
  workflow: AccountingMigrationSessionWorkflow,
  actor: AccountingActorContext,
): Promise<{ readonly baseUrl: string; readonly stop: () => Promise<void> }> => {
  const surface = createAccountingUserSurface({
    workflow,
    resolveTrustedContext: createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => sessionFor(actor),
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
        reject(new Error('Monthly summary test server did not expose a TCP port.'));
        return;
      }
      resolve(address.port);
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    stop: async () => {
      surface.close();
      await new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      });
    },
  };
};

const createCanonicalTransaction = async (
  workflow: AccountingMigrationSessionWorkflow,
  actor: AccountingActorContext,
  input: AccountingTransactionInput,
): Promise<string> => {
  const result = await workflow.createTransaction(actor, input);
  assert.equal(result.status, 'success');
  if (result.status !== 'success') throw new Error('Expected canonical transaction creation to succeed.');
  return result.value.transactionId;
};

const updateCanonicalTransaction = async (
  workflow: AccountingMigrationSessionWorkflow,
  actor: AccountingActorContext,
  transactionId: string,
  input: AccountingTransactionInput,
): Promise<void> => {
  const result = await workflow.updateTransaction(actor, transactionId, input);
  assert.equal(result.status, 'success');
};

const deleteCanonicalTransaction = async (
  workflow: AccountingMigrationSessionWorkflow,
  actor: AccountingActorContext,
  transactionId: string,
): Promise<void> => {
  const result = await workflow.deleteTransaction(actor, transactionId);
  assert.equal(result.status, 'success');
};

const manualInput = (overrides: Partial<AccountingTransactionInput> = {}): AccountingTransactionInput => ({
  date: overrides.date ?? '2026/07/05',
  type: overrides.type ?? 'expense',
  amount: overrides.amount ?? 100,
  currency: overrides.currency ?? 'TWD',
  bank: overrides.bank ?? 'Synthetic Bank',
  member: overrides.member ?? 'Synthetic Member',
  mainCategory: overrides.mainCategory ?? '其他',
  subCategory: overrides.subCategory ?? '',
  description: overrides.description ?? 'Synthetic monthly summary row',
});

test('monthly summary stays trusted, calendar-scoped, navigable, and zero-write on GET', async () => {
  const context = createWorkflowContext();
  const { repository } = context;
  const householdA = syntheticActor('monthly-summary-household-a', 'monthly-summary-subject-a');
  const householdB = syntheticActor('monthly-summary-household-b', 'monthly-summary-subject-b');
  await createCanonicalTransaction(context.workflow, householdA, manualInput({
    type: 'income',
    amount: 500,
    mainCategory: '收入',
    subCategory: '薪資',
    description: 'Household A salary',
  }));
  await createCanonicalTransaction(context.workflow, householdA, manualInput({
    amount: 100,
    mainCategory: '食費',
    description: 'Household A food',
  }));
  await createCanonicalTransaction(context.workflow, householdB, manualInput({
    type: 'income',
    amount: 9000,
    mainCategory: '收入',
    description: 'Household B salary',
  }));

  const server = await startSurface(context.workflow, householdA);
  try {
    const writesBeforeRead = repository.transactionCalls;
    const ledgerBeforeRead = await context.workflow.readLedger(householdA);
    const response = await fetch(`${server.baseUrl}/accounting?month=2026-07&householdId=${householdB.householdId}`);
    const page = await response.text();
    const ledgerAfterRead = await context.workflow.readLedger(householdA);

    assert.equal(response.status, 200);
    assert.match(page, /data-testid="accounting-monthly-summary"/);
    assert.match(page, /data-testid="accounting-summary-period">2026-07</);
    assert.match(page, /data-testid="accounting-summary-income">\+\$500</);
    assert.match(page, /data-testid="accounting-summary-expense">-\$100</);
    assert.match(page, /data-testid="accounting-summary-net">\+\$400</);
    assert.match(page, /data-testid="accounting-summary-ratio">20%/);
    assert.match(page, /data-testid="accounting-summary-count">2</);
    assert.match(page, /data-testid="accounting-summary-headline">2026\/07 現金流正向 \+\$400</);
    assert.match(page, /href="\/accounting\?month=2026-06[^\"]*"[^>]+data-testid="accounting-summary-previous"/);
    assert.match(page, /href="\/accounting\?month=2026-08[^\"]*"[^>]+data-testid="accounting-summary-next"/);
    assert.match(page, /href="#transactions-title"[^>]+data-testid="accounting-summary-ledger-link"/);
    assert.match(page, /href="\/"[^>]*>← Family Platform Home</);
    assert.doesNotMatch(page, /9,000|Household B salary|monthly-summary-household-b/);
    assert.doesNotMatch(page, /NaN|Infinity/);
    assert.equal(repository.transactionCalls, writesBeforeRead);
    assert.deepEqual(ledgerAfterRead, ledgerBeforeRead);

    const emptyMonth = await fetch(`${server.baseUrl}/accounting?month=2026-08`);
    const emptyPage = await emptyMonth.text();
    assert.equal(emptyMonth.status, 200);
    assert.match(emptyPage, /data-testid="accounting-summary-period">2026-08</);
    assert.match(emptyPage, /data-testid="accounting-summary-count">0</);
    assert.match(emptyPage, /data-testid="accounting-summary-empty"/);
    assert.doesNotMatch(emptyPage, /data-testid="accounting-summary-insights"/);
  } finally {
    await server.stop();
  }
});

test('monthly summary reflects CRUD and statement-import commits without a summary cache', async () => {
  const context = createWorkflowContext();
  const { repository } = context;
  const actor = syntheticActor('monthly-summary-reactivity-household', 'monthly-summary-reactivity-subject');
  const transactionId = await createCanonicalTransaction(context.workflow, actor, manualInput({
    type: 'income',
    amount: 100,
    mainCategory: '收入',
    description: 'CRUD income',
  }));
  const server = await startSurface(context.workflow, actor);

  try {
    const firstPage = await (await fetch(`${server.baseUrl}/accounting?month=2026-07`)).text();
    assert.match(firstPage, /data-testid="accounting-summary-income">\+\$100</);
    assert.match(firstPage, /data-testid="accounting-summary-count">1</);

    await updateCanonicalTransaction(context.workflow, actor, transactionId, manualInput({
      date: '2026/08/01',
      type: 'expense',
      amount: 30,
      mainCategory: '交通',
      description: 'CRUD updated expense',
    }));
    const oldMonth = await (await fetch(`${server.baseUrl}/accounting?month=2026-07`)).text();
    const updatedMonth = await (await fetch(`${server.baseUrl}/accounting?month=2026-08`)).text();
    assert.match(oldMonth, /data-testid="accounting-summary-count">0</);
    assert.match(oldMonth, /data-testid="accounting-summary-empty"/);
    assert.match(updatedMonth, /data-testid="accounting-summary-expense">-\$30</);
    assert.match(updatedMonth, /data-testid="accounting-summary-count">1</);

    await deleteCanonicalTransaction(context.workflow, actor, transactionId);
    const deletedMonth = await (await fetch(`${server.baseUrl}/accounting?month=2026-08`)).text();
    assert.match(deletedMonth, /data-testid="accounting-summary-count">0</);
    assert.match(deletedMonth, /data-testid="accounting-summary-empty"/);

    const statement = Buffer.from(
      '交易日期,摘要,提款,存款,轉入帳戶/備註\n'
      + '115/07/10,午餐,200,,家庭餐費\n'
      + '115/07/11,薪資轉帳,,800,公司薪資\n',
      'utf8',
    );
    const preview = await context.workflow.startStatementPreview(actor, {
      fileName: 'monthly-summary.csv',
      bytes: statement,
      reconciliation: {
        accountId: 'monthly-summary-test-account',
        currency: 'TWD',
        periodStart: '2026-07-01',
        periodEnd: '2026-07-31',
        openingBalance: 0,
        closingBalance: 600,
      },
    });
    assert.equal(preview.status, 'success');
    if (preview.status !== 'success') return;
    assert.equal(preview.value.errorCount, 0);
    const plan = await context.workflow.prepareStatementPlan(actor, preview.value.previewSessionId, 'TWD');
    assert.equal(plan.status, 'success');
    if (plan.status !== 'success') return;
    assert.equal(plan.value.ready, true);
    const commit = await context.workflow.commitStatementPlan(actor, plan.value.planSessionId);
    assert.equal(commit.status, 'success');
    const writesBeforeStatementRead = repository.transactionCalls;

    const importedMonth = await (await fetch(`${server.baseUrl}/accounting?month=2026-07`)).text();
    assert.match(importedMonth, /data-testid="accounting-summary-income">\+\$800</);
    assert.match(importedMonth, /data-testid="accounting-summary-expense">-\$200</);
    assert.match(importedMonth, /data-testid="accounting-summary-net">\+\$600</);
    assert.match(importedMonth, /data-testid="accounting-summary-count">2</);
    assert.match(importedMonth, /data-testid="accounting-summary-insights"/);
    assert.equal(repository.transactionCalls, writesBeforeStatementRead);
  } finally {
    await server.stop();
  }
});
