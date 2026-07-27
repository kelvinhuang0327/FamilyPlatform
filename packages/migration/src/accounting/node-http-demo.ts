import * as http from 'node:http';
import type {
  AccountingAuthorizationPort,
  AccountingCapability,
  AccountingRequestContext,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import { createAccountingMigrationApplication } from './composition.js';
import { handleAccountingHttpRequest } from './http-adapter.js';
import { InMemoryAccountingMigrationRepository } from './in-memory-repository.js';
import { InMemoryAccountingSessionRepository } from './in-memory-session-repository.js';
import {
  createAccountingNodeHttpServer,
  type AccountingHttpRequestInfo,
  type AccountingTrustedContextResolver,
} from './node-http-server.js';
import type { CurrencyByTransactionLegacyId } from './plan.js';
import type { AccountingRequestWorkflow } from './request-adapter.js';
import { createAccountingMigrationSessionWorkflow } from './session-workflow.js';

export const ACCOUNTING_NODE_HTTP_DEMO_SUMMARY_KEYS = [
  'status',
  'oversizedHttpStatus',
  'oversizedRejectedBeforeTrustedContext',
  'spoofHttpStatus',
  'spoofRejected',
  'spoofSideEffectsPrevented',
  'previewHttpStatus',
  'planHttpStatus',
  'commitHttpStatus',
  'ledgerBeforeRollbackHttpStatus',
  'rollbackHttpStatus',
  'ledgerAfterRollbackHttpStatus',
  'ledgerTransactionCountBeforeRollback',
  'ledgerBalanceCountBeforeRollback',
  'removedTransactionCount',
  'removedBalanceCount',
  'ledgerTransactionCountAfterRollback',
  'ledgerBalanceCountAfterRollback',
  'rolledBackAuditVisible',
  'trustedRequestIdEchoed',
] as const;

export interface AccountingNodeHttpDemoResult {
  readonly status: 'pass';
  readonly oversizedHttpStatus: number;
  readonly oversizedRejectedBeforeTrustedContext: boolean;
  readonly spoofHttpStatus: number;
  readonly spoofRejected: boolean;
  readonly spoofSideEffectsPrevented: boolean;
  readonly previewHttpStatus: number;
  readonly planHttpStatus: number;
  readonly commitHttpStatus: number;
  readonly ledgerBeforeRollbackHttpStatus: number;
  readonly rollbackHttpStatus: number;
  readonly ledgerAfterRollbackHttpStatus: number;
  readonly ledgerTransactionCountBeforeRollback: number;
  readonly ledgerBalanceCountBeforeRollback: number;
  readonly removedTransactionCount: number;
  readonly removedBalanceCount: number;
  readonly ledgerTransactionCountAfterRollback: number;
  readonly ledgerBalanceCountAfterRollback: number;
  readonly rolledBackAuditVisible: boolean;
  readonly trustedRequestIdEchoed: boolean;
}

export interface AccountingNodeHttpDemoInput {
  readonly authorization: AccountingAuthorizationPort;
  readonly clock: Clock;
  readonly sessionIdGenerator: AccountingSessionIdGenerator;
  readonly sessionTtlMs: number;
  readonly trustedContext: AccountingRequestContext;
  readonly backup: unknown;
  readonly currencyByTransactionLegacyId: CurrencyByTransactionLegacyId;
  readonly spoofedRequestPayload: unknown;
}

const defaultSyntheticActor = {
  subjectId: 'subject-node-http-demo',
  householdId: 'household-node-http-demo',
};

const defaultSyntheticTrustedRequestId = 'trusted-request-node-http-b010';

const defaultSyntheticTrustedContext: AccountingRequestContext = {
  actor: defaultSyntheticActor,
  requestId: defaultSyntheticTrustedRequestId,
};

const defaultSyntheticClock: Clock = {
  now: () => 1_784_937_600_000,
};

const defaultSyntheticCapabilities: readonly AccountingCapability[] = [
  'accounting.backup.preview',
  'accounting.migration.plan',
  'accounting.migration.commit',
  'accounting.ledger.read',
  'accounting.migration.rollback',
];

const createDefaultSyntheticSessionIdGenerator = (): AccountingSessionIdGenerator => {
  const ids = ['preview-session-node-http-demo', 'plan-session-node-http-demo'];
  let index = 0;
  return {
    generate: () => {
      const id = ids[index];
      if (id === undefined) {
        throw new Error('The synthetic node-http-demo session-id generator has no more ids.');
      }
      index += 1;
      return id;
    },
  };
};

const createDefaultSyntheticAuthorization = (): AccountingAuthorizationPort => {
  const allowedCapabilities = new Set(defaultSyntheticCapabilities);
  return {
    authorize: (request) => {
      const isExactSyntheticActor =
        request.subjectId === defaultSyntheticActor.subjectId
        && request.householdId === defaultSyntheticActor.householdId;
      return isExactSyntheticActor && allowedCapabilities.has(request.capability)
        ? 'allow'
        : 'deny';
    },
  };
};

const defaultSyntheticBackupV2 = {
  format: 'family-platform-local-backup',
  version: 2,
  createdAt: 1_784_764_800_000,
  includedDomains: ['accounting', 'gallery', 'housekeeping'],
  domains: {
    accounting: {
      transactions: [
        {
          id: 'tx-income-1',
          date: '2026/07/20',
          type: 'income',
          amount: 50_000,
          bank: 'Synthetic Bank',
          member: 'Synthetic Member',
          mainCategory: 'Income',
          subCategory: 'Salary',
          description: 'Synthetic income',
          importBatchId: 'batch-synthetic-1',
          importBatchLabel: 'Synthetic batch',
          importSourceFileName: 'synthetic.csv',
          importBatchImportedAt: 1_784_764_800_100,
          createdAt: 1_784_764_800_200,
          updatedAt: 1_784_764_800_300,
        },
        {
          id: 'tx-expense-1',
          date: '2026/07/21',
          type: 'expense',
          amount: 1_250,
          bank: 'Synthetic Bank',
          member: 'Synthetic Member',
          mainCategory: 'Food',
          subCategory: '',
          description: '',
          balance: 48_750,
          createdAt: 1_784_851_200_000,
          updatedAt: 1_784_851_200_100,
        },
      ],
      accountBalances: [
        {
          id: 'balance-1',
          date: '2026/07/21',
          accountType: 'checking',
          accountNumber: 'SYNTHETIC-0000',
          currency: 'TWD',
          balance: 48_750,
          createdAt: 1_784_851_200_200,
        },
      ],
    },
  },
};

const defaultSyntheticSpoofedRequestPayload = {
  backup: defaultSyntheticBackupV2,
  householdId: 'attacker-household-override',
};

export const createDefaultSyntheticNodeHttpDemoInput = (): AccountingNodeHttpDemoInput => ({
  authorization: createDefaultSyntheticAuthorization(),
  clock: defaultSyntheticClock,
  sessionIdGenerator: createDefaultSyntheticSessionIdGenerator(),
  sessionTtlMs: 5 * 60 * 1000,
  trustedContext: defaultSyntheticTrustedContext,
  backup: structuredClone(defaultSyntheticBackupV2),
  currencyByTransactionLegacyId: { 'tx-income-1': 'TWD', 'tx-expense-1': 'TWD' },
  spoofedRequestPayload: defaultSyntheticSpoofedRequestPayload,
});

interface LoopbackHttpResponse {
  readonly statusCode: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly bodyText: string;
  readonly json: any;
}

function makeDemoLoopbackRequest(
  baseUrl: string,
  options: {
    readonly headers?: Readonly<Record<string, string | readonly string[]>>;
    readonly bodyText?: string;
  } = {},
): Promise<LoopbackHttpResponse> {
  return new Promise((resolve, reject) => {
    const target = new URL('/v1/accounting/migration', baseUrl);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: 'POST',
        headers: options.headers as http.OutgoingHttpHeaders | undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const bodyText = Buffer.concat(chunks).toString('utf8');
          let json: any = undefined;
          try {
            json = JSON.parse(bodyText);
          } catch {}
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            bodyText,
            json,
          });
        });
      },
    );
    req.on('error', reject);
    if (options.bodyText !== undefined) {
      req.write(options.bodyText);
    }
    req.end();
  });
}

const invariantFailure = (): Error =>
  new Error('Synthetic Accounting node-http demo invariant failed.');

export async function runAccountingNodeHttpDemo(
  input: AccountingNodeHttpDemoInput = createDefaultSyntheticNodeHttpDemoInput(),
): Promise<AccountingNodeHttpDemoResult> {
  const repository = new InMemoryAccountingMigrationRepository();
  const sessionRepository = new InMemoryAccountingSessionRepository();
  const service = createAccountingMigrationApplication({
    authorization: input.authorization,
    repository,
    clock: input.clock,
  });
  const sessionWorkflow = createAccountingMigrationSessionWorkflow({
    service,
    sessionRepository,
    clock: input.clock,
    sessionIdGenerator: input.sessionIdGenerator,
    sessionTtlMs: input.sessionTtlMs,
  });

  let workflowCallCount = 0;
  const countingWorkflow: AccountingRequestWorkflow = {
    startPreview: (actor, backup) => {
      workflowCallCount += 1;
      return sessionWorkflow.startPreview(actor, backup);
    },
    preparePlan: (actor, previewSessionId, currencyByTransactionLegacyId) => {
      workflowCallCount += 1;
      return sessionWorkflow.preparePlan(actor, previewSessionId, currencyByTransactionLegacyId);
    },
    commitPlan: (actor, planSessionId) => {
      workflowCallCount += 1;
      return sessionWorkflow.commitPlan(actor, planSessionId);
    },
    readLedgerView: (actor) => {
      workflowCallCount += 1;
      return sessionWorkflow.readLedgerView(actor);
    },
    rollbackMigrationView: (actor, migrationRunId) => {
      workflowCallCount += 1;
      return sessionWorkflow.rollbackMigrationView(actor, migrationRunId);
    },
  };

  const resolverCalls: AccountingHttpRequestInfo[] = [];
  const trustedContextResolver: AccountingTrustedContextResolver = (requestInfo) => {
    resolverCalls.push(requestInfo);
    return input.trustedContext;
  };

  const server = createAccountingNodeHttpServer({
    resolveTrustedContext: trustedContextResolver,
    handleHttpRequest: (context, request) =>
      handleAccountingHttpRequest(countingWorkflow, context, request),
    maxBodyBytes: 32768,
  });

  let baseUrl = '';

  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('Failed to bind ephemeral server address.'));
        return;
      }
      baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });

  try {
    const echoedRequestIds: Array<string | undefined> = [];

    // 1. Oversized request (Content-Length > 32768)
    const oversizedBody = 'x'.repeat(32769);
    const oversizedRes = await makeDemoLoopbackRequest(baseUrl, {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-length': '32769',
      },
      bodyText: oversizedBody,
    });
    const oversizedHttpStatus = oversizedRes.statusCode;
    const oversizedRejectedBeforeTrustedContext =
      oversizedHttpStatus === 413 && resolverCalls.length === 0 && workflowCallCount === 0;

    if (!oversizedRejectedBeforeTrustedContext) throw invariantFailure();

    // 2. Spoofed request containing extra untrusted body parameters
    const spoofRes = await makeDemoLoopbackRequest(baseUrl, {
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        operation: 'start_preview',
        payload: input.spoofedRequestPayload,
      }),
    });
    const spoofHttpStatus = spoofRes.statusCode;
    const spoofRejected =
      spoofHttpStatus === 400 && spoofRes.json?.ok === false && spoofRes.json?.error?.code === 'invalid_request';
    const spoofSideEffectsPrevented = workflowCallCount === 0;

    if (!spoofRejected || !spoofSideEffectsPrevented) throw invariantFailure();
    echoedRequestIds.push(spoofRes.json?.requestId);

    // 3. Valid start_preview
    const previewRes = await makeDemoLoopbackRequest(baseUrl, {
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        operation: 'start_preview',
        payload: { backup: input.backup },
      }),
    });
    const previewHttpStatus = previewRes.statusCode;
    if (previewHttpStatus !== 200 || previewRes.json?.ok !== true) throw invariantFailure();
    echoedRequestIds.push(previewRes.json?.requestId);
    const previewSessionId = previewRes.json?.data?.previewSessionId;
    if (typeof previewSessionId !== 'string' || previewSessionId.length === 0) {
      throw invariantFailure();
    }

    // 4. Valid prepare_plan with explicit currencies
    const planRes = await makeDemoLoopbackRequest(baseUrl, {
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        operation: 'prepare_plan',
        payload: {
          previewSessionId,
          currencyByTransactionLegacyId: input.currencyByTransactionLegacyId,
        },
      }),
    });
    const planHttpStatus = planRes.statusCode;
    if (planHttpStatus !== 200 || planRes.json?.ok !== true || planRes.json?.data?.ready !== true) {
      throw invariantFailure();
    }
    echoedRequestIds.push(planRes.json?.requestId);
    const planSessionId = planRes.json?.data?.planSessionId;
    if (typeof planSessionId !== 'string' || planSessionId.length === 0) {
      throw invariantFailure();
    }

    // 5. Valid commit_plan
    const commitRes = await makeDemoLoopbackRequest(baseUrl, {
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        operation: 'commit_plan',
        payload: { planSessionId },
      }),
    });
    const commitHttpStatus = commitRes.statusCode;
    if (commitHttpStatus !== 200 || commitRes.json?.ok !== true || commitRes.json?.data?.status !== 'committed') {
      throw invariantFailure();
    }
    echoedRequestIds.push(commitRes.json?.requestId);
    const migrationRunId = commitRes.json?.data?.migrationRunId;
    if (typeof migrationRunId !== 'string' || migrationRunId.length === 0) {
      throw invariantFailure();
    }

    // 6. Valid read_ledger (pre-rollback)
    const ledgerBeforeRes = await makeDemoLoopbackRequest(baseUrl, {
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        operation: 'read_ledger',
        payload: {},
      }),
    });
    const ledgerBeforeRollbackHttpStatus = ledgerBeforeRes.statusCode;
    if (ledgerBeforeRollbackHttpStatus !== 200 || ledgerBeforeRes.json?.ok !== true) {
      throw invariantFailure();
    }
    echoedRequestIds.push(ledgerBeforeRes.json?.requestId);
    const ledgerTransactionCountBeforeRollback = ledgerBeforeRes.json?.data?.transactions?.length ?? 0;
    const ledgerBalanceCountBeforeRollback = ledgerBeforeRes.json?.data?.balances?.length ?? 0;

    // 7. Valid rollback_migration
    const rollbackRes = await makeDemoLoopbackRequest(baseUrl, {
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        operation: 'rollback_migration',
        payload: { migrationRunId },
      }),
    });
    const rollbackHttpStatus = rollbackRes.statusCode;
    if (rollbackHttpStatus !== 200 || rollbackRes.json?.ok !== true || rollbackRes.json?.data?.status !== 'rolled_back') {
      throw invariantFailure();
    }
    echoedRequestIds.push(rollbackRes.json?.requestId);
    const removedTransactionCount = rollbackRes.json?.data?.removedTransactionCount ?? 0;
    const removedBalanceCount = rollbackRes.json?.data?.removedBalanceCount ?? 0;

    // 8. Valid post-rollback read_ledger
    const ledgerAfterRes = await makeDemoLoopbackRequest(baseUrl, {
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        operation: 'read_ledger',
        payload: {},
      }),
    });
    const ledgerAfterRollbackHttpStatus = ledgerAfterRes.statusCode;
    if (ledgerAfterRollbackHttpStatus !== 200 || ledgerAfterRes.json?.ok !== true) {
      throw invariantFailure();
    }
    echoedRequestIds.push(ledgerAfterRes.json?.requestId);
    const ledgerTransactionCountAfterRollback = ledgerAfterRes.json?.data?.transactions?.length ?? -1;
    const ledgerBalanceCountAfterRollback = ledgerAfterRes.json?.data?.balances?.length ?? -1;

    if (ledgerTransactionCountAfterRollback !== 0 || ledgerBalanceCountAfterRollback !== 0) {
      throw invariantFailure();
    }

    const migrationRuns: Array<{ migrationRunId: string; status: string }> =
      ledgerAfterRes.json?.data?.migrationRuns ?? [];
    const rolledBackAuditVisible = migrationRuns.some(
      (run) => run.migrationRunId === migrationRunId && run.status === 'rolled_back',
    );

    if (!rolledBackAuditVisible) throw invariantFailure();

    const trustedRequestId = input.trustedContext.requestId;
    const trustedRequestIdEchoed =
      trustedRequestId !== undefined
      && echoedRequestIds.every((id) => id === trustedRequestId);

    if (!trustedRequestIdEchoed) throw invariantFailure();

    return {
      status: 'pass',
      oversizedHttpStatus,
      oversizedRejectedBeforeTrustedContext,
      spoofHttpStatus,
      spoofRejected,
      spoofSideEffectsPrevented,
      previewHttpStatus,
      planHttpStatus,
      commitHttpStatus,
      ledgerBeforeRollbackHttpStatus,
      rollbackHttpStatus,
      ledgerAfterRollbackHttpStatus,
      ledgerTransactionCountBeforeRollback,
      ledgerBalanceCountBeforeRollback,
      removedTransactionCount,
      removedBalanceCount,
      ledgerTransactionCountAfterRollback,
      ledgerBalanceCountAfterRollback,
      rolledBackAuditVisible,
      trustedRequestIdEchoed,
    };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}
