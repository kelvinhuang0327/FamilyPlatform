import type {
  AccountingMigrationPlanIssue,
  AccountingMigrationPlanResult,
  AccountingMigrationPreview,
  ImportBatchMetadata,
  ResolvedAccountingMigrationPlan,
} from '@family-platform/domain';
import { isExactMoneyAmount, resolveCurrencyMapping } from './money.js';

export type CurrencyByTransactionLegacyId = Readonly<Record<string, string | undefined>>;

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
      message: 'Statement reconciliation must match, using the currency bound to its trusted preview.' });
  }

  // F12: explicit mapping or no commit. Missing, malformed (e.g. 'twd',
  // '台幣'), or stale entries for unknown transactions all block; there is
  // no default currency to fall back to.
  const currencyMapping = resolveCurrencyMapping(
    preview.acceptedTransactions.map(transaction => transaction.legacyId),
    currencyByTransactionLegacyId,
  );
  for (const issue of currencyMapping.issues) {
    issues.push({
      code: 'TRANSACTION_CURRENCY_MISSING',
      path: `$.currencyByTransactionLegacyId.${issue.legacyId}`,
      message: issue.code === 'unknown_transaction'
        ? 'The currency mapping names a transaction that is not in the accepted preview; re-preview and map only accepted transactions.'
        : 'An explicit three-letter uppercase currency code (e.g. TWD) is required for the accepted transaction.',
      legacyId: issue.legacyId,
    });
  }

  // F13/ADR-0020: canonical amounts must be exact integer hundredths.
  // A source amount that would need rounding blocks the commit instead of
  // being silently rounded into the ledger.
  for (const transaction of preview.acceptedTransactions) {
    if (!isExactMoneyAmount(transaction.amount)
      || (transaction.runningBalance !== undefined && !isExactMoneyAmount(transaction.runningBalance))) {
      issues.push({
        code: 'MONEY_AMOUNT_NOT_EXACT',
        path: `$.acceptedTransactions.${transaction.legacyId}.amount`,
        message: 'The transaction amount must be an exact decimal with at most two decimal places; it is never rounded.',
        legacyId: transaction.legacyId,
      });
    }
  }
  for (const balance of preview.acceptedBalances) {
    if (!isExactMoneyAmount(balance.balance)) {
      issues.push({
        code: 'MONEY_AMOUNT_NOT_EXACT',
        path: `$.acceptedBalances.${balance.legacyId}.balance`,
        message: 'The balance amount must be an exact decimal with at most two decimal places; it is never rounded.',
        legacyId: balance.legacyId,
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
        currency: currencyMapping.resolved.get(transaction.legacyId) as string,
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
