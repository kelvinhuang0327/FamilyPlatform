import type {
  AccountingEntityType,
  AccountingMigrationPreview,
  AccountingPreviewIssue,
  HouseholdId,
  ImportBatchMetadata,
  NormalizedAccountBalancePreview,
  NormalizedTransactionPreview,
} from '@family-platform/domain';
import {
  validateLegacyAccountBalance,
  validateLegacyTransaction,
  type LegacyAccountBalanceV2,
  type LegacyTransactionV2,
} from '../family-platform-v2/accounting.js';
import {
  FAMILY_PLATFORM_BACKUP_VERSION,
  readAccountingEnvelope,
} from '../family-platform-v2/envelope.js';
import {
  createAccountingIdempotencyKey,
  createSourceFingerprint,
} from './idempotency.js';

const SOURCE_SYSTEM = 'family-platform' as const;

const legacyIdFrom = (value: unknown): string | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const id = (value as Record<string, unknown>).id;
  return typeof id === 'string' && id.trim() ? id : undefined;
};

const importBatchFrom = (
  source: LegacyTransactionV2 | LegacyAccountBalanceV2,
): ImportBatchMetadata | undefined => {
  const metadata: ImportBatchMetadata = {};
  if (source.importBatchId !== undefined) metadata.id = source.importBatchId;
  if (source.importBatchLabel !== undefined) metadata.label = source.importBatchLabel;
  if (source.importSourceFileName !== undefined) {
    metadata.sourceFileName = source.importSourceFileName;
  }
  if (source.importBatchImportedAt !== undefined) {
    metadata.importedAt = source.importBatchImportedAt;
  }
  return Object.keys(metadata).length === 0 ? undefined : metadata;
};

const rejectedIssue = (
  entityType: AccountingEntityType,
  index: number,
  message: string,
  legacyId?: string,
): AccountingPreviewIssue => ({
  code: 'INVALID_RECORD',
  severity: 'error',
  path: `$.domains.accounting.${entityType === 'transaction' ? 'transactions' : 'accountBalances'}[${index}]`,
  message,
  entityType,
  index,
  ...(legacyId === undefined ? {} : { legacyId }),
});

const normalizeTransaction = (
  source: LegacyTransactionV2,
  householdId: HouseholdId,
): NormalizedTransactionPreview => {
  const importBatch = importBatchFrom(source);
  return {
    householdId,
    sourceSystem: SOURCE_SYSTEM,
    sourceVersion: FAMILY_PLATFORM_BACKUP_VERSION,
    entityType: 'transaction',
    legacyId: source.id,
    idempotencyKey: createAccountingIdempotencyKey(householdId, 'transaction', source.id),
    date: source.date,
    type: source.type,
    amount: source.amount,
    bank: source.bank,
    member: source.member,
    mainCategory: source.mainCategory,
    subCategory: source.subCategory,
    description: source.description,
    ...(source.balance === undefined ? {} : { runningBalance: source.balance }),
    ...(importBatch === undefined ? {} : { importBatch }),
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
  };
};

const normalizeBalance = (
  source: LegacyAccountBalanceV2,
  householdId: HouseholdId,
): NormalizedAccountBalancePreview => {
  const importBatch = importBatchFrom(source);
  return {
    householdId,
    sourceSystem: SOURCE_SYSTEM,
    sourceVersion: FAMILY_PLATFORM_BACKUP_VERSION,
    entityType: 'account-balance',
    legacyId: source.id,
    idempotencyKey: createAccountingIdempotencyKey(householdId, 'account-balance', source.id),
    date: source.date,
    accountType: source.accountType,
    accountNumber: source.accountNumber,
    currency: source.currency,
    balance: source.balance,
    ...(importBatch === undefined ? {} : { importBatch }),
    createdAt: source.createdAt,
  };
};

export function previewAccountingBackup(
  input: unknown,
  householdIdArgument: string,
): AccountingMigrationPreview {
  const householdId = householdIdArgument.trim();
  if (!householdId) throw new TypeError('householdId must be a non-empty string.');

  const sourceFingerprint = createSourceFingerprint(input);
  const envelopeResult = readAccountingEnvelope(input);
  const acceptedTransactions: NormalizedTransactionPreview[] = [];
  const acceptedBalances: NormalizedAccountBalancePreview[] = [];
  const duplicates: AccountingMigrationPreview['duplicates'] = [];
  const rejectedItems: AccountingMigrationPreview['rejectedItems'] = [];
  const unmappedFields: AccountingMigrationPreview['unmappedFields'] = [];
  const warnings: AccountingPreviewIssue[] = [];
  const issues = [...envelopeResult.issues];

  if (envelopeResult.ok) {
    const collections = [
      {
        entityType: 'transaction' as const,
        values: Array.isArray(envelopeResult.envelope.domains.accounting.transactions)
          ? envelopeResult.envelope.domains.accounting.transactions
          : [],
        validate: validateLegacyTransaction,
      },
      {
        entityType: 'account-balance' as const,
        values: Array.isArray(envelopeResult.envelope.domains.accounting.accountBalances)
          ? envelopeResult.envelope.domains.accounting.accountBalances
          : [],
        validate: validateLegacyAccountBalance,
      },
    ];

    for (const collection of collections) {
      const seen = new Map<string, number>();
      collection.values.forEach((candidate, index) => {
        const legacyId = legacyIdFrom(candidate);
        if (legacyId !== undefined && seen.has(legacyId)) {
          const duplicate = {
            entityType: collection.entityType,
            legacyId,
            firstIndex: seen.get(legacyId) as number,
            duplicateIndex: index,
          };
          duplicates.push(duplicate);
          issues.push({
            code: 'DUPLICATE_LEGACY_ID',
            severity: 'error',
            path: `$.domains.accounting.${collection.entityType === 'transaction' ? 'transactions' : 'accountBalances'}[${index}].id`,
            message: 'Duplicate legacy ID was skipped.',
            entityType: collection.entityType,
            legacyId,
            index,
          });
          return;
        }
        if (legacyId !== undefined) seen.set(legacyId, index);

        if (collection.entityType === 'transaction') {
          const result = validateLegacyTransaction(candidate);
          if (!result.ok) {
            const itemIssues = result.messages.map(message =>
              rejectedIssue('transaction', index, message, legacyId));
            rejectedItems.push({
              entityType: 'transaction',
              index,
              ...(legacyId === undefined ? {} : { legacyId }),
              issues: itemIssues,
            });
            issues.push(...itemIssues);
            return;
          }
          acceptedTransactions.push(normalizeTransaction(result.value, householdId));
          unmappedFields.push({
            entityType: 'transaction',
            legacyId: result.value.id,
            field: 'currency',
            reason: 'source-field-absent',
          });
          return;
        }

        const result = validateLegacyAccountBalance(candidate);
        if (!result.ok) {
          const itemIssues = result.messages.map(message =>
            rejectedIssue('account-balance', index, message, legacyId));
          rejectedItems.push({
            entityType: 'account-balance',
            index,
            ...(legacyId === undefined ? {} : { legacyId }),
            issues: itemIssues,
          });
          issues.push(...itemIssues);
          return;
        }
        acceptedBalances.push(normalizeBalance(result.value, householdId));
      });
    }
  }

  if (unmappedFields.length > 0) {
    const warning: AccountingPreviewIssue = {
      code: 'TRANSACTION_CURRENCY_UNRESOLVED',
      severity: 'warning',
      path: '$.domains.accounting.transactions',
      message: `Currency is unresolved for ${unmappedFields.length} accepted transaction(s).`,
      entityType: 'transaction',
    };
    warnings.push(warning);
    issues.push(warning);
  }

  return {
    householdId,
    sourceSystem: SOURCE_SYSTEM,
    sourceVersion: FAMILY_PLATFORM_BACKUP_VERSION,
    sourceFingerprint,
    acceptedTransactions,
    acceptedBalances,
    duplicates,
    rejectedItems,
    unmappedFields,
    warnings,
    issues,
    counts: {
      acceptedTransactions: acceptedTransactions.length,
      acceptedBalances: acceptedBalances.length,
      duplicateRecords: duplicates.length,
      rejectedRecords: rejectedItems.length,
      unmappedFields: unmappedFields.length,
    },
  };
}
