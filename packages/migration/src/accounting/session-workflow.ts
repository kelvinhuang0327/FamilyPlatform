import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  AccountingBudgetProgress,
  AccountingCommitResult,
  AccountingMigrationPreview,
  AccountingPreviewIssue,
  AccountingLedger,
  AccountingLedgerView,
  AccountingPlanSession,
  AccountingPreviewSession,
  AccountingRollbackResult,
  AccountingRollbackView,
  AccountingSessionId,
  AccountingSessionIdGenerator,
  AccountingStatementReconciliation,
  AccountingStatementDuplicateCheck,
  Clock,
  HouseholdBudget,
  HouseholdBudgetInput,
  HouseholdId,
  ImportBatchMetadata,
} from '@family-platform/domain';

import type {
  AccountingMigrationServiceErrorCode,
  AccountingMigrationServiceResult,
} from './authorization.js';
import { authorizeAccountingOperation } from './authorization.js';
import type { CurrencyByTransactionLegacyId } from './plan.js';
import type { AccountingMigrationService } from './service.js';
import type {
  AccountingTransactionInput,
  AccountingTransactionOperation,
} from './transactions.js';
import {
  MAX_ACCOUNTING_STATEMENT_BYTES,
  parseAccountingStatement,
  type AccountingStatementFormat,
  type AccountingStatementParseResult,
  type AccountingStatementRow,
  type AccountingStatementBalanceCandidate,
  type AccountingStatementRejectedRow,
  type AccountingStatementRejectedBalance,
} from './statement-import.js';
import {
  readStatementReconciliationInput,
  reconcileBankCsv,
  type AccountingStatementReconciliationInput,
} from './statement-reconciliation.js';
import {
  createAccountingIdempotencyKey,
  createSourceFingerprint,
} from './idempotency.js';
import type {
  AccountingAtomicPlanCommitCapable,
  AccountingSessionRepository,
} from './session-repository.js';
import { projectAccountingLedgerView } from './ledger-view.js';
import { projectAccountingRollbackView } from './rollback-view.js';
import { compareStatementTransactions, inspectStatementDuplicates } from './statement-duplicates.js';

export type AccountingSessionWorkflowErrorCode =
  | 'session_unavailable'
  | 'plan_not_ready'
  | 'duplicate_confirmation_required'
  | AccountingMigrationServiceErrorCode;

export interface AccountingSessionWorkflowError {
  readonly code: AccountingSessionWorkflowErrorCode;
  readonly message: string;
}

export type AccountingSessionWorkflowResult<T> =
  | {
      readonly status: 'success';
      readonly value: T;
    }
  | {
      readonly status: 'error';
      readonly error: AccountingSessionWorkflowError;
    };

export interface AccountingPreviewSessionSummary {
  readonly previewSessionId: AccountingSessionId;
  readonly expiresAt: number;
  readonly acceptedTransactionCount: number;
  readonly acceptedBalanceCount: number;
  readonly duplicateCount: number;
  readonly rejectedCount: number;
  readonly unmappedCount: number;
  readonly errorCount: number;
  readonly warningCount: number;
}

export interface AccountingPlanSessionSummary {
  readonly planSessionId: AccountingSessionId;
  readonly expiresAt: number;
  readonly ready: boolean;
  readonly plannedTransactionCount: number;
  readonly plannedBalanceCount: number;
  readonly issueCount: number;
}

export interface AccountingCommitSessionSummary {
  readonly status: 'committed' | 'existing';
  readonly migrationRunId: string;
  readonly committedTransactionCount: number;
  readonly committedBalanceCount: number;
}

export interface AccountingStatementFileInput {
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly password?: string;
  readonly reconciliation?: AccountingStatementReconciliationInput;
}

export interface AccountingStatementPreviewRow {
  readonly rowNumber: number;
  readonly date: string;
  readonly type: 'income' | 'expense';
  readonly amount: number;
  readonly mainCategory: string;
  readonly subCategory: string;
  readonly description: string;
  readonly runningBalance?: number;
  readonly referenceId?: string;
}

export interface AccountingStatementPreviewRejection {
  readonly rowNumber?: number;
  readonly lineNumber?: number;
  readonly entityType?: 'transaction' | 'account-balance';
  readonly code: string;
  readonly reason: string;
}

export interface AccountingStatementPreviewBalance {
  readonly lineNumber: number;
  readonly date: string;
  readonly accountType: string;
  readonly accountNumber: string;
  readonly currency: string;
  readonly balance: number;
}

export interface AccountingStatementPreviewSummary {
  readonly previewSessionId: AccountingSessionId;
  readonly expiresAt: number;
  readonly fileName: string;
  readonly format: AccountingStatementFormat | 'unknown';
  readonly worksheetName?: string;
  readonly totalRowCount: number;
  readonly acceptedRowCount: number;
  readonly rejectedRowCount: number;
  readonly acceptedBalanceCount: number;
  readonly rejectedBalanceCount: number;
  readonly balanceStatus: 'recovered' | 'not_present' | 'rejected';
  readonly duplicateCount: number;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly currencyRequired: boolean;
  readonly rows: readonly AccountingStatementPreviewRow[];
  readonly balances: readonly AccountingStatementPreviewBalance[];
  readonly rejections: readonly AccountingStatementPreviewRejection[];
  readonly reconciliation: AccountingStatementReconciliation;
  readonly duplicateCheck: AccountingStatementDuplicateCheck;
}

export interface AccountingMigrationSessionWorkflowDependencies {
  readonly service: AccountingMigrationService;
  readonly sessionRepository: AccountingSessionRepository;
  readonly authorization: AccountingAuthorizationPort;
  readonly clock: Clock;
  readonly sessionIdGenerator: AccountingSessionIdGenerator;
  readonly sessionTtlMs: number;
}

export interface AccountingMigrationSessionWorkflow {
  /**
   * authorizationEpoch is trailing and optional so pre-existing callers outside this
   * feature's scope keep compiling unchanged; the trusted HTTP/request boundary
   * (request-adapter.ts) always supplies it explicitly and never omits it.
   */
  startPreview(
    actor: AccountingActorContext,
    rawBackup: unknown,
    authorizationEpoch?: string,
    reconciliation?: AccountingStatementReconciliationInput,
  ): Promise<AccountingSessionWorkflowResult<AccountingPreviewSessionSummary>>;
  startStatementPreview(
    actor: AccountingActorContext,
    input: AccountingStatementFileInput,
    authorizationEpoch?: string,
  ): Promise<AccountingSessionWorkflowResult<AccountingStatementPreviewSummary>>;
  preparePlan(
    actor: AccountingActorContext,
    previewSessionId: AccountingSessionId,
    currencyByTransactionLegacyId: CurrencyByTransactionLegacyId,
    authorizationEpoch?: string,
    acknowledgePossibleDuplicates?: boolean,
  ): Promise<AccountingSessionWorkflowResult<AccountingPlanSessionSummary>>;
  prepareStatementPlan(
    actor: AccountingActorContext,
    previewSessionId: AccountingSessionId,
    currency: string,
    authorizationEpoch?: string,
    acknowledgePossibleDuplicates?: boolean,
  ): Promise<AccountingSessionWorkflowResult<AccountingPlanSessionSummary>>;
  commitPlan(
    actor: AccountingActorContext,
    planSessionId: AccountingSessionId,
    authorizationEpoch?: string,
  ): Promise<AccountingSessionWorkflowResult<AccountingCommitSessionSummary>>;
  commitStatementPlan(
    actor: AccountingActorContext,
    planSessionId: AccountingSessionId,
    authorizationEpoch?: string,
  ): Promise<AccountingSessionWorkflowResult<AccountingCommitSessionSummary>>;
  readLedger(
    actor: AccountingActorContext,
  ): Promise<AccountingMigrationServiceResult<AccountingLedger>>;
  readLedgerView(
    actor: AccountingActorContext,
  ): Promise<AccountingMigrationServiceResult<AccountingLedgerView>>;
  rollbackMigration(
    actor: AccountingActorContext,
    migrationRunId: string,
  ): Promise<AccountingMigrationServiceResult<AccountingRollbackResult>>;
  rollbackMigrationView(
    actor: AccountingActorContext,
    migrationRunId: string,
  ): Promise<AccountingMigrationServiceResult<AccountingRollbackView>>;
  createTransaction(
    actor: AccountingActorContext,
    transaction: AccountingTransactionInput,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
  updateTransaction(
    actor: AccountingActorContext,
    transactionId: string,
    transaction: AccountingTransactionInput,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
  deleteTransaction(
    actor: AccountingActorContext,
    transactionId: string,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
  getBudget(
    actor: AccountingActorContext,
    month: string,
  ): Promise<AccountingMigrationServiceResult<HouseholdBudget | null>>;
  setBudget(
    actor: AccountingActorContext,
    input: HouseholdBudgetInput,
  ): Promise<AccountingMigrationServiceResult<HouseholdBudget>>;
  getBudgetProgress(
    actor: AccountingActorContext,
    month: string,
  ): Promise<AccountingMigrationServiceResult<AccountingBudgetProgress | null>>;
}


type SessionUnavailableResult = {
  readonly status: 'error';
  readonly error: AccountingSessionWorkflowError;
};

const requireDependency = <T>(value: T | undefined, name: string): T => {
  if (value === undefined || value === null) {
    throw new TypeError(`Accounting migration session workflow ${name} dependency is required.`);
  }
  return value;
};

const requirePositiveTtl = (sessionTtlMs: number): number => {
  if (typeof sessionTtlMs !== 'number' || !Number.isFinite(sessionTtlMs) || sessionTtlMs <= 0) {
    throw new TypeError(
      'Accounting migration session workflow sessionTtlMs must be an explicit positive number.',
    );
  }
  return sessionTtlMs;
};

const requireGeneratedId = (id: AccountingSessionId): AccountingSessionId => {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error('The injected session-ID generator returned an empty session ID.');
  }
  return id;
};

const sessionUnavailable = (): SessionUnavailableResult => ({
  status: 'error',
  error: { code: 'session_unavailable', message: 'The requested session is not available.' },
});

const planNotReady = (): SessionUnavailableResult => ({
  status: 'error',
  error: { code: 'plan_not_ready', message: 'The migration plan is not ready to commit.' },
});

const duplicateConfirmationRequired = (): SessionUnavailableResult => ({
  status: 'error', error: { code: 'duplicate_confirmation_required',
    message: 'Preview and review possible duplicate transactions before explicitly importing every row.' },
});

const accountingOperationFailed = (): SessionUnavailableResult => ({
  status: 'error',
  error: { code: 'accounting_operation_failed', message: 'The Accounting operation failed.' },
});

const accountingServiceOperationFailed = <T>(): AccountingMigrationServiceResult<T> => ({
  status: 'error',
  error: { code: 'accounting_operation_failed', message: 'The Accounting operation failed.' },
});

const passThroughError = (result: {
  readonly status: 'error';
  readonly error: { readonly code: AccountingMigrationServiceErrorCode; readonly message: string };
}): SessionUnavailableResult => ({
  status: 'error',
  error: { code: result.error.code, message: result.error.message },
});

const sameActorAndEpoch = (
  session: {
    readonly subjectId: string;
    readonly householdId: string;
    readonly authorizationEpoch: string;
  },
  actor: AccountingActorContext,
  authorizationEpoch: string,
): boolean =>
  session.subjectId === actor.subjectId
  && session.householdId === actor.householdId
  && session.authorizationEpoch === authorizationEpoch;

const sanitizeCommitResult = (
  commitResult: AccountingCommitResult,
): AccountingCommitSessionSummary | undefined => {
  if (commitResult.status === 'failed') return undefined;
  return {
    status: commitResult.status,
    migrationRunId: commitResult.run.migrationRunId,
    committedTransactionCount: commitResult.createdTransactionCount,
    committedBalanceCount: commitResult.createdBalanceCount,
  };
};

const sanitizeRollbackResult = (
  rollbackResult: AccountingRollbackResult,
): AccountingRollbackView | undefined => {
  if (rollbackResult.status === 'failed') return undefined;
  if (rollbackResult.status === 'not_found') return { status: 'not_found' };
  return projectAccountingRollbackView(rollbackResult);
};

/**
 * Used only when a caller omits authorizationEpoch (pre-existing, non-HTTP-boundary
 * callers outside this feature's scope). Never used on the trusted HTTP/request path,
 * where authorizationEpoch is a required, validated field.
 */
const UNSPECIFIED_AUTHORIZATION_EPOCH = 'unspecified-authorization-epoch';

const hasAtomicPlanCommit = (
  sessionRepository: AccountingSessionRepository,
): sessionRepository is AccountingSessionRepository & AccountingAtomicPlanCommitCapable =>
  typeof (sessionRepository as Partial<AccountingAtomicPlanCommitCapable>).runAtomicPlanCommit === 'function';

const STATEMENT_PREVIEW_ROW_LIMIT = 20;

const safeStatementFileName = (fileName: string): string => {
  const basename = fileName.split(/[\\/]/).pop()?.trim() ?? '';
  return (basename || 'statement').slice(0, 255);
};

const statementPreviewText = (value: string): string =>
  value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);

const maskStatementAccountIdentifier = (value: string): string => {
  const suffix = value.replace(/\*/g, '').slice(-4);
  return suffix === '' ? '••••' : `••••${suffix}`;
};

const statementFileIssueCode = (
  code: string,
): AccountingPreviewIssue['code'] => {
  if (code === 'unsupported_extension') return 'UNSUPPORTED_FORMAT';
  if (code === 'missing_required_headers' || code === 'no_valid_transaction_sheet' || code === 'too_many_rows') {
    return 'INVALID_COLLECTION';
  }
  return 'INVALID_ENVELOPE';
};

const statementPreviewFor = (
  parsed: AccountingStatementParseResult,
  householdId: HouseholdId,
  sourceFingerprint: string,
  fileName: string,
  createdAt: number,
  reconciliation: AccountingStatementReconciliation,
): AccountingMigrationPreview => {
  const importBatch: ImportBatchMetadata = {
    id: sourceFingerprint,
    label: 'Accounting statement import',
    sourceFileName: fileName,
    importedAt: createdAt,
    ...(reconciliation.scope ? { statementScope: reconciliation.scope } : {}),
  };
  const acceptedTransactions = parsed.acceptedRows.map((row: AccountingStatementRow) => {
    const legacyId = `${sourceFingerprint}:row-${row.rowNumber}`;
    return {
      householdId,
      sourceSystem: 'family-platform' as const,
      sourceVersion: 2 as const,
      entityType: 'transaction' as const,
      legacyId,
      idempotencyKey: createAccountingIdempotencyKey(householdId, 'transaction', legacyId),
      date: row.date,
      type: row.type,
      amount: row.amount,
      bank: row.bank,
      member: row.member,
      mainCategory: row.mainCategory,
      subCategory: row.subCategory,
      description: row.description,
      ...(row.runningBalance === undefined ? {} : { runningBalance: row.runningBalance }),
      ...(row.referenceId === undefined ? {} : { referenceId: row.referenceId }),
      importBatch,
      createdAt,
      updatedAt: createdAt,
    };
  });
  const acceptedBalances = parsed.acceptedBalances.map((balance: AccountingStatementBalanceCandidate) => {
    const legacyId = `${sourceFingerprint}:balance-line-${balance.lineNumber}`;
    return {
      householdId,
      sourceSystem: 'family-platform' as const,
      sourceVersion: 2 as const,
      entityType: 'account-balance' as const,
      legacyId,
      idempotencyKey: createAccountingIdempotencyKey(householdId, 'account-balance', legacyId),
      date: balance.date,
      accountType: balance.accountType,
      accountNumber: balance.accountNumber,
      currency: balance.currency,
      balance: balance.balance,
      importBatch,
      createdAt,
    };
  });

  const fileIssues: AccountingPreviewIssue[] = parsed.fileIssues.map(issue => ({
    code: statementFileIssueCode(issue.code),
    severity: 'error',
    path: '$.statement',
    message: issue.reason,
  }));
  if (reconciliation.required && reconciliation.status !== 'matched') {
    fileIssues.push({ code: 'INVALID_RECORD', severity: 'error', path: '$.statement.reconciliation',
      message: `Statement reconciliation is ${reconciliation.status}; correct the statement or complete its scope and balances before committing.` });
  }
  const rejectedTransactionIssues = parsed.rejectedRows.map((row: AccountingStatementRejectedRow) => ({
    code: 'INVALID_RECORD' as const,
    severity: 'warning' as const,
    path: `$.statement.rows[${Math.max(row.rowNumber - 2, 0)}]`,
    message: row.reason,
    entityType: 'transaction' as const,
    index: Math.max(row.rowNumber - 2, 0),
  }));
  const rejectedBalanceIssues = parsed.rejectedBalances.map((balance: AccountingStatementRejectedBalance, index) => ({
    code: 'INVALID_RECORD' as const,
    severity: 'warning' as const,
    path: `$.statement.accountBalances[${index}]`,
    message: balance.reason,
    entityType: 'account-balance' as const,
    index,
  }));
  const currencyWarning: AccountingPreviewIssue | undefined = acceptedTransactions.length === 0
    ? undefined
    : {
        code: 'TRANSACTION_CURRENCY_UNRESOLVED',
        severity: 'warning',
        path: '$.statement.transactions',
        message: `Currency is unresolved for ${acceptedTransactions.length} accepted transaction(s).`,
        entityType: 'transaction',
      };
  const warnings = [
    ...rejectedTransactionIssues,
    ...rejectedBalanceIssues,
    ...(currencyWarning === undefined ? [] : [currencyWarning]),
  ];

  return {
    householdId,
    sourceSystem: 'family-platform',
    sourceVersion: 2,
    sourceFingerprint,
    acceptedTransactions,
    acceptedBalances,
    duplicates: [],
    rejectedItems: [
      ...parsed.rejectedRows.map((row, index) => ({
        entityType: 'transaction' as const,
        index,
        issues: [rejectedTransactionIssues[index] as AccountingPreviewIssue],
      })),
      ...parsed.rejectedBalances.map((balance, index) => ({
        entityType: 'account-balance' as const,
        index,
        issues: [rejectedBalanceIssues[index] as AccountingPreviewIssue],
      })),
    ],
    unmappedFields: acceptedTransactions.map(transaction => ({
      entityType: 'transaction' as const,
      legacyId: transaction.legacyId,
      field: 'currency' as const,
      reason: 'source-field-absent' as const,
    })),
    warnings,
    issues: [...fileIssues, ...warnings],
    counts: {
      acceptedTransactions: acceptedTransactions.length,
      acceptedBalances: acceptedBalances.length,
      duplicateRecords: 0,
      rejectedRecords: parsed.rejectedRows.length + parsed.rejectedBalances.length + parsed.fileIssues.length,
      unmappedFields: acceptedTransactions.length,
    },
    statementReconciliation: reconciliation,
  };
};

const statementPreviewSummaryFor = (
  previewSessionId: AccountingSessionId,
  expiresAt: number,
  parsed: AccountingStatementParseResult,
  fileName: string,
  reconciliation: AccountingStatementReconciliation,
  duplicateCheck: AccountingStatementDuplicateCheck,
): AccountingStatementPreviewSummary => ({
  previewSessionId,
  expiresAt,
  fileName,
  format: parsed.format ?? 'unknown',
  ...(parsed.worksheetName === undefined ? {} : { worksheetName: parsed.worksheetName }),
  totalRowCount: parsed.totalRowCount,
  acceptedRowCount: parsed.acceptedRows.length,
  rejectedRowCount: parsed.rejectedRows.length + parsed.fileIssues.length,
  acceptedBalanceCount: parsed.acceptedBalances.length,
  rejectedBalanceCount: parsed.rejectedBalances.length,
  balanceStatus: parsed.acceptedBalances.length > 0
    ? 'recovered'
    : parsed.rejectedBalances.length > 0
      ? 'rejected'
      : 'not_present',
  duplicateCount: duplicateCheck.possibleDuplicateCount,
  errorCount: parsed.fileIssues.length + (reconciliation.required && reconciliation.status !== 'matched' ? 1 : 0),
  warningCount: parsed.rejectedRows.length
    + (duplicateCheck.possibleDuplicateCount > 0 ? 1 : 0)
    + parsed.rejectedBalances.length
    + (parsed.acceptedRows.length > 0 ? 1 : 0),
  currencyRequired: parsed.acceptedRows.length > 0,
  rows: parsed.acceptedRows.slice(0, STATEMENT_PREVIEW_ROW_LIMIT).map(row => ({
    rowNumber: row.rowNumber,
    date: row.date,
    type: row.type,
    amount: row.amount,
    mainCategory: row.mainCategory,
    subCategory: row.subCategory,
    description: statementPreviewText(row.description),
    ...(row.runningBalance === undefined ? {} : { runningBalance: row.runningBalance }),
    ...(row.referenceId === undefined ? {} : { referenceId: row.referenceId }),
  })),
  balances: parsed.acceptedBalances.slice(0, STATEMENT_PREVIEW_ROW_LIMIT).map((balance: AccountingStatementBalanceCandidate) => ({
    lineNumber: balance.lineNumber,
    date: balance.date,
    accountType: balance.accountType,
    accountNumber: maskStatementAccountIdentifier(balance.accountNumber),
    currency: balance.currency,
    balance: balance.balance,
  })),
  rejections: [
    ...(reconciliation.required && reconciliation.status !== 'matched'
      ? [{ code: `reconciliation_${reconciliation.status}`, reason: 'Statement reconciliation must match before committing.' }] : []),
    ...parsed.fileIssues.map(issue => ({ code: issue.code, reason: issue.reason })),
    ...parsed.rejectedRows.slice(0, STATEMENT_PREVIEW_ROW_LIMIT).map(row => ({
      rowNumber: row.rowNumber,
      entityType: 'transaction' as const,
      code: row.code,
      reason: row.reason,
    })),
    ...parsed.rejectedBalances.slice(0, STATEMENT_PREVIEW_ROW_LIMIT).map(balance => ({
      lineNumber: balance.lineNumber,
      entityType: 'account-balance' as const,
      code: balance.code,
      reason: balance.reason,
    })),
  ],
  reconciliation,
  duplicateCheck,
});

export function createAccountingMigrationSessionWorkflow(
  dependencies: AccountingMigrationSessionWorkflowDependencies,
): AccountingMigrationSessionWorkflow {
  const service = requireDependency(dependencies?.service, 'service');
  const sessionRepository = requireDependency(dependencies?.sessionRepository, 'sessionRepository');
  const authorization = requireDependency(dependencies?.authorization, 'authorization');
  const clock = requireDependency(dependencies?.clock, 'clock');
  const sessionIdGenerator = requireDependency(dependencies?.sessionIdGenerator, 'sessionIdGenerator');
  const sessionTtlMs = requirePositiveTtl(dependencies?.sessionTtlMs);

  const resolvePreviewSession = (
    actor: AccountingActorContext,
    authorizationEpoch: string,
    previewSessionId: AccountingSessionId,
  ): AccountingPreviewSession | undefined => {
    const session = sessionRepository.findPreviewSessionById(previewSessionId);
    if (session === undefined) return undefined;
    if (!sameActorAndEpoch(session, actor, authorizationEpoch)) return undefined;
    if (session.status !== 'active') return undefined;
    if (clock.now() >= session.expiresAt) return undefined;
    return session;
  };

  const resolvePlanSession = (
    actor: AccountingActorContext,
    authorizationEpoch: string,
    planSessionId: AccountingSessionId,
  ): AccountingPlanSession | undefined => {
    const session = sessionRepository.findPlanSessionById(planSessionId);
    if (session === undefined) return undefined;
    if (!sameActorAndEpoch(session, actor, authorizationEpoch)) return undefined;
    if (clock.now() >= session.expiresAt) return undefined;
    return session;
  };

  const workflow: AccountingMigrationSessionWorkflow = {
    async startPreview(actor, rawBackup, authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH, reconciliation) {
      const result = await service.previewAccountingBackup({
        actor,
        householdId: actor.householdId,
        backup: rawBackup,
        ...(reconciliation === undefined ? {} : { reconciliation }),
      });
      if (result.status === 'error') return passThroughError(result);

      const preview = result.value;
      const previewSessionId = requireGeneratedId(sessionIdGenerator.generate());
      const createdAt = clock.now();
      const expiresAt = createdAt + sessionTtlMs;

      sessionRepository.savePreviewSession({
        previewSessionId,
        subjectId: actor.subjectId,
        householdId: actor.householdId,
        authorizationEpoch,
        preview,
        createdAt,
        expiresAt,
        status: 'active',
      });

      return {
        status: 'success',
        value: {
          previewSessionId,
          expiresAt,
          acceptedTransactionCount: preview.counts.acceptedTransactions,
          acceptedBalanceCount: preview.counts.acceptedBalances,
          duplicateCount: preview.counts.duplicateRecords,
          rejectedCount: preview.counts.rejectedRecords,
          unmappedCount: preview.counts.unmappedFields,
          errorCount: preview.issues.filter(issue => issue.severity === 'error').length,
          warningCount: preview.issues.filter(issue => issue.severity === 'warning').length,
        },
      };
    },

    async startStatementPreview(
      actor,
      input,
      authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH,
    ) {
      const authResult = await authorizeAccountingOperation(
        authorization,
        actor,
        'accounting.backup.preview',
      );
      if (authResult.status === 'error') return passThroughError(authResult);
      if (
        typeof input?.fileName !== 'string'
        || !(input.bytes instanceof Uint8Array)
        || input.bytes.byteLength > MAX_ACCOUNTING_STATEMENT_BYTES
      ) {
        return accountingOperationFailed();
      }

      try {
        const reconciliationInput = input.reconciliation === undefined ? undefined
          : readStatementReconciliationInput(input.reconciliation);
        if (input.reconciliation !== undefined && reconciliationInput === undefined) return accountingOperationFailed();
        const parsed = await parseAccountingStatement(input);
        const reconciliation = reconcileBankCsv(parsed, reconciliationInput);
        const fileName = safeStatementFileName(input.fileName);
        const statementFileFingerprint = `statement:${createSourceFingerprint({
          format: parsed.format ?? 'unknown', bytes: Buffer.from(input.bytes).toString('base64'),
        })}`;
        const sourceFingerprint = `statement:${createSourceFingerprint({
          format: parsed.format ?? 'unknown',
          bytes: Buffer.from(input.bytes).toString('base64'),
          ...(reconciliation.required ? { statementScope: reconciliation.scope ?? null } : {}),
        })}`;
        const preview = statementPreviewFor(
          parsed,
          actor.householdId,
          sourceFingerprint,
          fileName,
          clock.now(),
          reconciliation,
        );
        if (reconciliation.required) preview.statementFileFingerprint = statementFileFingerprint;
        const ledgerResult = reconciliation.required && reconciliation.status === 'matched'
          ? await workflow.readLedger(actor) : undefined;
        if (ledgerResult?.status === 'error') return passThroughError(ledgerResult);
        const duplicateCheck = inspectStatementDuplicates(preview, ledgerResult?.value ?? {
          householdId: actor.householdId, transactions: [], balances: [], migrationRuns: [],
        });
        preview.statementDuplicateCheck = duplicateCheck;
        const previewSessionId = requireGeneratedId(sessionIdGenerator.generate());
        const createdAt = clock.now();
        const expiresAt = createdAt + sessionTtlMs;
        sessionRepository.savePreviewSession({
          previewSessionId,
          subjectId: actor.subjectId,
          householdId: actor.householdId,
          authorizationEpoch,
          preview,
          createdAt,
          expiresAt,
          status: 'active',
        });
        return {
          status: 'success',
          value: statementPreviewSummaryFor(previewSessionId, expiresAt, parsed, fileName, reconciliation, duplicateCheck),
        };
      } catch {
        return accountingOperationFailed();
      }
    },

    async preparePlan(
      actor,
      previewSessionId,
      currencyByTransactionLegacyId,
      authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH,
      acknowledgePossibleDuplicates = false,
    ) {
      const previewSession = resolvePreviewSession(actor, authorizationEpoch, previewSessionId);
      if (previewSession === undefined || previewSession.preview === undefined) {
        return sessionUnavailable();
      }

      let preview = previewSession.preview;
      if (preview.statementDuplicateCheck && preview.statementDuplicateCheck.status !== 'not_checked') {
        const ledgerResult = await workflow.readLedger(actor);
        if (ledgerResult.status === 'error') return passThroughError(ledgerResult);
        const current = inspectStatementDuplicates(preview, ledgerResult.value);
        if (current.status === 'possible_duplicates' && (acknowledgePossibleDuplicates !== true
          || current.matchFingerprint !== preview.statementDuplicateCheck.matchFingerprint)) return duplicateConfirmationRequired();
        preview = { ...preview, statementDuplicateCheck: current };
      }
      const result = await service.planAccountingMigration({
        actor,
        preview,
        currencyByTransactionLegacyId,
        acknowledgePossibleDuplicates,
      });
      if (result.status === 'error') return passThroughError(result);

      const plan = result.value;
      const planSessionId = requireGeneratedId(sessionIdGenerator.generate());
      const createdAt = clock.now();
      const expiresAt = createdAt + sessionTtlMs;

      const claim = sessionRepository.claimPreviewSessionForPlan({
        previewSessionId,
        subjectId: actor.subjectId,
        householdId: actor.householdId,
        authorizationEpoch,
        now: clock.now(),
        planSession: {
          planSessionId,
          previewSessionId,
          subjectId: actor.subjectId,
          householdId: actor.householdId,
          authorizationEpoch,
          plan,
          createdAt,
          expiresAt,
          status: 'active',
        },
      });
      if (claim.status === 'lost') return sessionUnavailable();

      return {
        status: 'success',
        value: {
          planSessionId,
          expiresAt,
          ready: plan.status === 'ready',
          plannedTransactionCount: plan.committableTransactionCount,
          plannedBalanceCount: plan.committableBalanceCount,
          issueCount: plan.issues.length,
        },
      };
    },

    async prepareStatementPlan(
      actor,
      previewSessionId,
      currency,
      authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH,
      acknowledgePossibleDuplicates = false,
    ) {
      const previewSession = resolvePreviewSession(actor, authorizationEpoch, previewSessionId);
      if (previewSession === undefined || previewSession.preview === undefined) {
        return sessionUnavailable();
      }

      const currencyByTransactionLegacyId = Object.fromEntries(
        previewSession.preview.acceptedTransactions.map(transaction => [
          transaction.legacyId,
          typeof currency === 'string' ? currency : '',
        ]),
      );
      return workflow.preparePlan(
        actor,
        previewSessionId,
        currencyByTransactionLegacyId,
        authorizationEpoch,
        acknowledgePossibleDuplicates,
      );
    },

    async commitPlan(actor, planSessionId, authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH) {
      const planSession = resolvePlanSession(actor, authorizationEpoch, planSessionId);
      if (planSession === undefined) return sessionUnavailable();

      if (planSession.status === 'committed') {
        const authResult = await authorizeAccountingOperation(
          authorization,
          actor,
          'accounting.migration.commit',
        );
        if (authResult.status === 'error') {
          return { status: 'error', error: { ...authResult.error } };
        }
        const cached = planSession.commitResult === undefined
          ? undefined
          : sanitizeCommitResult(planSession.commitResult);
        return cached === undefined ? sessionUnavailable() : { status: 'success', value: cached };
      }

      const plan = planSession.plan;
      if (plan === undefined || plan.status !== 'ready') return planNotReady();

      if (plan.plan.statementDuplicateGuard) {
        const ledger = await workflow.readLedger(actor);
        if (ledger.status === 'error') return passThroughError(ledger);
        const exactReplay = ledger.value.migrationRuns.some(run => run.sourceFingerprint === plan.plan.sourceFingerprint
          || run.sourceFingerprint === plan.plan.statementFileFingerprint);
        if (!exactReplay && compareStatementTransactions(plan.plan.transactions, ledger.value.transactions).matchFingerprint
          !== plan.plan.statementDuplicateGuard.matchFingerprint) return duplicateConfirmationRequired();
      }

      if (hasAtomicPlanCommit(sessionRepository)) {
        const authResult = await authorizeAccountingOperation(
          authorization,
          actor,
          'accounting.migration.commit',
        );
        if (authResult.status === 'error') {
          return { status: 'error', error: { ...authResult.error } };
        }

        const claim = sessionRepository.runAtomicPlanCommit({
          planSessionId,
          subjectId: actor.subjectId,
          householdId: actor.householdId,
          authorizationEpoch,
          now: clock.now(),
          clock,
        });
        if (claim.status === 'lost') return sessionUnavailable();
        if (claim.status === 'duplicates_changed') return duplicateConfirmationRequired();
        if (claim.status === 'not_ready') return planNotReady();

        const sanitized = sanitizeCommitResult(claim.value);
        if (sanitized === undefined) return accountingOperationFailed();
        return { status: 'success', value: sanitized };
      }

      const result = await service.commitAccountingMigration({ actor, plan: plan.plan });
      if (result.status === 'error') return passThroughError(result);

      const sanitized = sanitizeCommitResult(result.value);
      // The composed service already collapses a core 'failed' outcome into status:'error'
      // above, so this only guards the AccountingCommitResult union defensively.
      if (sanitized === undefined) return accountingOperationFailed();

      sessionRepository.replacePlanSession({
        ...planSession,
        plan: undefined,
        status: 'committed',
        commitResult: result.value,
      });

      return { status: 'success', value: sanitized };
    },

    commitStatementPlan(actor, planSessionId, authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH) {
      return workflow.commitPlan(actor, planSessionId, authorizationEpoch);
    },

    readLedger(actor) {
      return service.readAccountingLedger({ actor, householdId: actor.householdId });
    },

    async readLedgerView(actor) {
      const result = await workflow.readLedger(actor);
      if (result.status === 'error') return result;
      return { status: 'success', value: projectAccountingLedgerView(result.value) };
    },

    rollbackMigration(actor, migrationRunId) {
      return service.rollbackAccountingMigration({
        actor,
        householdId: actor.householdId,
        migrationRunId,
      });
    },

    async rollbackMigrationView(actor, migrationRunId) {
      const result = await workflow.rollbackMigration(actor, migrationRunId);
      if (result.status === 'error') return result;

      const sanitized = sanitizeRollbackResult(result.value);
      // The composed service already collapses a core 'failed' outcome into status:'error'
      // above, so this only guards the AccountingRollbackResult union defensively.
      if (sanitized === undefined) {
        return accountingServiceOperationFailed<AccountingRollbackView>();
      }

      return { status: 'success', value: sanitized };
    },

    createTransaction(actor, transaction) {
      return service.createAccountingTransaction({ actor, transaction });
    },

    updateTransaction(actor, transactionId, transaction) {
      return service.updateAccountingTransaction({ actor, transactionId, transaction });
    },

    deleteTransaction(actor, transactionId) {
      return service.deleteAccountingTransaction({ actor, transactionId });
    },

    getBudget(actor, month) {
      return service.getBudget({
        actor,
        householdId: actor.householdId,
        month,
      });
    },

    setBudget(actor, input) {
      return service.setBudget({
        actor,
        householdId: actor.householdId,
        input,
      });
    },

    getBudgetProgress(actor, month) {
      return service.getBudgetProgress({
        actor,
        householdId: actor.householdId,
        month,
      });
    },
  };

  return workflow;
}
