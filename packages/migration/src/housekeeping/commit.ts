import type { Clock } from '@family-platform/domain';
import {
  HOUSEKEEPING_SOURCE_SYSTEM,
  HOUSEKEEPING_SOURCE_VERSION,
  type CommittedHousekeepingRecord,
  type CommittedHousekeepingSettings,
  type HousekeepingCommitResult,
  type HousekeepingMigrationPreview,
  type HousekeepingMigrationRun,
} from './types.js';
import type {
  HousekeepingMigrationRepository,
  HousekeepingMigrationRepositoryTransaction,
} from './repository.js';

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Unknown repository failure.';

const migrationRunIdFor = (preview: HousekeepingMigrationPreview): string =>
  [
    preview.sourceSystem,
    'v' + preview.sourceVersion,
    preview.householdId,
    'housekeeping-migration',
    preview.sourceFingerprint,
  ].join(':');

const committedRecord = (
  record: HousekeepingMigrationPreview['acceptedRecords'][number],
  migrationRunId: string,
): CommittedHousekeepingRecord => ({
  ...record,
  migrationRunId,
  recordId: record.legacyId,
});

const committedSettings = (
  settings: NonNullable<HousekeepingMigrationPreview['settings']>,
  migrationRunId: string,
): CommittedHousekeepingSettings => ({
  ...settings,
  migrationRunId,
});

export interface RunHousekeepingMigrationCommitInTransactionInput {
  readonly preview: HousekeepingMigrationPreview;
  readonly transaction: HousekeepingMigrationRepositoryTransaction;
  readonly clock: Clock;
}

export function runHousekeepingMigrationCommitInTransaction({
  preview,
  transaction,
  clock,
}: RunHousekeepingMigrationCommitInTransactionInput): HousekeepingCommitResult {
  const existing = transaction.findRunByFingerprint(
    preview.householdId,
    preview.sourceFingerprint,
  );
  if (existing !== undefined) {
    return {
      status: 'existing',
      run: existing,
      createdRecordCount: 0,
      settingsPersisted: existing.settingsPersisted,
    };
  }

  const migrationRunId = migrationRunIdFor(preview);
  const records = preview.acceptedRecords.map(record =>
    committedRecord(record, migrationRunId));
  const settings = preview.settings === undefined
    ? undefined
    : committedSettings(preview.settings, migrationRunId);
  const run: HousekeepingMigrationRun = {
    migrationRunId,
    householdId: preview.householdId,
    sourceSystem: HOUSEKEEPING_SOURCE_SYSTEM,
    sourceVersion: HOUSEKEEPING_SOURCE_VERSION,
    sourceFingerprint: preview.sourceFingerprint,
    status: 'committed',
    createdAt: clock.now(),
    committedRecordCount: records.length,
    settingsPersisted: settings !== undefined,
  };

  transaction.saveRun(run);
  transaction.saveRecords(records);
  if (settings !== undefined) transaction.saveSettings(settings);

  return {
    status: 'committed',
    run,
    createdRecordCount: records.length,
    settingsPersisted: settings !== undefined,
  };
}

export interface CommitHousekeepingMigrationInput {
  readonly preview: HousekeepingMigrationPreview;
  readonly repository: HousekeepingMigrationRepository;
  readonly clock: Clock;
}

export function commitHousekeepingMigration({
  preview,
  repository,
  clock,
}: CommitHousekeepingMigrationInput): HousekeepingCommitResult {
  const previewErrors = preview.issues.filter(issue => issue.severity === 'error');
  if (previewErrors.length > 0) {
    return { status: 'blocked', issues: previewErrors };
  }
  try {
    return repository.transaction(transaction =>
      runHousekeepingMigrationCommitInTransaction({ preview, transaction, clock }));
  } catch (error) {
    return {
      status: 'failed',
      code: 'ATOMIC_COMMIT_FAILED',
      message: errorMessage(error),
    };
  }
}
