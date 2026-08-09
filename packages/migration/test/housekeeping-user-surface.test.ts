import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { startAccountingOutcomeLabDemoLauncher } from '../src/index.js';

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
      assert.match(page.bodyText, /No Housekeeping records yet/);

      const initial = await request(launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`);
      assert.equal(initial.status, 200);
      assert.equal(initial.json.ok, true);
      assert.equal(initial.json.records.length, 1);
      assert.equal(initial.json.records[0].id, 'imported-housekeeping-record');
      assert.equal(initial.json.records[0].housekeeperName, '王小美');
      assert.equal(Object.hasOwn(initial.json.records[0], 'migrationRunId'), false);
      assert.equal(Object.hasOwn(initial.json.records[0], 'idempotencyKey'), false);

      const invalid = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: '',
          date: '2026-08-01',
          roomNumber: '102',
          cleaningType: 'checkout',
          totalBonus: 150,
        }),
      );
      assert.equal(invalid.status, 400);
      assert.equal(invalid.json.error.code, 'validation_error');
      assert.match(invalid.json.error.message, /housekeeperName/);

      const created = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: '新房務員',
          date: '2026-08-01',
          roomNumber: '102',
          cleaningType: 'checkout',
          totalBonus: 150,
        }),
      );
      assert.equal(created.status, 200);
      assert.equal(created.json.ok, true);
      assert.equal(created.json.operation, 'created');
      const createdId = created.json.value.id;
      assert.equal(created.json.value.housekeeperName, '新房務員');
      assert.equal(Object.hasOwn(created.json.value, 'migrationRunId'), false);
      assert.equal(typeof createdId, 'string');

      const afterCreate = await request(
        launcher.housekeepingApiUrl ?? `${launcher.baseUrl}/housekeeping/api/records`,
      );
      assert.deepEqual(
        afterCreate.json.records.map((record: { id: string }) => record.id),
        ['imported-housekeeping-record', createdId],
      );

      const updated = await request(
        `${launcher.baseUrl}/housekeeping/api/records/${encodeURIComponent(createdId)}`,
        jsonInit('PATCH', {
          housekeeperName: '更新後房務員',
          date: '2026-08-02',
          totalBonus: 225,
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
});
