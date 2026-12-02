import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  commitHousekeepingMigration,
  previewHousekeepingBackup,
  readHousekeepingData,
  SqliteHousekeepingMigrationRepository,
} from '../src/index.js';

const traceTestDirectory = (directory: string): string => {
  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    process.stderr.write(`FP2_TEST_TMP_DIR=${directory}\n`);
  }
  return directory;
};

const testRoot = traceTestDirectory(
  fs.mkdtempSync(path.join(tmpdir(), 'fp2-b029-housekeeping-')),
);

after(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

const validHousekeepingBackup = {
  format: 'family-platform-local-backup',
  version: 2,
  createdAt: 1_784_764_800_000,
  includedDomains: ['accounting', 'gallery', 'housekeeping'],
  domains: {
    housekeeping: {
      records: [
        {
          id: 'hk-record-1',
          housekeeperName: '王小美',
          date: '2026-07-20',
          rooms: [
            {
              no: '1',
              roomNumber: '101',
              disinfectionTime: '09:10',
              entryTime: '09:15',
              exitTime: '09:45',
              pillowcase: 2,
              bedSheet: 2,
              duvetCover: 1,
              largeTowel: 2,
              mediumTowel: 2,
              footCloth: 1,
              blanket: 1,
              audited: true,
              cleaningType: 'checkout',
              hasReservationMark: false,
              colorIndicator: 'normal',
            },
          ],
          totalBonus: 275,
          status: 'confirmed',
          imageUrl: 'blob:http://localhost/session-only-image',
          dailySummary: {
            checkout: 1,
            stay: 0,
            simple_stay: 0,
            maintenance: 0,
            notes: 'Legacy daily summary',
          },
          createdAt: 1_784_764_800_200,
          updatedAt: '2026-07-20T10:00:00.000Z',
        },
      ],
      settings: {
        baseRate: 150,
        bonusPerRoom: 150,
        defaultRates: {
          checkout: 125,
          vacant: 125,
          stay: 75,
          stayDeep: 75,
          stayBedding: 75,
          public: 50,
        },
        roomBonusConfigs: [
          {
            roomNumber: '101',
            checkout: 125,
            vacant: 125,
            stay: 75,
            stayDeep: 75,
            stayBedding: 75,
            public: 50,
          },
        ],
        roomTypes: [
          {
            id: 'standard',
            name: 'Standard',
            ratios: {
              checkout: 1,
              vacant: 1,
              stay: 0.5,
              stay_deep: 0.5,
              stay_bedding: 0.5,
              public: 0.3,
              simple_stay: 0.1,
              maintenance: 1,
            },
          },
        ],
        roomMapping: { '101': 'standard' },
        standardCheckoutCount: 12,
      },
    },
  },
};

const createRepository = (): {
  repository: SqliteHousekeepingMigrationRepository;
  dispose: () => void;
} => {
  const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'test-')));
  const databaseFilePath = path.join(directory, 'housekeeping.sqlite');
  const repository = new SqliteHousekeepingMigrationRepository(databaseFilePath);
  return {
    repository,
    dispose: () => {
      repository.close();
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
};

const clock = { now: () => 1_784_937_600_000 };

describe('Housekeeping migration value slice', () => {
  test('previews a representative legacy record and required settings', () => {
    const preview = previewHousekeepingBackup(validHousekeepingBackup, 'household-1');

    assert.equal(preview.issues.length, 0);
    assert.equal(preview.counts.totalRecords, 1);
    assert.equal(preview.counts.acceptedRecords, 1);
    assert.equal(preview.counts.settingsPresent, true);
    assert.equal(preview.settingsSummary?.roomTypeCount, 1);
    assert.equal(preview.settingsSummary?.roomMappingCount, 1);
    assert.equal(preview.acceptedRecords[0]?.legacyId, 'hk-record-1');
    assert.equal(
      preview.acceptedRecords[0]?.idempotencyKey,
      'family-platform:v2:household-1:housekeeping-record:hk-record-1',
    );
    assert.equal('imageUrl' in (preview.acceptedRecords[0] ?? {}), false);
  });

  test('fails closed on malformed required record fields before commit', () => {
    const malformed = structuredClone(validHousekeepingBackup);
    malformed.domains.housekeeping.records[0]!.housekeeperName = '';
    const preview = previewHousekeepingBackup(malformed, 'household-1');
    const { repository, dispose } = createRepository();

    try {
      assert.equal(preview.acceptedRecords.length, 0);
      assert.equal(preview.rejectedItems.length, 1);
      assert.equal(preview.issues.some(item => item.code === 'INVALID_RECORD'), true);
      const result = commitHousekeepingMigration({ preview, repository, clock });
      assert.equal(result.status, 'blocked');
      assert.equal(repository.listActiveRecords('household-1').length, 0);
      assert.equal(repository.readSettings('household-1'), undefined);
    } finally {
      dispose();
    }
  });

  test('commits stable legacy identity and excludes session imageUrl', () => {
    const preview = previewHousekeepingBackup(validHousekeepingBackup, 'household-1');
    const { repository, dispose } = createRepository();

    try {
      const result = commitHousekeepingMigration({ preview, repository, clock });
      assert.equal(result.status, 'committed');
      const readModel = readHousekeepingData(repository, 'household-1');
      assert.equal(readModel.records.length, 1);
      assert.equal(readModel.records[0]?.recordId, 'hk-record-1');
      assert.equal(readModel.records[0]?.legacyId, 'hk-record-1');
      assert.equal('imageUrl' in (readModel.records[0] ?? {}), false);
      assert.equal(JSON.stringify(readModel).includes('session-only-image'), false);
    } finally {
      dispose();
    }
  });

  test('replays an equivalent source without duplicate records', () => {
    const changedSessionImage = structuredClone(validHousekeepingBackup);
    changedSessionImage.domains.housekeeping.records[0]!.imageUrl =
      'blob:http://localhost/a-different-session-image';
    const preview1 = previewHousekeepingBackup(validHousekeepingBackup, 'household-1');
    const preview2 = previewHousekeepingBackup(changedSessionImage, 'household-1');
    const { repository, dispose } = createRepository();

    try {
      assert.equal(preview1.sourceFingerprint, preview2.sourceFingerprint);
      const first = commitHousekeepingMigration({ preview: preview1, repository, clock });
      const second = commitHousekeepingMigration({ preview: preview2, repository, clock });
      assert.equal(first.status, 'committed');
      assert.equal(second.status, 'existing');
      assert.equal(repository.listActiveRecords('household-1').length, 1);
      assert.equal(repository.listRuns('household-1').length, 1);
    } finally {
      dispose();
    }
  });

  test('persists records and settings across repository reopen', () => {
    const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'restart-')));
    const databaseFilePath = path.join(directory, 'housekeeping.sqlite');
    const firstRepository = new SqliteHousekeepingMigrationRepository(databaseFilePath);
    const preview = previewHousekeepingBackup(validHousekeepingBackup, 'household-1');

    try {
      const result = commitHousekeepingMigration({
        preview,
        repository: firstRepository,
        clock,
      });
      assert.equal(result.status, 'committed');
      firstRepository.close();

      const reopenedRepository = new SqliteHousekeepingMigrationRepository(databaseFilePath);
      try {
        const readModel = readHousekeepingData(reopenedRepository, 'household-1');
        assert.equal(readModel.records[0]?.recordId, 'hk-record-1');
        assert.equal(readModel.settings?.baseRate, 150);
        assert.equal(readModel.settings?.defaultRates.checkout, 125);
        assert.equal(readModel.settings?.roomMapping['101'], 'standard');
        assert.equal(readModel.migrationRuns.length, 1);
      } finally {
        reopenedRepository.close();
      }
    } finally {
      if (firstRepository !== undefined) {
        try {
          firstRepository.close();
        } catch {
          // The repository was already closed after the restart check.
        }
      }
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
