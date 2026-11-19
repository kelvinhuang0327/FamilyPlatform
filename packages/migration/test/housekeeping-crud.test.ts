import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  commitHousekeepingMigration,
  createHousekeepingCommandService,
  previewHousekeepingBackup,
  readHousekeepingData,
  SqliteHousekeepingMigrationRepository,
  type CommittedHousekeepingRecord,
  type HousekeepingCommandResult,
} from '../src/index.js';

const traceTestDirectory = (directory: string): string => {
  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    process.stderr.write(`FP2_TEST_TMP_DIR=${directory}\n`);
  }
  return directory;
};

const testRoot = traceTestDirectory(
  fs.mkdtempSync(path.join(tmpdir(), 'fp2-b030-housekeeping-')),
);

after(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

const room = (roomNumber: string, audited = false) => ({
  no: '1',
  roomNumber,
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
  audited,
  cleaningType: 'checkout' as const,
});

const settings = {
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
  roomBonusConfigs: [{
    roomNumber: '101',
    checkout: 125,
    vacant: 125,
    stay: 75,
    stayDeep: 75,
    stayBedding: 75,
    public: 50,
  }],
  roomTypes: [{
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
  }],
  roomMapping: { '101': 'standard' },
  standardCheckoutCount: 12,
};

const importedRecord = {
  id: 'imported-housekeeping-record',
  housekeeperName: '王小美',
  date: '2026-07-20',
  rooms: [room('101')],
  totalBonus: 275,
  status: 'confirmed' as const,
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
};

const backup = {
  format: 'family-platform-local-backup',
  version: 2,
  createdAt: 1_784_764_800_000,
  includedDomains: ['accounting', 'gallery', 'housekeeping'],
  domains: {
    housekeeping: {
      records: [importedRecord],
      settings,
    },
  },
};

const createRepository = (): {
  repository: SqliteHousekeepingMigrationRepository;
  databaseFilePath: string;
  dispose: () => void;
} => {
  const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'test-')));
  const databaseFilePath = path.join(directory, 'housekeeping.sqlite');
  const repository = new SqliteHousekeepingMigrationRepository(databaseFilePath);
  return {
    repository,
    databaseFilePath,
    dispose: () => {
      repository.close();
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
};

const clock = { now: () => 1_784_937_600_000 };
const householdId = 'household-1';

const createService = (
  repository: SqliteHousekeepingMigrationRepository,
  id = 'new-housekeeping-record',
) => createHousekeepingCommandService({
  repository,
  clock,
  idGenerator: () => id,
});

const seedImportedRecord = (repository: SqliteHousekeepingMigrationRepository): void => {
  const preview = previewHousekeepingBackup(backup, householdId);
  const result = commitHousekeepingMigration({ preview, repository, clock });
  assert.equal(result.status, 'committed');
};

const unwrap = <T>(result: HousekeepingCommandResult<T>): T => {
  assert.equal(result.status, 'success');
  if (result.status !== 'success') throw new Error('Expected successful command.');
  return result.value;
};

describe('Housekeeping canonical command service', () => {
  test('creates valid records, rejects malformed input, and survives reopen', () => {
    const { repository, databaseFilePath, dispose } = createRepository();
    try {
      const service = createService(repository);
      seedImportedRecord(repository);
      assert.equal(service.deleteRecord({
        householdId,
        recordId: 'imported-housekeeping-record',
      }).status, 'success');
      const created = unwrap(service.createRecord({
        householdId,
        housekeeperName: '新房務員',
        date: '2026-08-01',
        rooms: [room('101')],
      }));
      assert.equal(created.recordId, 'new-housekeeping-record');
      assert.equal(created.legacyId, 'new-housekeeping-record');
      assert.equal(created.status, 'pending');
      assert.equal('imageUrl' in created, false);

      const malformed = service.createRecord({
        householdId,
        housekeeperName: '',
        date: '2026-08-01',
        rooms: [room('101')],
      });
      assert.equal(malformed.status, 'invalid');
      assert.equal(readHousekeepingData(repository, householdId).records.length, 1);

      repository.close();
      const reopened = new SqliteHousekeepingMigrationRepository(databaseFilePath);
      try {
        const readModel = readHousekeepingData(reopened, householdId);
        assert.equal(readModel.records.length, 1);
        assert.equal(readModel.records[0]?.recordId, 'new-housekeeping-record');
      } finally {
        reopened.close();
      }
    } finally {
      dispose();
    }
  });

  test('updates an imported record without changing identity or timestamps', () => {
    const { repository, dispose } = createRepository();
    try {
      seedImportedRecord(repository);
      const service = createService(repository, 'unused-id');
      const before = readHousekeepingData(repository, householdId).records[0] as CommittedHousekeepingRecord;
      const updated = unwrap(service.updateRecord({
        householdId,
        recordId: before.recordId,
        changes: {
          housekeeperName: '更新後房務員',
          date: '2026-07-21',
          dailySummary: {
            checkout: 2,
            stay: 0,
            simple_stay: 0,
            maintenance: 0,
            notes: 'updated',
          },
        },
      }));
      assert.equal(updated.recordId, before.recordId);
      assert.equal(updated.legacyId, before.legacyId);
      assert.equal(updated.createdAt, before.createdAt);
      assert.equal(updated.updatedAt, before.updatedAt);
      assert.equal(updated.housekeeperName, '更新後房務員');
      assert.equal(readHousekeepingData(repository, householdId).records.length, 1);

      const malformed = service.updateRecord({
        householdId,
        recordId: before.recordId,
        changes: { housekeeperName: '' },
      });
      assert.equal(malformed.status, 'invalid');
      assert.equal(readHousekeepingData(repository, householdId).records[0]?.housekeeperName, '更新後房務員');

      const missing = service.updateRecord({
        householdId,
        recordId: 'missing-record',
        changes: { housekeeperName: '不應寫入' },
      });
      assert.equal(missing.status, 'not_found');
    } finally {
      dispose();
    }
  });

  test('updates only trusted household settings, rejects malformed changes, and survives reopen', () => {
    const { repository, databaseFilePath, dispose } = createRepository();
    try {
      seedImportedRecord(repository);
      const householdBPreview = previewHousekeepingBackup(backup, 'household-2');
      const householdBCommit = commitHousekeepingMigration({
        preview: householdBPreview,
        repository,
        clock,
      });
      assert.equal(householdBCommit.status, 'committed');

      const service = createService(repository, 'unused-id');
      const beforeRecords = readHousekeepingData(repository, householdId).records;
      const beforeHouseholdB = readHousekeepingData(repository, 'household-2');
      const beforeSettings = readHousekeepingData(repository, householdId).settings;
      assert.ok(beforeSettings);

      const updated = unwrap(service.updateSettings({
        householdId,
        changes: {
          baseRate: 175,
          standardCheckoutCount: 10,
          roomTypes: beforeSettings.roomTypes.map(roomType => ({
            ...roomType,
            name: roomType.id === 'standard' ? 'Standard Plus' : roomType.name,
          })),
          roomMapping: { ...beforeSettings.roomMapping, '102': 'standard' },
        },
      }));
      assert.equal(updated.baseRate, 175);
      assert.equal(updated.standardCheckoutCount, 10);
      assert.equal(updated.roomTypes[0]?.name, 'Standard Plus');
      assert.equal(updated.roomMapping['102'], 'standard');

      const afterUpdate = readHousekeepingData(repository, householdId);
      assert.deepEqual(afterUpdate.records, beforeRecords);
      assert.equal(afterUpdate.settings?.baseRate, 175);
      assert.equal(afterUpdate.settings?.standardCheckoutCount, 10);
      assert.equal(readHousekeepingData(repository, 'household-2').settings?.baseRate, beforeHouseholdB.settings?.baseRate);

      const settingsSnapshot = structuredClone(afterUpdate.settings);
      const malformed = service.updateSettings({
        householdId,
        changes: { roomMapping: { '102': 'missing-room-type' } },
      });
      assert.equal(malformed.status, 'invalid');
      assert.deepEqual(readHousekeepingData(repository, householdId).settings, settingsSnapshot);

      const malformedDefaultRate = service.updateSettings({
        householdId,
        changes: {
          defaultRates: { ...beforeSettings.defaultRates, checkout: Number.NaN },
        },
      });
      assert.equal(malformedDefaultRate.status, 'invalid');
      assert.deepEqual(readHousekeepingData(repository, householdId).settings, settingsSnapshot);

      const malformedRoomRate = service.updateSettings({
        householdId,
        changes: {
          roomBonusConfigs: beforeSettings.roomBonusConfigs.map(config => ({
            ...config,
            checkout: -1,
          })),
        },
      });
      assert.equal(malformedRoomRate.status, 'invalid');
      assert.deepEqual(readHousekeepingData(repository, householdId).settings, settingsSnapshot);

      repository.close();
      const reopened = new SqliteHousekeepingMigrationRepository(databaseFilePath);
      try {
        const reopenedModel = readHousekeepingData(reopened, householdId);
        assert.equal(reopenedModel.settings?.baseRate, 175);
        assert.equal(reopenedModel.settings?.roomMapping['102'], 'standard');
        assert.deepEqual(reopenedModel.records, beforeRecords);
        assert.equal(readHousekeepingData(reopened, 'household-2').settings?.baseRate, beforeHouseholdB.settings?.baseRate);
      } finally {
        reopened.close();
      }
    } finally {
      dispose();
    }
  });

  test('persists status and room-audit transitions with legacy promotion semantics', () => {
    const { repository, databaseFilePath, dispose } = createRepository();
    try {
      seedImportedRecord(repository);
      const service = createService(repository, 'unused-id');
      const recordId = 'imported-housekeeping-record';
      const statusUpdated = service.updateRecordStatus({
        householdId,
        recordId,
        status: 'pending',
      });
      assert.equal(statusUpdated.status, 'success');
      if (statusUpdated.status === 'success') {
        assert.equal(statusUpdated.operation, 'status_updated');
      }
      const audited = unwrap(service.updateRecordAuditStatus({
        householdId,
        recordId,
        roomIndices: [0],
        audited: true,
      }));
      assert.equal(audited.status, 'audited');
      assert.equal(audited.rooms[0]?.audited, true);

      const reversedRoom = unwrap(service.updateRecordAuditStatus({
        householdId,
        recordId,
        roomIndices: [0],
        audited: false,
      }));
      assert.equal(reversedRoom.status, 'audited');
      assert.equal(reversedRoom.rooms[0]?.audited, false);

      repository.close();
      const reopened = new SqliteHousekeepingMigrationRepository(databaseFilePath);
      try {
        const record = readHousekeepingData(reopened, householdId).records[0];
        assert.equal(record?.status, 'audited');
        assert.equal(record?.rooms[0]?.audited, false);
      } finally {
        reopened.close();
      }
    } finally {
      dispose();
    }
  });

  test('deletes only the addressed record and leaves settings and unrelated records intact', () => {
    const { repository, dispose } = createRepository();
    try {
      seedImportedRecord(repository);
      const service = createService(repository, 'second-record');
      unwrap(service.createRecord({
        householdId,
        housekeeperName: '第二筆',
        date: '2026-08-02',
        rooms: [room('101')],
      }));
      const deleted = service.deleteRecord({
        householdId,
        recordId: 'imported-housekeeping-record',
      });
      assert.equal(deleted.status, 'success');
      const readModel = readHousekeepingData(repository, householdId);
      assert.deepEqual(readModel.records.map(record => record.recordId), ['second-record']);
      assert.equal(readModel.settings?.baseRate, 150);
      assert.equal(readModel.settings?.roomMapping['101'], 'standard');
      assert.equal(service.deleteRecord({ householdId, recordId: 'missing-record' }).status, 'not_found');
    } finally {
      dispose();
    }
  });
});
