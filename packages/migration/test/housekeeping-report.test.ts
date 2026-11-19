import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import {
  calculateHousekeepingMonthlyReport,
  createAccountingTrustedSessionResolver,
  createHousekeepingUserSurface,
  HOUSEKEEPING_REPORT_EXPORT_PATH,
  HOUSEKEEPING_USER_SURFACE_REPORTS_API_PATH,
  readHousekeepingData,
  SqliteHousekeepingMigrationRepository,
  type CommittedHousekeepingRecord,
  type HousekeepingRecordV2,
} from '../src/index.js';

const traceTestDirectory = (directory: string): string => {
  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    const stats = fs.statSync(directory);
    process.stderr.write(
      `FP2_TEST_TMP_DIR=${directory} MODE=${(stats.mode & 0o777).toString(8)} UID=${stats.uid}\n`,
    );
  }
  return directory;
};

const testRoot = traceTestDirectory(
  fs.mkdtempSync(path.join(tmpdir(), 'fp2-b062-housekeeping-report-')),
);

after(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

const room = (
  roomNumber: string,
  cleaningType: HousekeepingRecordV2['rooms'][number]['cleaningType'] = 'checkout',
): HousekeepingRecordV2['rooms'][number] => ({
  no: roomNumber,
  roomNumber,
  disinfectionTime: '09:10',
  entryTime: '09:15',
  exitTime: '09:45',
  pillowcase: 0,
  bedSheet: 0,
  duvetCover: 0,
  largeTowel: 0,
  mediumTowel: 0,
  footCloth: 0,
  blanket: 0,
  audited: false,
  cleaningType,
});

const committedRecord = (
  id: string,
  housekeeperName: string,
  date: string,
  totalBonus: number,
  rooms: readonly HousekeepingRecordV2['rooms'][number][],
  status: CommittedHousekeepingRecord['status'] = 'confirmed',
): CommittedHousekeepingRecord => ({
  householdId: 'synthetic-report-household',
  sourceSystem: 'family-platform',
  sourceVersion: 2,
  legacyId: id,
  idempotencyKey: `housekeeping-report-${id}`,
  housekeeperName,
  date,
  rooms: rooms.map(value => structuredClone(value)),
  totalBonus,
  status,
  createdAt: 1_784_937_600_000,
  migrationRunId: 'housekeeping-report-run',
  recordId: id,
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

interface HttpResult {
  readonly status: number;
  readonly contentType: string;
  readonly contentDisposition: string;
  readonly bodyText: string;
  readonly buffer: Buffer;
  readonly json: any;
}

async function request(url: string, init?: RequestInit): Promise<HttpResult> {
  const response = await fetch(url, init);
  const buffer = Buffer.from(await response.arrayBuffer());
  const bodyText = buffer.toString('utf8');
  let json: any = undefined;
  try {
    json = JSON.parse(bodyText);
  } catch {
    // Binary XLSX and HTML responses are intentionally returned as text/buffer.
  }
  return {
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    contentDisposition: response.headers.get('content-disposition') ?? '',
    bodyText,
    buffer,
    json,
  };
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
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

describe('Housekeeping monthly report', () => {
  test('filters canonical records, preserves legacy totals/order, and is deterministic', () => {
    const records = [
      committedRecord('late-july', '王小美', '2026-07-31', 250, [room('102')]),
      committedRecord('august', '八月房務員', '2026-08-01', 900, [room('103')]),
      committedRecord('early-july', '王小美', '2026-07-02', 300, [room('101'), room('102', 'stay')]),
      committedRecord('mid-july', '新房務員', '2026-07-20', 125, [room('104')], 'audited'),
    ];

    const report = calculateHousekeepingMonthlyReport(records, '2026-07');
    assert.equal(report.month, '2026-07');
    assert.equal(report.recordCount, 3);
    assert.equal(report.totalRooms, 4);
    assert.equal(report.totalBonus, 675);
    assert.equal(report.staffCount, 2);
    assert.deepEqual(report.records.map(record => record.id), [
      'early-july',
      'mid-july',
      'late-july',
    ]);
    assert.deepEqual(report.staffSummaries, [
      { housekeeperName: '王小美', roomCount: 3, totalBonus: 550 },
      { housekeeperName: '新房務員', roomCount: 1, totalBonus: 125 },
    ]);
    assert.deepEqual(report.records[0]?.rooms, [
      { roomNumber: '101', entryTime: '09:15', exitTime: '09:45' },
      { roomNumber: '102', entryTime: '09:15', exitTime: '09:45' },
    ]);

    const repeated = calculateHousekeepingMonthlyReport(structuredClone(records), '2026-07');
    assert.deepEqual(repeated, report);

    const empty = calculateHousekeepingMonthlyReport(records, '2026-09');
    assert.deepEqual(empty, {
      month: '2026-09',
      recordCount: 0,
      totalRooms: 0,
      totalBonus: 0,
      staffCount: 0,
      staffSummaries: [],
      records: [],
    });
  });

  test('exposes the trusted report page, API and XLSX without report writes', async () => {
    const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'http-')));
    const databaseFilePath = path.join(directory, 'housekeeping.sqlite');
    const householdId = 'household-report-http';
    const surface = createHousekeepingUserSurface({
      databaseFilePath,
      resolveTrustedContext: trustedContextFor(householdId),
      seedHouseholdId: householdId,
      clock: { now: () => 1_784_937_600_000 },
    });
    const server = await startSurfaceServer(surface);

    try {
      const rootPage = await request(`${server.baseUrl}/housekeeping`);
      assert.equal(rootPage.status, 200);
      assert.match(rootPage.bodyText, /href="\/housekeeping\/reports"/);

      const reportPage = await request(`${server.baseUrl}/housekeeping/reports?month=2026-07`);
      assert.equal(reportPage.status, 200);
      assert.match(reportPage.contentType, /text\/html/);
      assert.match(reportPage.bodyText, /data-testid="housekeeping-reports-page"/);
      assert.match(reportPage.bodyText, /data-testid="housekeeping-report-month"/);
      assert.match(reportPage.bodyText, /data-testid="housekeeping-report-export"/);
      assert.doesNotMatch(reportPage.bodyText, /Gemini|OCR|gemini|ocr/);

      const settingsUrl = `${server.baseUrl}/housekeeping/api/settings`;
      const settings = await request(settingsUrl);
      const settingsUpdate = await request(settingsUrl, jsonInit('PATCH', {
        roomBonusConfigs: [{
          ...settings.json.settings.roomBonusConfigs[0],
          checkout: 1700,
        }],
      }));
      assert.equal(settingsUpdate.status, 200);

      const recordsUrl = `${server.baseUrl}/housekeeping/api/records`;
      const early = await request(recordsUrl, jsonInit('POST', {
        housekeeperName: '報表房務員 A',
        date: '2026-07-02',
        rooms: [room('101')],
      }));
      assert.equal(early.status, 200);
      assert.equal(early.json.value.totalBonus, 200);
      const late = await request(recordsUrl, jsonInit('POST', {
        housekeeperName: '報表房務員 B',
        date: '2026-07-31',
        rooms: [room('102')],
      }));
      assert.equal(late.status, 200);
      assert.equal(late.json.value.totalBonus, 0);

      const runsBefore = (() => {
        const repository = new SqliteHousekeepingMigrationRepository(databaseFilePath);
        try {
          return readHousekeepingData(repository, householdId).migrationRuns;
        } finally {
          repository.close();
        }
      })();
      const recordsBefore = await request(recordsUrl);
      const settingsBefore = await request(settingsUrl);

      const report = await request(
        `${server.baseUrl}${HOUSEKEEPING_USER_SURFACE_REPORTS_API_PATH}?month=2026-07`,
      );
      assert.equal(report.status, 200);
      assert.equal(report.json.report.month, '2026-07');
      assert.equal(report.json.report.recordCount, 3);
      assert.equal(report.json.report.totalRooms, 3);
      assert.equal(report.json.report.totalBonus, 475);
      assert.equal(report.json.report.staffCount, 3);
      assert.deepEqual(report.json.report.records.map((record: { date: string }) => record.date), [
        '2026-07-02',
        '2026-07-20',
        '2026-07-31',
      ]);
      assert.deepEqual(report.json.report.staffSummaries, [
        { housekeeperName: '報表房務員 A', roomCount: 1, totalBonus: 200 },
        { housekeeperName: '王小美', roomCount: 1, totalBonus: 275 },
        { housekeeperName: '報表房務員 B', roomCount: 1, totalBonus: 0 },
      ]);

      const empty = await request(
        `${server.baseUrl}${HOUSEKEEPING_USER_SURFACE_REPORTS_API_PATH}?month=2026-09`,
      );
      assert.equal(empty.status, 200);
      assert.equal(empty.json.report.recordCount, 0);
      assert.deepEqual(empty.json.report.staffSummaries, []);
      const invalidMonth = await request(
        `${server.baseUrl}${HOUSEKEEPING_USER_SURFACE_REPORTS_API_PATH}?month=not-a-month`,
      );
      assert.equal(invalidMonth.status, 400);
      assert.equal(invalidMonth.json.error.code, 'validation_error');

      const exported = await request(
        `${server.baseUrl}${HOUSEKEEPING_REPORT_EXPORT_PATH}?month=2026-07`,
      );
      assert.equal(exported.status, 200);
      assert.match(exported.contentType, /application\/vnd.openxmlformats-officedocument.spreadsheetml.sheet/);
      assert.match(exported.contentDisposition, /Housekeeping_Report_2026-07\.xlsx/);
      const workbook = XLSX.read(exported.buffer, { type: 'buffer' });
      assert.deepEqual(workbook.SheetNames, ['房務報表']);
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets['房務報表']!, { header: 1 }) as unknown[][];
      assert.deepEqual(rows[0], ['日期', '房務員', '房號', '進入時間', '離開時間', '獎金', '狀態']);
      assert.equal(rows.length, 4);
      assert.deepEqual(rows[1], ['2026-07-02', '報表房務員 A', '101', '09:15', '09:45', 100, '未審核']);

      const recordsAfter = await request(recordsUrl);
      const settingsAfter = await request(settingsUrl);
      const runsAfter = (() => {
        const repository = new SqliteHousekeepingMigrationRepository(databaseFilePath);
        try {
          return readHousekeepingData(repository, householdId).migrationRuns;
        } finally {
          repository.close();
        }
      })();
      assert.deepEqual(recordsAfter.json.records, recordsBefore.json.records);
      assert.deepEqual(settingsAfter.json.settings, settingsBefore.json.settings);
      assert.deepEqual(runsAfter, runsBefore);
    } finally {
      await server.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
