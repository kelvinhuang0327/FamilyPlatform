import type {
  AccountingMigrationPlanIssue,
  AccountingMigrationPlanResult,
  AccountingMigrationPreview,
  ImportBatchMetadata,
  ResolvedAccountingMigrationPlan,
} from '@family-platform/domain';

export type CurrencyByTransactionLegacyId = Readonly<Record<string, string | undefined>>;

/**
 * Mapped transaction currencies must be three-letter uppercase codes, the
 * same rule statement reconciliation applies to its scope currency. The
 * mapping comes from free-text input, so without this check values like
 * 'twd' or '台幣' would be persisted verbatim and never match the
 * reconciliation scope or duplicate-detection keys.
 */
const TRANSACTION_CURRENCY_PATTERN = /^[A-Z]{3}$/;

const migrationRunIdFor = (
  preview: AccountingMigrationPreview,
): string =>
  `${preview.sourceSystem}:v${preview.sourceVersion}:${preview.householdId}:migration-run:${preview.sourceFingerprint}`;

const cloneImportBatch = (
  importBatch: ImportBatchMetadata | undefined,
): ImportBatchMetadata | undefined => importBatch === undefined ? undefined : {
  ...importBatch,
  ...(importBatch.statementScope ? { statementScope: { ...importBatch.statementScope } } : {}),
};

export function planAccountingMigration(
  preview: AccountingMigrationPreview,
  currencyByTransactionLegacyId: CurrencyByTransactionLegacyId,
  acknowledgePossibleDuplicates = false,
): AccountingMigrationPlanResult {
  const issues: AccountingMigrationPlanIssue[] = [];
  const previewErrors = preview.issues.filter(issue => issue.severity === 'error');

  if (previewErrors.length > 0) {
    issues.push({
      code: 'PREVIEW_HAS_ERRORS',
      path: '$',
      message: 'The Accounting preview contains errors and cannot be committed.',
      previewIssues: previewErrors.map(issue => ({ ...issue })),
    });
  }

  const reconciliation = preview.statementReconciliation;
  const duplicateCheck = preview.statementDuplicateCheck;
  if (duplicateCheck?.status === 'possible_duplicates' && acknowledgePossibleDuplicates !== true) {
    issues.push({ code: 'PREVIEW_HAS_ERRORS', path: '$.statement.duplicates',
      message: 'Review possible duplicate transactions and explicitly confirm importing every row.' });
  }
  if (reconciliation?.required && (reconciliation.status !== 'matched' || !reconciliation.scope
    || preview.acceptedTransactions.some(transaction =>
      currencyByTransactionLegacyId[transaction.legacyId] !== reconciliation.scope!.currency))) {
    issues.push({ code: 'PREVIEW_HAS_ERRORS', path: '$.statement.reconciliation',
      message: 'Bank CSV reconciliation must match, using the currency bound to its trusted preview.' });
  }

  for (const transaction of preview.acceptedTransactions) {
    const currency = currencyByTransactionLegacyId[transaction.legacyId];
    if (typeof currency !== 'string' || !TRANSACTION_CURRENCY_PATTERN.test(currency)) {
      issues.push({
        code: 'TRANSACTION_CURRENCY_MISSING',
        path: `$.currencyByTransactionLegacyId.${transaction.legacyId}`,
        message: 'An explicit three-letter uppercase currency code (e.g. TWD) is required for the accepted transaction.',
        legacyId: transaction.legacyId,
      });
    }
  }

  if (issues.length > 0) {
    return {
      status: 'blocked',
      issues,
      committableTransactionCount: 0,
      committableBalanceCount: 0,
    };
  }

  const migrationRunId = migrationRunIdFor(preview);
  const plan: ResolvedAccountingMigrationPlan = {
    migrationRunId,
    householdId: preview.householdId,
    sourceSystem: preview.sourceSystem,
    sourceVersion: preview.sourceVersion,
    sourceFingerprint: preview.sourceFingerprint,
    ...(preview.statementFileFingerprint === undefined ? {} : { statementFileFingerprint: preview.statementFileFingerprint }),
    ...(duplicateCheck && duplicateCheck.status !== 'not_checked'
      ? { statementDuplicateGuard: { matchFingerprint: duplicateCheck.matchFingerprint } } : {}),
    transactions: preview.acceptedTransactions.map(transaction => {
      const sourceImportBatch = cloneImportBatch(transaction.importBatch);
      return {
        recordId: `${migrationRunId}:transaction:${transaction.legacyId}`,
        householdId: preview.householdId,
        migrationRunId,
        legacyId: transaction.legacyId,
        occurredOn: transaction.date,
        direction: transaction.type,
        sourceMagnitude: transaction.amount,
        ...(transaction.runningBalance === undefined ? {} : { sourceRunningBalance: transaction.runningBalance }),
        ...(transaction.referenceId === undefined ? {} : { sourceReferenceId: transaction.referenceId }),
        currency: currencyByTransactionLegacyId[transaction.legacyId] as string,
        sourceBankLabel: transaction.bank,
        sourceMemberLabel: transaction.member,
        sourceMainCategoryLabel: transaction.mainCategory,
        sourceSubCategoryLabel: transaction.subCategory,
        sourceDescription: transaction.description,
        ...(sourceImportBatch === undefined ? {} : { sourceImportBatch }),
      };
    }),
    balances: preview.acceptedBalances.map(balance => ({
      recordId: `${migrationRunId}:balance:${balance.legacyId}`,
      householdId: preview.householdId,
      migrationRunId,
      legacyId: balance.legacyId,
      snapshotOn: balance.date,
      sourceAccountTypeLabel: balance.accountType,
      sourceCurrency: balance.currency,
      sourceSignedBalance: balance.balance,
    })),
  };

  return {
    status: 'ready',
    plan,
    issues: [],
    committableTransactionCount: plan.transactions.length,
    committableBalanceCount: plan.balances.length,
  };
}
