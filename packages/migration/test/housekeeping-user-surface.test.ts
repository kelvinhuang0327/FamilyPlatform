import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {
  createAccountingTrustedSessionResolver,
  createHousekeepingUserSurface,
  readHousekeepingData,
  SqliteHousekeepingMigrationRepository,
  startAccountingOutcomeLabDemoLauncher,
} from '../src/index.js';

const runtimeRoot = path.join(process.cwd(), '.runtime', 'fp2-b031-housekeeping-test');
fs.mkdirSync(runtimeRoot, { recursive: true });

after(() => {
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
});

interface HttpResult {
  readonly status: number;
  readonly contentType: string;
  readonly bodyText: string;
  readonly json: any;
}

async function request(url: string, init?: RequestInit): Promise<HttpResult> {
  const response = await fetch(url, init);
  const bodyText = await response.text();
  let json: any = undefined;
  try {
    json = JSON.parse(bodyText);
  } catch {
    // HTML responses are intentionally returned as text.
  }
  return {
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    bodyText,
    json,
  };
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const trustedContextFor = (householdId: string) => createAccountingTrustedSessionResolver({
  resolveVerifiedSession: () => ({
    subjectId: `subject-${householdId}`,
    actor: {
      subjectId: `subject-${householdId}`,
      householdId,
    },
    authorizedHouseholdId: householdId,
    authorizationEpoch: `epoch-${householdId}`,
    active: true,
    revoked: false,
  }),
});

const startSurfaceServer = async (surface: ReturnType<typeof createHousekeepingUserSurface>) => {
  const server = http.createServer((req, res) => {
    void surface.handleRequest(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP server address.');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
      surface.close();
    },
  };
};

describe('Housekeeping user-facing surface', () => {
  test('renders canonical records and completes the bounded CRUD journey', async () => {
    const databaseFilePath = path.join(runtimeRoot, 'crud', 'housekeeping.sqlite');
    const launcher = await startAccountingOutcomeLabDemoLauncher({
      port: 0,
      silent: true,
      housekeepingDatabaseFilePath: databaseFilePath,
    });

    try {
      const page = await request(launcher.housekeepingHtmlUrl ?? `${launcher.baseUrl}/housekeeping`);
      assert.equal(page.status, 200);
      assert.match(page.contentType, /text\/html/);
      assert.match(page.bodyText, /Housekeeping/);
      assert.match(page.bodyText, /create-form/);
      assert.match(page.bodyText, /settings-form/);
      assert.match(page.bodyText, /settings-base-rate/);
      assert.match(page.bodyText, /settings-default-rate-/);
      assert.match(page.bodyText, /data-default-rate/);
      assert.match(page.bodyText, /room-bonus-configs-list/);
      assert.match(page.bodyText, /data-calculated-bonus/);
      assert.match(page.bodyText, /room-mapping-list/);
      assert.match(page.bodyText, /No Housekeeping records yet/);

      const settingsUrl = `${launcher.baseUrl}/housekeeping/api/settings`;
      const initialSettings = await request(settingsUrl);
      assert.equal(initialSettings.status, 200);
      assert.equal(initialSettings.json.ok, true);
      assert.equal(initialSettings.json.settings.baseRate, 150);
      assert.equal(initialSettings.json.settings.roomMapping['101'], 'standard');
      assert.equal(Object.hasOwn(initialSettings.json.settings, 'migrationRunId'), false);

      const invalidSettings = await request(settingsUrl, jsonInit('PATCH', { baseRate: -1 }));
      assert.equal(invalidSettings.status, 400);
      assert.equal(invalidSettings.json.error.code, 'validation_error');
      const unchangedSettings = await request(settingsUrl);
      assert.equal(unchangedSettings.json.settings.baseRate, 150);

      const savedSettings = await request(settingsUrl, jsonInit('PATCH', { baseRate: 175 }));
      assert.equal(savedSettings.status, 200);
      assert.equal(savedSettings.json.operation, 'settings_updated');
      assert.equal(savedSettings.json.value.baseRate, 175);

      const reopenedPage = await request(`${launcher.baseUrl}/housekeeping`);
      assert.equal(reopenedPage.status, 200);
      assert.match(reopenedPage.bodyText, /Housekeeping settings/);
      const reloadedSettings = await request(settingsUrl);
      assert.equal(reloadedSettings.json.settings.baseRate, 175);

      const initial = await request(launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`);
      assert.equal(initial.status, 200);
      assert.equal(initial.json.ok, true);
      assert.equal(initial.json.records.length, 1);
      assert.equal(initial.json.records[0].id, 'imported-housekeeping-record');
      assert.equal(initial.json.records[0].housekeeperName, '王小美');
      assert.equal(initial.json.records[0].totalBonus, 275);
      assert.equal(initial.json.records[0].calculation.grossBonus, 125);
      assert.equal(initial.json.records[0].calculation.standardDeduction, 1500);
      assert.equal(initial.json.records[0].calculation.netBonus, 0);
      assert.equal(Object.hasOwn(initial.json.records[0], 'migrationRunId'), false);
      assert.equal(Object.hasOwn(initial.json.records[0], 'idempotencyKey'), false);

      const updatedRoomRate = await request(settingsUrl, jsonInit('PATCH', {
        roomBonusConfigs: [{
          ...initialSettings.json.settings.roomBonusConfigs[0],
          checkout: 1700,
        }],
      }));
      assert.equal(updatedRoomRate.status, 200);
      assert.equal(updatedRoomRate.json.value.roomBonusConfigs[0].checkout, 1700);
      const recalculated = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
      );
      assert.equal(recalculated.json.records[0].calculation.grossBonus, 1700);
      assert.equal(recalculated.json.records[0].calculation.netBonus, 200);

      const reloadedRateSettings = await request(settingsUrl);
      assert.equal(reloadedRateSettings.json.settings.roomBonusConfigs[0].checkout, 1700);
      const reopenedRecords = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
      );
      assert.equal(reopenedRecords.json.records[0].totalBonus, 275);
      assert.equal(reopenedRecords.json.records[0].calculation.netBonus, 200);

      const invalid = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: '',
          date: '2026-08-01',
          roomNumber: '102',
          cleaningType: 'checkout',
        }),
      );
      assert.equal(invalid.status, 400);
      assert.equal(invalid.json.error.code, 'validation_error');
      assert.match(invalid.json.error.message, /housekeeperName/);

      const forged = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: '惡意輸入',
          date: '2026-07-20',
          roomNumber: '101',
          cleaningType: 'checkout',
          totalBonus: 999999,
        }),
      );
      assert.equal(forged.status, 400);
      assert.equal(forged.json.error.code, 'validation_error');
      assert.match(forged.json.error.message, /totalBonus/);

      const created = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: '新房務員',
          date: '2026-07-20',
          roomNumber: '101',
          cleaningType: 'checkout',
        }),
      );
      assert.equal(created.status, 200);
      assert.equal(created.json.ok, true);
      assert.equal(created.json.operation, 'created');
      const createdId = created.json.value.id;
      assert.equal(created.json.value.housekeeperName, '新房務員');
      assert.equal(created.json.value.totalBonus, 200);
      assert.equal(Object.hasOwn(created.json.value, 'migrationRunId'), false);
      assert.equal(typeof createdId, 'string');

      const afterCreate = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
      );
      assert.deepEqual(
        afterCreate.json.records.map((record: { id: string }) => record.id),
        ['imported-housekeeping-record', createdId],
      );
      const stats = await request(
        `${launcher.baseUrl}/housekeeping/api/stats?date=2026-07-20`,
      );
      assert.equal(stats.status, 200);
      assert.equal(stats.json.stats.totalBonus, 475);
      assert.equal(stats.json.stats.calculatedBonus, 1900);

      const updated = await request(
        `${launcher.baseUrl}/housekeeping/api/records/${encodeURIComponent(createdId)}`,
        jsonInit('PATCH', {
          housekeeperName: '更新後房務員',
          date: '2026-08-02',
          rooms: [{
            no: '1',
            roomNumber: '103',
            disinfectionTime: '',
            entryTime: '',
            exitTime: '',
            pillowcase: 0,
            bedSheet: 0,
            duvetCover: 0,
            largeTowel: 0,
            mediumTowel: 0,
            footCloth: 0,
            blanket: 0,
            audited: false,
            cleaningType: 'vacant',
          }],
        }),
      );
      assert.equal(updated.status, 200);
      assert.equal(updated.json.operation, 'updated');
      assert.equal(updated.json.value.id, createdId);
      assert.equal(updated.json.value.housekeeperName, '更新後房務員');
      assert.equal(updated.json.value.totalBonus, 0);

      const completed = await request(
        `${launcher.baseUrl}/housekeeping/api/records/${encodeURIComponent(createdId)}/status`,
        jsonInit('PATCH', { status: 'confirmed' }),
      );
      assert.equal(completed.status, 200);
      assert.equal(completed.json.operation, 'status_updated');
      assert.equal(completed.json.value.status, 'confirmed');

      const deleted = await request(
        `${launcher.baseUrl}/housekeeping/api/records/${encodeURIComponent(createdId)}`,
        { method: 'DELETE' },
      );
      assert.equal(deleted.status, 200);
      assert.equal(deleted.json.operation, 'deleted');
      assert.deepEqual(deleted.json.value, { recordId: createdId });

      const afterDelete = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
      );
      assert.deepEqual(
        afterDelete.json.records.map((record: { id: string }) => record.id),
        ['imported-housekeeping-record'],
      );
    } finally {
      await launcher.stop();
    }
  });

  test('uses trusted household context for reads and mutations and ignores client household input', async () => {
    const directory = fs.mkdtempSync(path.join(runtimeRoot, 'isolation-'));
    const databaseFilePath = path.join(directory, 'housekeeping.sqlite');
    const clock = { now: () => 1_784_937_600_000 };
    const seedSurface = createHousekeepingUserSurface({
      databaseFilePath,
      resolveTrustedContext: trustedContextFor('household-b'),
      seedHouseholdId: 'household-b',
      clock,
    });
    const seedServer = await startSurfaceServer(seedSurface);
    try {
      const seeded = await request(
        `${seedServer.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: 'Household B',
          date: '2026-08-03',
          roomNumber: '201',
          cleaningType: 'checkout',
        }),
      );
      assert.equal(seeded.status, 200);
      assert.equal(seeded.json.value.housekeeperName, 'Household B');
    } finally {
      await seedServer.close();
    }

    const surface = createHousekeepingUserSurface({
      databaseFilePath,
      resolveTrustedContext: trustedContextFor('household-a'),
      seedHouseholdId: 'household-a',
      clock,
    });
    const server = await startSurfaceServer(surface);

    try {
      const settingsUrl = `${server.baseUrl}/housekeeping/api/settings`;
      const settingsBeforeSpoof = await request(settingsUrl);
      assert.equal(settingsBeforeSpoof.status, 200);
      assert.equal(settingsBeforeSpoof.json.settings.baseRate, 150);

      const spoofedSettingsUpdate = await request(
        settingsUrl,
        jsonInit('PATCH', { householdId: 'household-b', baseRate: 999 }),
      );
      assert.equal(spoofedSettingsUpdate.status, 400);
      assert.equal(spoofedSettingsUpdate.json.error.code, 'validation_error');
      const settingsAfterSpoof = await request(settingsUrl);
      assert.equal(settingsAfterSpoof.json.settings.baseRate, 150);

      const initial = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.equal(initial.status, 200);
      assert.deepEqual(initial.json.records.map((record: { id: string }) => record.id), [
        'imported-housekeeping-record',
      ]);

      const created = await request(
        `${server.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          householdId: 'household-b',
          housekeeperName: 'Household A',
          date: '2026-08-04',
          roomNumber: '102',
          cleaningType: 'checkout',
        }),
      );
      assert.equal(created.status, 200);
      assert.equal(created.json.ok, true);
      const createdId = created.json.value.id;
      assert.equal(typeof createdId, 'string');

      const crossHouseholdUpdate = await request(
        `${server.baseUrl}/housekeeping/api/records/household-b-record`,
        jsonInit('PATCH', { householdId: 'household-b', housekeeperName: 'Should not change' }),
      );
      assert.equal(crossHouseholdUpdate.status, 404);

      const crossHouseholdStatus = await request(
        `${server.baseUrl}/housekeeping/api/records/household-b-record/status`,
        jsonInit('PATCH', { householdId: 'household-b', status: 'audited' }),
      );
      assert.equal(crossHouseholdStatus.status, 404);

      const crossHouseholdDelete = await request(
        `${server.baseUrl}/housekeeping/api/records/household-b-record`,
        { method: 'DELETE' },
      );
      assert.equal(crossHouseholdDelete.status, 404);

      const visible = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.deepEqual(visible.json.records.map((record: { id: string }) => record.id), [
        'imported-housekeeping-record',
        createdId,
      ]);
      const visibleStats = await request(`${server.baseUrl}/housekeeping/api/stats`);
      assert.equal(visibleStats.json.stats.recordCount, 2);
      assert.equal(visibleStats.json.stats.totalBonus, 275);
    } finally {
      await server.close();
    }

    const reopened = new SqliteHousekeepingMigrationRepository(databaseFilePath);
    try {
      const householdA = readHousekeepingData(reopened, 'household-a');
      const householdB = readHousekeepingData(reopened, 'household-b');
      assert.equal(householdA.records.length, 2);
      assert.equal(householdA.records.some(record => record.housekeeperName === 'Household A'), true);
      assert.equal(householdB.records.length, 2);
      assert.equal(householdB.records.some(record => record.housekeeperName === 'Household B'), true);
    } finally {
      reopened.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
