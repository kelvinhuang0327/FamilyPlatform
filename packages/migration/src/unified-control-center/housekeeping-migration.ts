import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { commitHousekeepingMigration } from '../housekeeping/commit.js';
import { previewHousekeepingBackup } from '../housekeeping/preview.js';
import { readHousekeepingData } from '../housekeeping/read.js';
import { SqliteHousekeepingMigrationRepository } from '../housekeeping/repository.js';

export interface HousekeepingMigrationChecks {
  readonly preview: boolean;
  readonly commitReadback: boolean;
  readonly restart: boolean;
  readonly replay: boolean;
  readonly sessionImageExcluded: boolean;
}

const householdId = 'synthetic-housekeeping-household';
const recordId = 'synthetic-housekeeping-record';
const sessionImageUrl = 'blob:http://localhost/fp2-housekeeping-session-image';
const clock = { now: () => Date.UTC(2026, 6, 21) };

const syntheticBackup = {
  format: 'family-platform-local-backup',
  version: 2,
  createdAt: Date.UTC(2026, 6, 20),
  includedDomains: ['housekeeping'],
  domains: {
    housekeeping: {
      records: [{
        id: recordId,
        housekeeperName: 'Synthetic Housekeeper',
        date: '2026-07-20',
        rooms: [],
        totalBonus: 0,
        status: 'confirmed',
        imageUrl: sessionImageUrl,
        createdAt: Date.UTC(2026, 6, 20),
      }],
      settings: {
        baseRate: 150,
        bonusPerRoom: 150,
        defaultRates: { checkout: 125, vacant: 125, stay: 75, stayDeep: 75, stayBedding: 75, public: 50 },
        roomBonusConfigs: [],
        roomTypes: [],
        roomMapping: {},
        standardCheckoutCount: 12,
      },
    },
  },
};

function withRepository<T>(databasePath: string, run: (repository: SqliteHousekeepingMigrationRepository) => T): T {
  const repository = new SqliteHousekeepingMigrationRepository(databasePath);
  try {
    return run(repository);
  } finally {
    repository.close();
  }
}

export function runSyntheticHousekeepingMigration(backup: unknown = syntheticBackup): HousekeepingMigrationChecks {
  const checks = { preview: false, commitReadback: false, restart: false, replay: false, sessionImageExcluded: false };
  let directory: string | undefined;
  try {
    const preview = previewHousekeepingBackup(backup, householdId);
    const [record] = preview.acceptedRecords;
    const settings = preview.settings;
    if (preview.issues.length > 0 || preview.acceptedRecords.length !== 1 || record?.legacyId !== recordId || !settings) {
      return checks;
    }
    checks.preview = true;

    directory = mkdtempSync(join(tmpdir(), 'fp2-control-center-housekeeping-'));
    const databasePath = join(directory, 'housekeeping.sqlite');
    const committed = withRepository(databasePath, repository => {
      const result = commitHousekeepingMigration({ preview, repository, clock });
      if (result.status !== 'committed' || result.createdRecordCount !== 1 || !result.settingsPersisted) return;

      const readback = readHousekeepingData(repository, householdId);
      const migrationRunId = result.run.migrationRunId;
      if (isDeepStrictEqual(readback.records, [{ ...record, migrationRunId, recordId }])
        && isDeepStrictEqual(readback.settings, { ...settings, migrationRunId })
        && isDeepStrictEqual(readback.migrationRuns, [result.run])) {
        checks.commitReadback = true;
        return readback;
      }
    });
    if (!committed) return checks;

    withRepository(databasePath, repository => {
      const reopened = readHousekeepingData(repository, householdId);
      checks.restart = isDeepStrictEqual(reopened, committed);
      const replay = commitHousekeepingMigration({ preview, repository, clock });
      const afterReplay = readHousekeepingData(repository, householdId);
      checks.replay = replay.status === 'existing' && replay.createdRecordCount === 0
        && isDeepStrictEqual(afterReplay, reopened);
      checks.sessionImageExcluded = [preview, committed, reopened, afterReplay].every(value => {
        const serialized = JSON.stringify(value);
        return !serialized.includes('"imageUrl"') && !serialized.includes(sessionImageUrl);
      });
    });
  } catch {
    // Retain completed checks and keep repository diagnostics out of the public report.
  } finally {
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
  return checks;
}
