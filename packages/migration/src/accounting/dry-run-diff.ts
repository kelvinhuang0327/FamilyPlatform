import type {
  AccountingMigrationPreview,
  AccountingMigrationRun,
  CommittedImportedBalance,
  CommittedImportedTransaction,
  HouseholdId,
  MigrationRunStatus,
} from '@family-platform/domain';
import type { AccountingMigrationRepository } from './repository.js';

/**
 * Read-only snapshot of already-imported Accounting state, as returned by
 * `AccountingMigrationRepository` list operations (active records only).
 */
export interface AccountingBackupExistingSnapshot {
  readonly runs: readonly AccountingMigrationRun[];
  readonly transactions: readonly CommittedImportedTransaction[];
  readonly balances: readonly CommittedImportedBalance[];
}

export interface AccountingBackupDryRunDiff {
  readonly householdId: HouseholdId;
  readonly sourceFingerprint: string;
  /**
   * `existing_run` when a migration run already exists for this household and
   * source fingerprint: committing again is an idempotent replay and creates
   * nothing (this also holds after that run was rolled back).
   * `new_source` otherwise: committing creates every accepted record.
   */
  readonly replay: 'new_source' | 'existing_run';
  readonly existingRun?: {
    readonly migrationRunId: string;
    readonly status: MigrationRunStatus;
  };
  readonly wouldCreateTransactionCount: number;
  readonly wouldCreateBalanceCount: number;
  /** Accepted legacy IDs already present among active records of this household. */
  readonly alreadyActiveTransactionLegacyIds: readonly string[];
  readonly alreadyActiveBalanceLegacyIds: readonly string[];
  /** Accepted legacy IDs not present among active records of this household. */
  readonly newTransactionLegacyIds: readonly string[];
  readonly newBalanceLegacyIds: readonly string[];
}

const partitionLegacyIds = (
  acceptedLegacyIds: readonly string[],
  activeLegacyIds: ReadonlySet<string>,
): { alreadyActive: string[]; fresh: string[] } => {
  const alreadyActive: string[] = [];
  const fresh: string[] = [];
  for (const legacyId of acceptedLegacyIds) {
    (activeLegacyIds.has(legacyId) ? alreadyActive : fresh).push(legacyId);
  }
  return { alreadyActive, fresh };
};

/**
 * Dry-run diff for an Accounting Backup preview against existing state.
 *
 * Pure and non-mutating: it performs no writes and does not change commit
 * semantics. It mirrors the commit path's idempotency rule, which is scoped
 * to (householdId, sourceFingerprint) only. In particular, a *modified*
 * backup (different fingerprint) whose legacy IDs overlap active records is
 * still `new_source` and would create every accepted record again; the
 * overlap is surfaced via `alreadyActive*LegacyIds` so callers can warn
 * before committing instead of discovering duplicates afterwards.
 */
export function diffAccountingBackupPreview(
  preview: AccountingMigrationPreview,
  existing: AccountingBackupExistingSnapshot,
): AccountingBackupDryRunDiff {
  const existingRun = existing.runs.find(run =>
    run.householdId === preview.householdId
    && run.sourceFingerprint === preview.sourceFingerprint);

  const activeTransactionLegacyIds = new Set(
    existing.transactions
      .filter(record => record.householdId === preview.householdId)
      .map(record => record.legacyId),
  );
  const activeBalanceLegacyIds = new Set(
    existing.balances
      .filter(record => record.householdId === preview.householdId)
      .map(record => record.legacyId),
  );

  const transactions = partitionLegacyIds(
    preview.acceptedTransactions.map(record => record.legacyId),
    activeTransactionLegacyIds,
  );
  const balances = partitionLegacyIds(
    preview.acceptedBalances.map(record => record.legacyId),
    activeBalanceLegacyIds,
  );

  const isReplay = existingRun !== undefined;
  return {
    householdId: preview.householdId,
    sourceFingerprint: preview.sourceFingerprint,
    replay: isReplay ? 'existing_run' : 'new_source',
    ...(existingRun === undefined ? {} : {
      existingRun: {
        migrationRunId: existingRun.migrationRunId,
        status: existingRun.status,
      },
    }),
    wouldCreateTransactionCount: isReplay ? 0 : preview.acceptedTransactions.length,
    wouldCreateBalanceCount: isReplay ? 0 : preview.acceptedBalances.length,
    alreadyActiveTransactionLegacyIds: transactions.alreadyActive,
    alreadyActiveBalanceLegacyIds: balances.alreadyActive,
    newTransactionLegacyIds: transactions.fresh,
    newBalanceLegacyIds: balances.fresh,
  };
}

/**
 * Convenience wrapper reading the existing snapshot through the repository's
 * read operations only; it never opens a write transaction.
 */
export function readAccountingBackupDryRunDiff(
  preview: AccountingMigrationPreview,
  repository: Pick<
    AccountingMigrationRepository,
    'listRuns' | 'listActiveTransactions' | 'listActiveBalances'
  >,
): AccountingBackupDryRunDiff {
  return diffAccountingBackupPreview(preview, {
    runs: repository.listRuns(preview.householdId),
    transactions: repository.listActiveTransactions(preview.householdId),
    balances: repository.listActiveBalances(preview.householdId),
  });
}
