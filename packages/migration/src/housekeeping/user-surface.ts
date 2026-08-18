import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { AccountingHttpHeaderValue, Clock } from '@family-platform/domain';
import type {
  AccountingHttpRequestInfo,
  AccountingTrustedContextResolver,
} from '../accounting/node-http-server.js';
import {
  commitHousekeepingMigration,
} from './commit.js';
import { previewHousekeepingBackup } from './preview.js';
import { readHousekeepingData } from './read.js';
import {
  SqliteHousekeepingMigrationRepository,
  type HousekeepingMigrationRepository,
} from './repository.js';
import {
  createHousekeepingCommandService,
  type CreateHousekeepingRecordInput,
  type HousekeepingCommandResult,
  type HousekeepingCommandService,
  type UpdateHousekeepingRecordChanges,
} from './service.js';
import {
  calculateHousekeepingBonus,
  type HousekeepingBonusCalculation,
} from './calculation.js';
import {
  calculateHousekeepingMonthlyReport,
  normalizeHousekeepingReportMonth,
  parseHousekeepingReportMonth,
  type HousekeepingMonthlyReport,
} from './report.js';
import {
  createHousekeepingReportXlsxBuffer,
  HOUSEKEEPING_REPORT_EXPORT_CONTENT_TYPE,
  HOUSEKEEPING_REPORT_EXPORT_FILENAME_PREFIX,
} from './xlsx-export.js';
import {
  HOUSEKEEPING_OCR_API_PATH,
  normalizeHousekeepingOcrCandidate,
  parseHousekeepingOcrRequest,
  type HousekeepingOcrProvider,
} from './ocr.js';
import {
  resolveHousekeepingOcrProvider,
  type HousekeepingOcrServerConfiguration,
} from './ocr-provider-composition.js';
import type {
  HousekeepingBackupEnvelopeV2,
  HousekeepingCleaningType,
  HousekeepingDailySummaryV2,
  HousekeepingRecordStatus,
  HousekeepingRoomDetailV2,
  HousekeepingSettingsV2,
} from '../family-platform-v2/housekeeping.js';
import type {
  CommittedHousekeepingRecord,
  CommittedHousekeepingSettings,
} from './types.js';
import type { UpdateHousekeepingSettingsChanges } from './service.js';

export const HOUSEKEEPING_USER_SURFACE_PATH = '/housekeeping';
export const HOUSEKEEPING_DAILY_STATS_PATH = '/housekeeping/stats';
export const HOUSEKEEPING_REPORTS_PATH = '/housekeeping/reports';
export const HOUSEKEEPING_USER_SURFACE_API_PATH = '/housekeeping/api/records';
export const HOUSEKEEPING_USER_SURFACE_SETTINGS_API_PATH = '/housekeeping/api/settings';
export const HOUSEKEEPING_USER_SURFACE_STATS_API_PATH = '/housekeeping/api/stats';
export const HOUSEKEEPING_USER_SURFACE_REPORTS_API_PATH = '/housekeeping/api/reports';
export const HOUSEKEEPING_REPORT_EXPORT_PATH = `${HOUSEKEEPING_REPORTS_PATH}/export.xlsx`;

const DEFAULT_DATABASE_FILE_PATH = path.join(
  process.cwd(),
  '.runtime',
  'fp2-b031-housekeeping',
  'housekeeping.sqlite',
);
const MAX_JSON_BODY_BYTES = 256 * 1024;

const defaultRoom = (roomNumber: string, audited: boolean): HousekeepingRoomDetailV2 => ({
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
  cleaningType: 'checkout',
});

const DEFAULT_HOUSEKEEPING_BACKUP: HousekeepingBackupEnvelopeV2 = {
  format: 'family-platform-local-backup',
  version: 2,
  createdAt: 1_784_764_800_000,
  includedDomains: ['accounting', 'gallery', 'housekeeping'],
  domains: {
    housekeeping: {
      records: [{
        id: 'imported-housekeeping-record',
        housekeeperName: '王小美',
        date: '2026-07-20',
        rooms: [defaultRoom('101', true)],
        totalBonus: 275,
        status: 'confirmed',
        imageUrl: 'blob:http://localhost/session-only-image',
        dailySummary: {
          checkout: 1,
          stay: 0,
          simple_stay: 0,
          maintenance: 0,
          notes: 'Imported Housekeeping record',
        },
        createdAt: 1_784_764_800_200,
        updatedAt: '2026-07-20T10:00:00.000Z',
      }],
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
      },
    },
  },
};

interface PublicHousekeepingRecord {
  readonly id: string;
  readonly housekeeperName: string;
  readonly date: string;
  readonly rooms: readonly HousekeepingRoomDetailV2[];
  readonly totalBonus: number;
  readonly calculation?: HousekeepingBonusCalculation;
  readonly status: HousekeepingRecordStatus;
  readonly dailySummary?: CommittedHousekeepingRecord['dailySummary'];
}

interface PublicHousekeepingRoomBreakdown {
  readonly cleaningType: HousekeepingCleaningType;
  readonly count: number;
  readonly currentSettingsAmount: number;
}

interface PublicHousekeepingStats {
  readonly date?: string;
  readonly recordCount: number;
  readonly totalRooms: number;
  /** Backward-compatible alias for the persisted historical total. */
  readonly totalBonus: number;
  readonly historicalSettledBonus: number;
  /** Backward-compatible alias for the current-settings estimate. */
  readonly calculatedBonus: number;
  readonly currentSettingsEstimate: number;
  readonly standardDeduction: number;
  readonly statusCounts: Record<HousekeepingRecordStatus, number>;
  readonly roomBreakdown: readonly PublicHousekeepingRoomBreakdown[];
  readonly records: readonly PublicHousekeepingRecord[];
}

const HOUSEKEEPING_CLEANING_TYPES: readonly HousekeepingCleaningType[] = [
  'checkout',
  'vacant',
  'stay',
  'stay_deep',
  'stay_bedding',
  'public',
  'simple_stay',
  'maintenance',
];

export interface HousekeepingUserSurfaceOptions {
  readonly databaseFilePath?: string | undefined;
  readonly resolveTrustedContext: AccountingTrustedContextResolver;
  readonly seedHouseholdId?: string | undefined;
  readonly clock?: Clock | undefined;
  /** Explicit fallback used when server configuration does not select a provider. */
  readonly ocrProvider?: HousekeepingOcrProvider | undefined;
  /** Supplied only by server composition; never populated from a browser request. */
  readonly ocrServerConfig?: HousekeepingOcrServerConfiguration | undefined;
}

export type HousekeepingOcrAvailability = 'available' | 'unavailable';

export interface HousekeepingUserSurface {
  readonly pageHtml: string;
  readonly ocrAvailability: HousekeepingOcrAvailability;
  handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
  close(): void;
}

class HousekeepingRequestError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'HousekeepingRequestError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const asString = (value: unknown): string => typeof value === 'string' ? value : '';

const asNumber = (value: unknown): number => typeof value === 'number' ? value : Number.NaN;

const publicRecord = (
  record: CommittedHousekeepingRecord,
  settings?: HousekeepingSettingsV2,
): PublicHousekeepingRecord => ({
  id: record.recordId,
  housekeeperName: record.housekeeperName,
  date: record.date,
  rooms: structuredClone(record.rooms),
  totalBonus: record.totalBonus,
  ...(settings === undefined ? {} : {
    calculation: calculateHousekeepingBonus({ record, settings }),
  }),
  status: record.status,
  ...(record.dailySummary === undefined ? {} : {
    dailySummary: structuredClone(record.dailySummary),
  }),
});

const publicSettings = (settings: CommittedHousekeepingSettings): HousekeepingSettingsV2 => ({
  baseRate: settings.baseRate,
  bonusPerRoom: settings.bonusPerRoom,
  defaultRates: structuredClone(settings.defaultRates),
  roomBonusConfigs: structuredClone(settings.roomBonusConfigs),
  roomTypes: structuredClone(settings.roomTypes),
  roomMapping: structuredClone(settings.roomMapping),
  standardCheckoutCount: settings.standardCheckoutCount,
});

const publicStats = (
  records: readonly CommittedHousekeepingRecord[],
  settings: HousekeepingSettingsV2 | undefined,
  date: string | undefined,
): PublicHousekeepingStats => {
  const relevantRecords = date === undefined
    ? records
    : records.filter(record => record.date === date);
  const historicalSettledBonus = relevantRecords.reduce((sum, record) => sum + record.totalBonus, 0);
  const totalRooms = relevantRecords.reduce((sum, record) => sum + record.rooms.length, 0);
  const statusCounts: Record<HousekeepingRecordStatus, number> = {
    pending: 0,
    confirmed: 0,
    audited: 0,
  };
  const roomBreakdown = new Map<HousekeepingCleaningType, PublicHousekeepingRoomBreakdown>(
    HOUSEKEEPING_CLEANING_TYPES.map(cleaningType => [cleaningType, {
      cleaningType,
      count: 0,
      currentSettingsAmount: 0,
    }]),
  );
  const calculations = settings === undefined
    ? []
    : relevantRecords.map(record => calculateHousekeepingBonus({ record, settings }));
  const grossBonus = calculations.reduce((sum, calculation) => sum + calculation.grossBonus, 0);
  const standardDeduction = calculations[0]?.standardDeduction ?? 0;
  relevantRecords.forEach((record, recordIndex) => {
    statusCounts[record.status] += 1;
    record.rooms.forEach((room, roomIndex) => {
      const current = roomBreakdown.get(room.cleaningType) ?? {
        cleaningType: room.cleaningType,
        count: 0,
        currentSettingsAmount: 0,
      };
      roomBreakdown.set(room.cleaningType, {
        cleaningType: current.cleaningType,
        count: current.count + 1,
        currentSettingsAmount: current.currentSettingsAmount
          + (calculations[recordIndex]?.rooms[roomIndex]?.amount ?? 0),
      });
    });
  });
  const currentSettingsEstimate = settings === undefined
    ? 0
    : Math.max(0, grossBonus - standardDeduction);
  return {
    ...(date === undefined ? {} : { date }),
    recordCount: relevantRecords.length,
    totalRooms,
    totalBonus: historicalSettledBonus,
    historicalSettledBonus,
    calculatedBonus: currentSettingsEstimate,
    currentSettingsEstimate,
    standardDeduction,
    statusCounts,
    roomBreakdown: [...roomBreakdown.values()],
    records: relevantRecords.map(record => publicRecord(record, settings)),
  };
};

const isCommittedSettings = (value: unknown): value is CommittedHousekeepingSettings => (
  isRecord(value)
  && typeof value.householdId === 'string'
  && typeof value.migrationRunId === 'string'
  && typeof value.baseRate === 'number'
  && Array.isArray(value.roomTypes)
  && isRecord(value.roomMapping)
);

const sendJson = (res: http.ServerResponse, statusCode: number, payload: unknown): void => {
  if (res.headersSent || !res.writable) return;
  const bodyText = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(bodyText, 'utf8'),
  });
  res.end(bodyText);
};

const sendHtml = (res: http.ServerResponse, bodyText: string): void => {
  if (res.headersSent || !res.writable) return;
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(bodyText, 'utf8'),
  });
  res.end(bodyText);
};

const sendXlsx = (
  res: http.ServerResponse,
  body: Buffer,
  month: string,
): void => {
  if (res.headersSent || !res.writable) return;
  const filename = `${HOUSEKEEPING_REPORT_EXPORT_FILENAME_PREFIX}${month}.xlsx`;
  res.writeHead(200, {
    'Content-Type': HOUSEKEEPING_REPORT_EXPORT_CONTENT_TYPE,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'Content-Length': body.byteLength,
  });
  res.end(body);
};

const sendNotFound = (res: http.ServerResponse): void => {
  sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'Housekeeping route not found.' } });
};

const sendMethodNotAllowed = (res: http.ServerResponse, allow: string): void => {
  res.setHeader('Allow', allow);
  sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed.' } });
};

const readRequestBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> => {
  const declaredLength = req.headers['content-length'];
  if (typeof declaredLength === 'string') {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_JSON_BODY_BYTES) {
      return Promise.reject(new HousekeepingRequestError(
        413,
        'payload_too_large',
        'The Housekeeping request is too large.',
      ));
    }
  }

  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const rejectOnce = (error: Error): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        rejectOnce(new HousekeepingRequestError(
          413,
          'payload_too_large',
          'The Housekeeping request is too large.',
        ));
        return;
      }
      chunks.push(chunk);
    });
    req.on('aborted', () => rejectOnce(new HousekeepingRequestError(
      400,
      'invalid_request',
      'The Housekeeping request was interrupted.',
    )));
    req.on('error', () => rejectOnce(new HousekeepingRequestError(
      400,
      'invalid_request',
      'The Housekeeping request could not be read.',
    )));
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const bodyText = Buffer.concat(chunks).toString('utf8');
      if (bodyText.trim().length === 0) {
        reject(new HousekeepingRequestError(400, 'invalid_request', 'A JSON request body is required.'));
        return;
      }
      try {
        const parsed: unknown = JSON.parse(bodyText);
        if (!isRecord(parsed)) throw new Error('not an object');
        resolve(parsed);
      } catch {
        reject(new HousekeepingRequestError(
          400,
          'invalid_request',
          'The Housekeeping request body must be a JSON object.',
        ));
      }
    });
  });
};

const reconstructHeaders = (
  rawHeaders: readonly string[],
): Record<string, AccountingHttpHeaderValue> => {
  const result: Record<string, AccountingHttpHeaderValue> = {};

  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    const name = rawHeaders[index];
    const value = rawHeaders[index + 1];
    if (name === undefined || value === undefined) continue;

    const existing = result[name];
    if (existing === undefined) {
      result[name] = value;
    } else if (typeof existing === 'string') {
      result[name] = [existing, value];
    } else {
      result[name] = [...existing, value];
    }
  }

  return result;
};

const requestInfoFrom = (req: http.IncomingMessage): AccountingHttpRequestInfo => ({
  method: req.method ?? '',
  path: req.url ?? '',
  headers: reconstructHeaders(req.rawHeaders),
});

const roomFromBody = (body: Record<string, unknown>): HousekeepingRoomDetailV2 => ({
  no: '1',
  roomNumber: asString(body.roomNumber),
  disinfectionTime: asString(body.disinfectionTime),
  entryTime: asString(body.entryTime),
  exitTime: asString(body.exitTime),
  pillowcase: asNumber(body.pillowcase ?? 0),
  bedSheet: asNumber(body.bedSheet ?? 0),
  duvetCover: asNumber(body.duvetCover ?? 0),
  largeTowel: asNumber(body.largeTowel ?? 0),
  mediumTowel: asNumber(body.mediumTowel ?? 0),
  footCloth: asNumber(body.footCloth ?? 0),
  blanket: asNumber(body.blanket ?? 0),
  audited: typeof body.audited === 'boolean' ? body.audited : false,
  cleaningType: (typeof body.cleaningType === 'string'
    ? body.cleaningType
    : 'checkout') as HousekeepingCleaningType,
});

const roomsFromBody = (body: Record<string, unknown>): readonly HousekeepingRoomDetailV2[] => (
  Array.isArray(body.rooms)
    ? body.rooms as readonly HousekeepingRoomDetailV2[]
    : [roomFromBody(body)]
);

const createInputFromBody = (
  householdId: string,
  body: Record<string, unknown>,
): CreateHousekeepingRecordInput => ({
  householdId,
  housekeeperName: asString(body.housekeeperName),
  date: asString(body.date),
  rooms: roomsFromBody(body),
  ...(body.dailySummary === undefined ? {} : {
    dailySummary: body.dailySummary as HousekeepingDailySummaryV2,
  }),
});

const changesFromBody = (body: Record<string, unknown>): UpdateHousekeepingRecordChanges => {
  const changes: {
    housekeeperName?: string;
    date?: string;
    rooms?: readonly HousekeepingRoomDetailV2[];
  } = {};
  if (Object.hasOwn(body, 'housekeeperName')) changes.housekeeperName = asString(body.housekeeperName);
  if (Object.hasOwn(body, 'date')) changes.date = asString(body.date);
  if (Object.hasOwn(body, 'rooms')) changes.rooms = roomsFromBody(body);
  return changes;
};

const rejectClientSuppliedTotalBonus = (body: Record<string, unknown>): void => {
  if (Object.hasOwn(body, 'totalBonus')) {
    throw new HousekeepingRequestError(
      400,
      'validation_error',
      'totalBonus is calculated from Housekeeping rooms and settings and cannot be supplied by the caller.',
    );
  }
};

const settingsChangesFromBody = (
  body: Record<string, unknown>,
): UpdateHousekeepingSettingsChanges => structuredClone(body) as UpdateHousekeepingSettingsChanges;

const sendCommandResult = <T>(
  res: http.ServerResponse,
  result: HousekeepingCommandResult<T>,
): void => {
  if (result.status === 'success') {
    const value = isRecord(result.value) && typeof result.value.recordId === 'string'
      && typeof result.value.householdId === 'string'
      ? publicRecord(result.value as unknown as CommittedHousekeepingRecord)
      : isCommittedSettings(result.value)
        ? publicSettings(result.value)
        : result.value;
    sendJson(res, 200, { ok: true, operation: result.operation, value });
    return;
  }
  if (result.status === 'invalid') {
    sendJson(res, 400, {
      ok: false,
      error: {
        code: 'validation_error',
        message: result.issues.join(' '),
        issues: result.issues,
      },
    });
    return;
  }
  if (result.status === 'not_found') {
    sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'Housekeeping record not found.' } });
    return;
  }
  if (result.status === 'conflict') {
    sendJson(res, 409, { ok: false, error: { code: 'conflict', message: result.message } });
    return;
  }
  sendJson(res, 500, { ok: false, error: { code: 'operation_failed', message: result.message } });
};

const recordIdFromPath = (pathname: string, suffix: string): string | undefined => {
  if (!pathname.startsWith(HOUSEKEEPING_USER_SURFACE_API_PATH + '/')) return undefined;
  const raw = pathname.slice((HOUSEKEEPING_USER_SURFACE_API_PATH + '/').length);
  if (!raw.endsWith(suffix)) return undefined;
  const value = raw.slice(0, raw.length - suffix.length);
  if (value.length === 0 || value.includes('/')) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};

const seedHousekeepingRepository = (
  repository: HousekeepingMigrationRepository,
  householdId: string,
  clock: Clock,
): void => {
  if (repository.listRuns(householdId).length > 0 || repository.listActiveRecords(householdId).length > 0) {
    return;
  }
  const preview = previewHousekeepingBackup(DEFAULT_HOUSEKEEPING_BACKUP, householdId);
  const result = commitHousekeepingMigration({ preview, repository, clock });
  if (result.status === 'blocked') {
    throw new Error('The default Housekeeping record could not be validated.');
  }
  if (result.status === 'failed') {
    throw new Error('The default Housekeeping record could not be persisted.');
  }
};

const renderHousekeepingHtml = (
  ocrAvailability: HousekeepingOcrAvailability = 'available',
): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Housekeeping | Family Platform</title>
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
    * { box-sizing: border-box; }
    body { margin: 0; }
    main { width: min(1120px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; }
    h1, h2, p { margin-top: 0; }
    h1 { margin-bottom: 8px; font-size: clamp(1.75rem, 4vw, 2.5rem); }
    h2 { margin-bottom: 16px; font-size: 1.2rem; }
    .lede { max-width: 720px; color: #52606d; margin-bottom: 24px; }
    .app-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
    .home-link { color: #18556a; font-weight: 750; text-decoration: none; white-space: nowrap; }
    .home-link:hover, .home-link:focus-visible { text-decoration: underline; }
    .panel { background: #fff; border: 1px solid #d7e0e5; border-radius: 16px; box-shadow: 0 8px 24px rgb(28 48 64 / 6%); padding: 22px; margin-top: 18px; }
    .form-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; align-items: end; }
    .settings-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; align-items: end; }
    .settings-table { width: 100%; border-collapse: collapse; margin-top: 16px; }
    #default-rates-list, #room-types-list { position: relative; max-width: 100%; overflow-x: auto; }
    .settings-table th, .settings-table td { padding: 9px 8px; border-bottom: 1px solid #e3eaee; text-align: left; vertical-align: middle; }
    .settings-table th { color: #52606d; font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; }
    .settings-table input, .settings-table select { min-height: 36px; padding: 6px 8px; }
    .settings-table .compact-number { min-width: 82px; }
    .settings-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; margin-top: 18px; }
    .settings-note { color: #52606d; font-size: .88rem; margin-bottom: 12px; }
    .ocr-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; margin-top: 14px; }
    .ocr-actions label { flex: 1 1 280px; }
    .ocr-help { color: #52606d; font-size: .9rem; line-height: 1.55; }
    .ocr-preview { margin-top: 18px; padding-top: 18px; border-top: 1px solid #e3eaee; }
    .ocr-room-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 14px; }
    .ocr-room { border: 1px solid #d7e0e5; border-radius: 12px; padding: 14px; background: #fbfdfd; }
    .ocr-room h4 { margin: 0 0 12px; }
    .ocr-room-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
    .ocr-room-fields label { font-size: .78rem; }
    label { display: grid; gap: 7px; color: #364152; font-size: .9rem; font-weight: 650; }
    input, select, button { font: inherit; }
    input, select { width: 100%; min-height: 42px; border: 1px solid #b8c7d1; border-radius: 9px; padding: 8px 10px; background: #fff; color: #17202a; }
    input:focus, select:focus, button:focus-visible { outline: 3px solid #9ed8e5; outline-offset: 2px; }
    button { min-height: 42px; border: 0; border-radius: 9px; padding: 8px 14px; background: #126782; color: #fff; cursor: pointer; font-weight: 700; }
    button.secondary { background: #e9f1f4; color: #18556a; }
    button.danger { background: #a33a42; }
    button:disabled { cursor: wait; opacity: .62; }
    .required { color: #a33a42; }
    .feedback { border-color: #8bc7a0; background: #f1fbf4; color: #1b5e31; }
    .feedback.error { border-color: #e2a1a6; background: #fff4f4; color: #8a2730; }
    .record-list { display: grid; gap: 16px; }
    .record-card { border: 1px solid #d7e0e5; border-radius: 13px; padding: 18px; background: #fbfdfd; }
    .record-header { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; margin-bottom: 14px; }
    .record-header h3 { margin: 0 0 5px; font-size: 1.08rem; }
    .record-meta, .room-meta { color: #52606d; font-size: .9rem; }
    .status { display: inline-flex; border-radius: 999px; padding: 5px 10px; background: #e9f1f4; color: #18556a; font-size: .82rem; font-weight: 750; white-space: nowrap; }
    .record-form { display: grid; grid-template-columns: 1.1fr 1fr 1fr .8fr auto; gap: 12px; align-items: end; }
    .record-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
    .room-summary { margin: 0; padding: 12px; border-radius: 9px; background: #f0f5f6; }
    .calculation-summary { margin: 12px 0 0; padding: 10px 12px; border-radius: 9px; background: #eef8f1; color: #1b5e31; }
    .state { color: #52606d; padding: 22px 0 6px; }
    .state.error { color: #8a2730; }
    .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    @media (max-width: 850px) { .form-grid, .settings-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .record-form { grid-template-columns: repeat(2, minmax(0, 1fr)); } .record-form button { grid-column: span 2; } }
    @media (max-width: 560px) { main { width: min(100% - 20px, 1120px); padding-top: 20px; } .panel { padding: 16px; border-radius: 12px; } .form-grid, .settings-grid, .record-form, .ocr-room-grid, .ocr-room-fields { grid-template-columns: 1fr; } .record-form button { grid-column: auto; } .record-header, .app-header { display: grid; } }
  </style>
</head>
<body>
  <main id="app">
    <header class="app-header">
      <div>
        <h1>Housekeeping</h1>
        <p class="lede">Manage canonical Housekeeping records. Changes are saved through the Family Platform domain service and reloaded from the persisted read model.</p>
      </div>
      <div class="record-actions"><a class="home-link" href="${HOUSEKEEPING_REPORTS_PATH}">Open Monthly Reports</a><a class="home-link" href="/">← Family Platform Home</a></div>
    </header>

    <div id="feedback" class="panel feedback" role="status" aria-live="polite" hidden></div>

    <section class="panel" aria-labelledby="settings-title">
      <div class="record-header"><div><h2 id="settings-title">Housekeeping settings</h2><p class="settings-note">Edit the legacy-confirmed rate and room configuration values for the trusted household.</p></div><button id="settings-reload-button" class="secondary" type="button">Reload settings</button></div>
      <div id="settings-state" class="state">Loading Housekeeping settings…</div>
      <form id="settings-form" hidden>
        <div class="settings-grid">
          <label>Base rate <span class="required">*</span><input id="settings-base-rate" name="baseRate" type="number" min="0" step="0.01" required inputmode="decimal"></label>
          <label>Bonus per room <input id="settings-bonus-per-room" type="number" readonly inputmode="decimal"></label>
          <label>Standard checkout count <span class="required">*</span><input id="settings-standard-checkout-count" name="standardCheckoutCount" type="number" min="0" step="1" required inputmode="numeric"></label>
        </div>
        <p class="settings-note">The calculated result uses the legacy room-specific rate first, then the matching default rate, followed by the standard-checkout deduction.</p>
        <h3>Default rates <span class="required">*</span></h3>
        <div id="default-rates-list"></div>
        <h3>Room-specific rates</h3>
        <div id="room-bonus-configs-state" class="state">Loading room-specific rates…</div>
        <div id="room-bonus-configs-list"></div>
        <div class="settings-actions"><button id="add-room-bonus-config-button" class="secondary" type="button">Add room-specific rate</button></div>
        <h3>Room types</h3>
        <div id="room-types-state" class="state">Loading room types…</div>
        <div id="room-types-list"></div>
        <h3>Room mapping</h3>
        <div id="room-mapping-state" class="state">Loading room mappings…</div>
        <div id="room-mapping-list"></div>
        <div class="settings-actions"><button id="add-room-mapping-button" class="secondary" type="button">Add room mapping</button><button id="settings-save-button" type="submit">Save settings</button></div>
      </form>
    </section>

    <section class="panel" aria-labelledby="create-title">
      <h2 id="create-title">Add a record</h2>
      <form id="create-form" class="form-grid">
        <label>Housekeeper <span class="required">*</span><input name="housekeeperName" required autocomplete="name"></label>
        <label>Date <span class="required">*</span><input name="date" type="date" required></label>
        <label>Room number <span class="required">*</span><input name="roomNumber" required inputmode="numeric"></label>
        <label>Cleaning type <select name="cleaningType">
          <option value="checkout">Checkout</option>
          <option value="vacant">Vacant</option>
          <option value="stay">Stay</option>
          <option value="stay_deep">Stay deep</option>
          <option value="stay_bedding">Stay bedding</option>
          <option value="public">Public</option>
          <option value="simple_stay">Simple stay</option>
          <option value="maintenance">Maintenance</option>
        </select></label>
        <button type="submit">Create record</button>
      </form>
    </section>

    <section class="panel" aria-labelledby="ocr-title" data-testid="housekeeping-ocr" data-ocr-availability="${ocrAvailability}">
      <div class="record-header"><div><h2 id="ocr-title">OCR preview</h2><p class="ocr-help">Choose a local JPEG or PNG. OCR runs through the local server boundary and returns a preview; nothing is saved until you explicitly confirm.</p></div></div>
      <form id="ocr-form">
        <div class="ocr-actions">
          <label>Housekeeping image<input id="ocr-file" type="file" accept="image/jpeg,image/png"></label>
          <button id="ocr-submit-button" type="submit"${ocrAvailability === 'unavailable' ? ' disabled aria-disabled="true"' : ''}>Preview OCR</button>
        </div>
      </form>
      <div id="ocr-state" class="state" role="status" aria-live="polite">${ocrAvailability === 'unavailable' ? 'OCR unavailable — manual Housekeeping entry is still available.' : 'No OCR image selected.'}</div>
      <div id="ocr-preview" class="ocr-preview" data-testid="housekeeping-ocr-preview" hidden>
        <h3>Review extracted fields</h3>
        <form id="ocr-preview-form">
          <div class="form-grid">
            <label>Housekeeper<input id="ocr-housekeeper-name" required></label>
            <label>Date<input id="ocr-date" type="date" required></label>
          </div>
          <h4>Daily summary</h4>
          <div id="ocr-summary-fields" class="form-grid"></div>
          <h4>Rooms</h4>
          <div id="ocr-room-list" class="ocr-room-grid"></div>
          <div class="ocr-actions"><button id="ocr-cancel-button" class="secondary" type="button">Cancel preview</button><button id="ocr-confirm-button" type="submit">Confirm and save record</button></div>
        </form>
      </div>
    </section>

    <section class="panel" aria-labelledby="stats-title">
      <div class="record-header"><div><h2 id="stats-title">Daily result</h2><p class="record-meta">Historical totals use persisted record snapshots; the estimate reuses current canonical settings.</p></div><div class="record-actions"><a class="home-link" href="/housekeeping/stats">Open Daily Stats report</a><button id="stats-reload-button" class="secondary" type="button">Refresh result</button></div></div>
      <div class="form-grid"><label>Date <input id="stats-date" type="date"></label></div>
      <div id="stats-state" class="state">Loading Housekeeping result…</div>
      <div id="stats-result" class="calculation-summary" hidden></div>
    </section>

    <section class="panel" aria-labelledby="records-title">
      <div class="record-header"><div><h2 id="records-title">Records</h2><p class="record-meta">Imported and newly created records use the same canonical list.</p></div><button id="reload-button" class="secondary" type="button">Refresh</button></div>
      <div id="record-list" class="record-list" aria-live="polite">
        <p id="loading-state" class="state">Loading Housekeeping records…</p>
      </div>
    </section>
  </main>

  <script>
    (() => {
      const recordList = document.getElementById('record-list');
      const createForm = document.getElementById('create-form');
      const feedback = document.getElementById('feedback');
      const reloadButton = document.getElementById('reload-button');
      const settingsForm = document.getElementById('settings-form');
      const settingsState = document.getElementById('settings-state');
      const defaultRatesList = document.getElementById('default-rates-list');
      const roomBonusConfigsState = document.getElementById('room-bonus-configs-state');
      const roomBonusConfigsList = document.getElementById('room-bonus-configs-list');
      const roomTypesState = document.getElementById('room-types-state');
      const roomTypesList = document.getElementById('room-types-list');
      const roomMappingState = document.getElementById('room-mapping-state');
      const roomMappingList = document.getElementById('room-mapping-list');
      const settingsReloadButton = document.getElementById('settings-reload-button');
      const statsReloadButton = document.getElementById('stats-reload-button');
      const statsDate = document.getElementById('stats-date');
      const statsState = document.getElementById('stats-state');
      const statsResult = document.getElementById('stats-result');
      const addRoomBonusConfigButton = document.getElementById('add-room-bonus-config-button');
      const addRoomMappingButton = document.getElementById('add-room-mapping-button');
      const ocrSection = document.querySelector('[data-testid="housekeeping-ocr"]');
      const ocrAvailability = ocrSection?.dataset.ocrAvailability === 'unavailable' ? 'unavailable' : 'available';
      const ocrForm = document.getElementById('ocr-form');
      const ocrFile = document.getElementById('ocr-file');
      const ocrSubmitButton = document.getElementById('ocr-submit-button');
      const ocrState = document.getElementById('ocr-state');
      const ocrPreview = document.getElementById('ocr-preview');
      const ocrPreviewForm = document.getElementById('ocr-preview-form');
      const ocrHousekeeperName = document.getElementById('ocr-housekeeper-name');
      const ocrDate = document.getElementById('ocr-date');
      const ocrSummaryFields = document.getElementById('ocr-summary-fields');
      const ocrRoomList = document.getElementById('ocr-room-list');
      const ocrCancelButton = document.getElementById('ocr-cancel-button');
      const ocrConfirmButton = document.getElementById('ocr-confirm-button');
      let records = [];
      let loading = true;
      let loadError = '';
      let settings = null;
      let selectedOcrFile = null;
      let currentOcrPreview = null;

      const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
      })[character]);

      const setFeedback = (message, isError = false) => {
        feedback.textContent = message;
        feedback.className = isError ? 'panel feedback error' : 'panel feedback';
        feedback.hidden = !message;
      };

      const requestJson = async (url, options = {}) => {
        const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.ok === false) {
          const error = new Error(payload.error?.message || 'Housekeeping request failed.');
          error.status = response.status;
          error.code = payload.error?.code;
          throw error;
        }
        return payload;
      };

      const readFileAsBase64 = (file) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const separator = result.indexOf(',');
          if (separator < 0) {
            reject(new Error('The selected image could not be read.'));
            return;
          }
          resolve(result.slice(separator + 1));
        };
        reader.onerror = () => reject(new Error('The selected image could not be read.'));
        reader.readAsDataURL(file);
      });

      const clearOcrPreview = (message = 'No OCR image selected.') => {
        selectedOcrFile = null;
        currentOcrPreview = null;
        ocrFile.value = '';
        ocrPreview.hidden = true;
        ocrSummaryFields.innerHTML = '';
        ocrRoomList.innerHTML = '';
        if (ocrAvailability === 'unavailable') {
          ocrSubmitButton.disabled = true;
          ocrState.textContent = 'OCR unavailable — manual Housekeeping entry is still available.';
        } else {
          ocrSubmitButton.disabled = false;
          ocrState.textContent = message;
        }
        ocrState.className = 'state';
      };

      const ocrRoomFields = [
        ['roomNumber', 'Room number', 'text'],
        ['cleaningType', 'Cleaning type', 'select'],
        ['disinfectionTime', 'Disinfection', 'text'],
        ['entryTime', 'Entry', 'text'],
        ['exitTime', 'Exit', 'text'],
        ['pillowcase', 'Pillowcase', 'number'],
        ['bedSheet', 'Bed sheet', 'number'],
        ['duvetCover', 'Duvet cover', 'number'],
        ['largeTowel', 'Large towel', 'number'],
        ['mediumTowel', 'Medium towel', 'number'],
        ['footCloth', 'Foot cloth', 'number'],
        ['blanket', 'Blanket', 'number'],
      ];

      const cleaningTypeOptions = [
        ['checkout', 'Checkout'],
        ['vacant', 'Vacant'],
        ['stay', 'Stay'],
        ['stay_deep', 'Stay deep'],
        ['stay_bedding', 'Stay bedding'],
        ['public', 'Public'],
        ['simple_stay', 'Simple stay'],
        ['maintenance', 'Maintenance'],
      ];

      const renderOcrPreview = () => {
        if (!currentOcrPreview) {
          ocrPreview.hidden = true;
          return;
        }
        ocrHousekeeperName.value = currentOcrPreview.housekeeperName;
        ocrDate.value = currentOcrPreview.date;
        const summary = currentOcrPreview.dailySummary || { checkout: 0, stay: 0, simple_stay: 0, maintenance: 0 };
        ocrSummaryFields.innerHTML = [
          ['checkout', 'Checkout'],
          ['stay', 'Stay'],
          ['simple_stay', 'Simple stay'],
          ['maintenance', 'Maintenance'],
        ].map(([field, label]) => '<label>' + label + '<input data-ocr-summary-field="' + field + '" type="number" min="0" step="1" value="' + escapeHtml(summary[field] || 0) + '"></label>').join('') +
          '<label>Notes<textarea data-ocr-summary-notes>' + escapeHtml(summary.notes || '') + '</textarea></label>';
        ocrRoomList.innerHTML = currentOcrPreview.rooms.map((room, index) => {
          const fields = ocrRoomFields.map(([field, label, kind]) => {
            if (kind === 'select') {
              const options = cleaningTypeOptions.map(([value, optionLabel]) => '<option value="' + value + '"' + (room[field] === value ? ' selected' : '') + '>' + optionLabel + '</option>').join('');
              return '<label>' + label + '<select data-ocr-room-field="' + field + '" data-ocr-room-index="' + index + '">' + options + '</select></label>';
            }
            return '<label>' + label + '<input data-ocr-room-field="' + field + '" data-ocr-room-index="' + index + '" type="' + kind + '" value="' + escapeHtml(room[field] ?? '') + '"></label>';
          }).join('');
          return '<article class="ocr-room" data-ocr-room-index="' + index + '"><h4>Room ' + (index + 1) + '</h4><div class="ocr-room-fields">' + fields + '</div></article>';
        }).join('') || '<p class="state">No rooms were extracted. Add the record manually if needed.</p>';
        ocrPreview.hidden = false;
      };

      const collectOcrPreview = () => {
        const dailySummary = {
          checkout: Number(ocrSummaryFields.querySelector('[data-ocr-summary-field="checkout"]').value || 0),
          stay: Number(ocrSummaryFields.querySelector('[data-ocr-summary-field="stay"]').value || 0),
          simple_stay: Number(ocrSummaryFields.querySelector('[data-ocr-summary-field="simple_stay"]').value || 0),
          maintenance: Number(ocrSummaryFields.querySelector('[data-ocr-summary-field="maintenance"]').value || 0),
          notes: ocrSummaryFields.querySelector('[data-ocr-summary-notes]').value,
        };
        const rooms = currentOcrPreview.rooms.map((room, index) => {
          const next = { ...room };
          for (const [field, , kind] of ocrRoomFields) {
            const input = ocrRoomList.querySelector('[data-ocr-room-field="' + field + '"][data-ocr-room-index="' + index + '"]');
            next[field] = kind === 'number' ? Number(input.value || 0) : input.value;
          }
          return next;
        });
        return {
          housekeeperName: ocrHousekeeperName.value.trim(),
          date: ocrDate.value,
          dailySummary,
          rooms,
        };
      };

      const setSettingsState = (message, isError = false) => {
        settingsState.textContent = message;
        settingsState.className = isError ? 'state error' : 'state';
      };

      const defaultRateFields = [
        ['checkout', 'Checkout'],
        ['vacant', 'Vacant'],
        ['stay', 'Stay'],
        ['stayDeep', 'Stay deep'],
        ['stayBedding', 'Stay bedding'],
        ['public', 'Public'],
      ];

      const defaultRateRows = (rates) => '<table class="settings-table"><thead><tr>' +
        defaultRateFields.map(([, label]) => '<th>' + label + '</th>').join('') +
        '</tr></thead><tbody><tr>' +
        defaultRateFields.map(([field]) => '<td><label class="visually-hidden" for="settings-default-rate-' + field + '">' + field + '</label>' +
          '<input id="settings-default-rate-' + field + '" data-default-rate="' + field + '" type="number" min="0" step="0.01" value="' + escapeHtml(rates[field]) + '" required></td>').join('') +
        '</tr></tbody></table>';

      const roomBonusConfigRow = (config) => '<div class="record-form" data-room-bonus-config-row>' +
        '<label>Room number<input data-room-bonus-field="roomNumber" value="' + escapeHtml(config.roomNumber) + '" inputmode="numeric" required></label>' +
        '<label>Checkout<input data-room-bonus-field="checkout" type="number" min="0" step="0.01" value="' + escapeHtml(config.checkout) + '" required></label>' +
        '<label>Vacant<input data-room-bonus-field="vacant" type="number" min="0" step="0.01" value="' + escapeHtml(config.vacant) + '" required></label>' +
        '<label>Stay<input data-room-bonus-field="stay" type="number" min="0" step="0.01" value="' + escapeHtml(config.stay) + '" required></label>' +
        '<label>Stay deep<input data-room-bonus-field="stayDeep" type="number" min="0" step="0.01" value="' + escapeHtml(config.stayDeep) + '" required></label>' +
        '<label>Stay bedding<input data-room-bonus-field="stayBedding" type="number" min="0" step="0.01" value="' + escapeHtml(config.stayBedding) + '" required></label>' +
        '<label>Public<input data-room-bonus-field="public" type="number" min="0" step="0.01" value="' + escapeHtml(config.public) + '" required></label>' +
        '<button type="button" class="secondary remove-room-bonus-config">Remove</button></div>';

      const roomTypeRow = (roomType, index) => {
        const ratios = roomType.ratios || {};
        return '<tr data-room-type-index="' + index + '">' +
          '<td><input data-room-type-name value="' + escapeHtml(roomType.name) + '" required></td>' +
          '<td><input class="compact-number" data-room-type-ratio="checkout" type="number" min="0" step="0.1" value="' + escapeHtml(ratios.checkout) + '" required></td>' +
          '<td><input class="compact-number" data-room-type-ratio="stay" type="number" min="0" step="0.1" value="' + escapeHtml(ratios.stay) + '" required></td>' +
          '<td><input class="compact-number" data-room-type-ratio="simple_stay" type="number" min="0" step="0.1" value="' + escapeHtml(ratios.simple_stay) + '" required></td>' +
          '<td><input class="compact-number" data-room-type-ratio="maintenance" type="number" min="0" step="0.1" value="' + escapeHtml(ratios.maintenance) + '" required></td>' +
          '<td><span class="record-meta">' + escapeHtml(roomType.id) + '</span></td></tr>';
      };

      const roomMappingRow = (roomNumber, roomTypeId) => {
        const options = settings.roomTypes.map((roomType) => '<option value="' + escapeHtml(roomType.id) + '"' +
          (roomType.id === roomTypeId ? ' selected' : '') + '>' + escapeHtml(roomType.name) + '</option>').join('');
        return '<div class="record-form" data-mapping-row>' +
          '<label>Room number<input data-mapping-room value="' + escapeHtml(roomNumber) + '" inputmode="numeric"></label>' +
          '<label>Room type<select data-mapping-type><option value="">Select a room type</option>' + options + '</select></label>' +
          '<button type="button" class="secondary remove-mapping">Remove</button></div>';
      };

      const renderSettings = () => {
        if (!settings) return;
        document.getElementById('settings-base-rate').value = settings.baseRate;
        document.getElementById('settings-bonus-per-room').value = settings.bonusPerRoom;
        document.getElementById('settings-standard-checkout-count').value = settings.standardCheckoutCount;
        defaultRatesList.innerHTML = defaultRateRows(settings.defaultRates);
        roomBonusConfigsState.textContent = settings.roomBonusConfigs.length === 0 ? 'No room-specific rates configured.' : '';
        roomBonusConfigsList.innerHTML = settings.roomBonusConfigs.map(roomBonusConfigRow).join('');
        roomTypesState.textContent = settings.roomTypes.length === 0 ? 'No room types configured.' : '';
        roomTypesList.innerHTML = settings.roomTypes.length === 0 ? '' :
          '<table class="settings-table"><thead><tr><th>Name</th><th>Checkout</th><th>Stay</th><th>Simple stay</th><th>Maintenance</th><th>ID</th></tr></thead><tbody>' +
          settings.roomTypes.map(roomTypeRow).join('') + '</tbody></table>';
        const mappings = Object.entries(settings.roomMapping);
        roomMappingState.textContent = mappings.length === 0 ? 'No room mappings configured.' : '';
        roomMappingList.innerHTML = mappings.map(([roomNumber, roomTypeId]) => roomMappingRow(roomNumber, roomTypeId)).join('');
        settingsForm.hidden = false;
      };

      const collectSettingsChanges = () => {
        const defaultRates = {};
        for (const [field] of defaultRateFields) {
          defaultRates[field] = Number(document.getElementById('settings-default-rate-' + field).value);
        }
        const roomBonusConfigs = Array.from(roomBonusConfigsList.querySelectorAll('[data-room-bonus-config-row]')).map((row) => {
          const value = {};
          for (const field of ['roomNumber', 'checkout', 'vacant', 'stay', 'stayDeep', 'stayBedding', 'public']) {
            const input = row.querySelector('[data-room-bonus-field="' + field + '"]');
            value[field] = field === 'roomNumber' ? input.value.trim() : Number(input.value);
          }
          return value;
        });
        const roomTypes = Array.from(roomTypesList.querySelectorAll('[data-room-type-index]')).map((row) => {
          const index = Number(row.dataset.roomTypeIndex);
          const current = structuredClone(settings.roomTypes[index]);
          current.name = row.querySelector('[data-room-type-name]').value;
          for (const field of ['checkout', 'stay', 'simple_stay', 'maintenance']) {
            current.ratios[field] = Number(row.querySelector('[data-room-type-ratio="' + field + '"]').value);
          }
          return current;
        });
        const roomMapping = {};
        for (const row of roomMappingList.querySelectorAll('[data-mapping-row]')) {
          const roomNumber = row.querySelector('[data-mapping-room]').value.trim();
          const roomTypeId = row.querySelector('[data-mapping-type]').value;
          if (roomNumber !== '' && roomTypeId !== '') roomMapping[roomNumber] = roomTypeId;
        }
        return {
          baseRate: Number(document.getElementById('settings-base-rate').value),
          defaultRates,
          roomBonusConfigs,
          standardCheckoutCount: Number(document.getElementById('settings-standard-checkout-count').value),
          roomTypes,
          roomMapping,
        };
      };

      const loadSettings = async () => {
        settingsForm.hidden = true;
        setSettingsState('Loading Housekeeping settings…');
        try {
          const payload = await requestJson('/housekeeping/api/settings', { method: 'GET' });
          settings = payload.settings;
          renderSettings();
          setSettingsState('Housekeeping settings loaded from canonical storage.');
        } catch (error) {
          setSettingsState(error instanceof Error ? error.message : 'Housekeeping settings could not be loaded.', true);
        }
      };

      const loadStats = async () => {
        statsResult.hidden = true;
        statsState.className = 'state';
        statsState.textContent = 'Loading Housekeeping result…';
        try {
          const query = statsDate.value ? '?date=' + encodeURIComponent(statsDate.value) : '';
          const payload = await requestJson('/housekeeping/api/stats' + query, { method: 'GET' });
          const stats = payload.stats;
          statsResult.innerHTML = '<strong>' + escapeHtml(stats.recordCount) + ' record(s), ' + escapeHtml(stats.totalRooms) + ' room(s)</strong>' +
            '<br>Historical total: $' + escapeHtml(stats.totalBonus) +
            '<br>Current settings estimate: $' + escapeHtml(stats.calculatedBonus) +
            ' (standard deduction $' + escapeHtml(stats.standardDeduction) + ')';
          statsResult.hidden = false;
          statsState.textContent = stats.date === undefined ? 'All Housekeeping records.' : 'Date-filtered Housekeeping result.';
        } catch (error) {
          statsState.textContent = error instanceof Error ? error.message : 'Housekeeping result could not be loaded.';
          statsState.className = 'state error';
        }
      };

      settingsForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = document.getElementById('settings-save-button');
        button.disabled = true;
        setSettingsState('Saving Housekeeping settings…');
        try {
          const payload = await requestJson('/housekeeping/api/settings', {
            method: 'PATCH',
            body: JSON.stringify(collectSettingsChanges()),
          });
          settings = payload.value;
          renderSettings();
          setSettingsState('Housekeeping settings saved.');
          setFeedback('Housekeeping settings saved.');
          await loadRecords(false);
          await loadStats();
        } catch (error) {
          setSettingsState(error instanceof Error ? error.message : 'Housekeeping settings could not be saved.', true);
          setFeedback(error instanceof Error ? error.message : 'Housekeeping settings could not be saved.', true);
        } finally {
          button.disabled = false;
        }
      });

      settingsReloadButton.addEventListener('click', () => { void loadSettings(); });
      statsReloadButton.addEventListener('click', () => { void loadStats(); });
      statsDate.addEventListener('change', () => { void loadStats(); });
      addRoomBonusConfigButton.addEventListener('click', () => {
        roomBonusConfigsState.textContent = '';
        roomBonusConfigsList.insertAdjacentHTML('beforeend', roomBonusConfigRow({
          roomNumber: '',
          checkout: 0,
          vacant: 0,
          stay: 0,
          stayDeep: 0,
          stayBedding: 0,
          public: 0,
        }));
      });
      roomBonusConfigsList.addEventListener('click', (event) => {
        const target = event.target.closest('.remove-room-bonus-config');
        if (target) target.closest('[data-room-bonus-config-row]').remove();
      });
      addRoomMappingButton.addEventListener('click', () => {
        if (!settings) return;
        roomMappingState.textContent = '';
        roomMappingList.insertAdjacentHTML('beforeend', roomMappingRow('', ''));
      });
      roomMappingList.addEventListener('click', (event) => {
        const target = event.target.closest('.remove-mapping');
        if (target) target.closest('[data-mapping-row]').remove();
      });

      ocrFile.addEventListener('change', () => {
        selectedOcrFile = ocrFile.files?.[0] || null;
        currentOcrPreview = null;
        ocrPreview.hidden = true;
        if (ocrAvailability === 'unavailable') {
          selectedOcrFile = null;
          ocrSubmitButton.disabled = true;
          ocrState.textContent = 'OCR unavailable — manual Housekeeping entry is still available.';
          ocrState.className = 'state';
          return;
        }
        ocrSubmitButton.disabled = false;
        ocrState.textContent = selectedOcrFile === null
          ? 'No OCR image selected.'
          : selectedOcrFile.name + ' selected. Ready for a server-side preview.';
        ocrState.className = 'state';
      });

      ocrForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (ocrAvailability === 'unavailable') {
          ocrSubmitButton.disabled = true;
          ocrState.textContent = 'OCR unavailable — manual Housekeeping entry is still available.';
          ocrState.className = 'state';
          return;
        }
        if (selectedOcrFile === null) {
          ocrState.textContent = 'Choose a JPEG or PNG image first.';
          ocrState.className = 'state error';
          return;
        }
        ocrSubmitButton.disabled = true;
        ocrState.textContent = 'Submitting the transient image to the Housekeeping server…';
        ocrState.className = 'state';
        try {
          const data = await readFileAsBase64(selectedOcrFile);
          const payload = await requestJson('${HOUSEKEEPING_OCR_API_PATH}', {
            method: 'POST',
            body: JSON.stringify({ contentType: selectedOcrFile.type, data }),
          });
          currentOcrPreview = payload.value;
          selectedOcrFile = null;
          ocrFile.value = '';
          renderOcrPreview();
          ocrState.textContent = 'OCR preview ready. Nothing has been saved. Review and confirm or cancel.';
          ocrState.className = 'state';
          setFeedback('OCR preview ready. No Housekeeping record was written.');
        } catch (error) {
          const isUnavailable = Boolean(
            error && (
              error.status === 503
              || error.code === 'service_unavailable'
              || error.code === 'ocr_provider_unavailable'
              || (typeof error.message === 'string' && error.message.includes('Housekeeping OCR is not enabled'))
            )
          );
          const isClientValidation = Boolean(
            error && (
              error.status === 413
              || error.status === 415
              || error.code === 'payload_too_large'
              || error.code === 'unsupported_media'
              || error.message === 'The selected image could not be read.'
            )
          );
          const message = isUnavailable
            ? 'OCR is unavailable right now. You can continue with manual Housekeeping entry.'
            : isClientValidation
              ? (error instanceof Error ? error.message : 'The selected image is invalid.')
              : 'OCR could not process this image right now. You can continue with manual Housekeeping entry or try again later.';
          ocrState.textContent = message;
          ocrState.className = 'state error';
          setFeedback(message, true);
        } finally {
          if (ocrAvailability !== 'unavailable') {
            ocrSubmitButton.disabled = false;
          }
        }
      });

      ocrCancelButton.addEventListener('click', () => {
        clearOcrPreview('OCR preview cancelled. No record was saved.');
        setFeedback('OCR preview cancelled. No Housekeeping record was written.');
      });

      ocrPreviewForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!currentOcrPreview) return;
        ocrConfirmButton.disabled = true;
        ocrCancelButton.disabled = true;
        ocrState.textContent = 'Saving the explicitly confirmed Housekeeping record…';
        ocrState.className = 'state';
        try {
          await requestJson('/housekeeping/api/records', {
            method: 'POST',
            body: JSON.stringify(collectOcrPreview()),
          });
          clearOcrPreview('OCR record confirmed and saved through the canonical Housekeeping write path.');
          setFeedback('OCR record confirmed and saved.');
          await loadRecords(false);
          await loadStats();
        } catch (error) {
          ocrState.textContent = error instanceof Error ? error.message : 'The confirmed OCR record could not be saved.';
          ocrState.className = 'state error';
          setFeedback(ocrState.textContent, true);
        } finally {
          ocrConfirmButton.disabled = false;
          ocrCancelButton.disabled = false;
        }
      });

      const roomSummary = (record) => {
        if (!record.rooms || record.rooms.length === 0) return 'No room details';
        return record.rooms.map((room) => String(room.roomNumber ?? '') + ' · ' + String(room.cleaningType ?? '')).join(', ');
      };

      const recordCard = (record) => {
        const firstRoom = record.rooms?.[0] || { roomNumber: '', cleaningType: 'checkout' };
        const nextStatus = record.status === 'pending' ? 'confirmed' : 'pending';
        const nextStatusLabel = record.status === 'pending' ? 'Mark complete' : 'Mark incomplete';
        const calculation = record.calculation;
        return '<article class="record-card" data-record-id="' + escapeHtml(record.id) + '">' +
          '<div class="record-header"><div><h3>' + escapeHtml(record.housekeeperName) + '</h3>' +
          '<p class="record-meta">' + escapeHtml(record.date) + ' · $' + escapeHtml(record.totalBonus) + ' · ' + escapeHtml(roomSummary(record)) + '</p></div>' +
          '<span class="status">' + escapeHtml(record.status) + '</span></div>' +
          '<p class="room-summary"><strong>Room work:</strong> ' + escapeHtml(roomSummary(record)) + '</p>' +
          (calculation === undefined ? '' : '<p class="calculation-summary" data-calculated-bonus="' + escapeHtml(record.id) + '"><strong>Legacy calculated bonus:</strong> $' + escapeHtml(calculation.netBonus) + ' · Gross $' + escapeHtml(calculation.grossBonus) + ' − standard deduction $' + escapeHtml(calculation.standardDeduction) + '</p>') +
          '<form class="record-form" data-edit-form="' + escapeHtml(record.id) + '">' +
          '<label>Housekeeper<input name="housekeeperName" required value="' + escapeHtml(record.housekeeperName) + '"></label>' +
          '<label>Date<input name="date" type="date" required value="' + escapeHtml(record.date) + '"></label>' +
          '<label>Room number<input name="roomNumber" required value="' + escapeHtml(firstRoom.roomNumber) + '"></label>' +
          '<button type="submit">Save changes</button></form>' +
          '<div class="record-actions">' +
          '<button type="button" class="secondary status-action" data-record-id="' + escapeHtml(record.id) + '" data-next-status="' + nextStatus + '">' + nextStatusLabel + '</button>' +
          '<button type="button" class="danger delete-action" data-record-id="' + escapeHtml(record.id) + '">Delete</button>' +
          '</div></article>';
      };

      const render = () => {
        if (loading) {
          recordList.innerHTML = '<p id="loading-state" class="state">Loading Housekeeping records…</p>';
          return;
        }
        if (loadError) {
          recordList.innerHTML = '<div class="state error"><p>' + escapeHtml(loadError) + '</p><button type="button" class="secondary retry-action">Retry</button></div>';
          return;
        }
        if (records.length === 0) {
          recordList.innerHTML = '<p class="state" data-empty-state>No Housekeeping records yet. Add the first record above.</p>';
          return;
        }
        recordList.innerHTML = records.map(recordCard).join('');
      };

      const loadRecords = async (showLoading = true) => {
        loading = showLoading;
        loadError = '';
        render();
        try {
          const payload = await requestJson('/housekeeping/api/records', { method: 'GET', headers: {} });
          records = Array.isArray(payload.records) ? payload.records : [];
        } catch (error) {
          loadError = error instanceof Error ? error.message : 'Housekeeping records could not be loaded.';
        } finally {
          loading = false;
          render();
        }
      };

      createForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = createForm.querySelector('button[type="submit"]');
        button.disabled = true;
        setFeedback('Saving Housekeeping record…');
        const formData = new FormData(createForm);
        try {
          await requestJson('/housekeeping/api/records', {
            method: 'POST',
            body: JSON.stringify({
              housekeeperName: formData.get('housekeeperName'),
              date: formData.get('date'),
              roomNumber: formData.get('roomNumber'),
              cleaningType: formData.get('cleaningType')
            })
          });
          createForm.reset();
          setFeedback('Housekeeping record created.');
          await loadRecords(false);
          await loadStats();
        } catch (error) {
          setFeedback(error instanceof Error ? error.message : 'Housekeeping record could not be created.', true);
        } finally {
          button.disabled = false;
        }
      });

      recordList.addEventListener('submit', async (event) => {
        const form = event.target.closest('[data-edit-form]');
        if (!form) return;
        event.preventDefault();
        const recordId = form.dataset.editForm;
        const record = records.find((item) => item.id === recordId);
        if (!record) return;
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        const formData = new FormData(form);
        const rooms = (record.rooms || []).map((room, index) => index === 0 ? {
          ...room,
          roomNumber: formData.get('roomNumber'),
        } : room);
        try {
          await requestJson('/housekeeping/api/records/' + encodeURIComponent(recordId), {
            method: 'PATCH',
            body: JSON.stringify({
              housekeeperName: formData.get('housekeeperName'),
              date: formData.get('date'),
              rooms
            })
          });
          setFeedback('Housekeeping record updated.');
          await loadRecords(false);
          await loadStats();
        } catch (error) {
          setFeedback(error instanceof Error ? error.message : 'Housekeeping record could not be updated.', true);
        } finally {
          button.disabled = false;
        }
      });

      recordList.addEventListener('click', async (event) => {
        const target = event.target.closest('button');
        if (!target) return;
        if (target.classList.contains('retry-action')) {
          await loadRecords(true);
          return;
        }
        const recordId = target.dataset.recordId;
        if (!recordId) return;
        if (target.classList.contains('status-action')) {
          target.disabled = true;
          try {
            await requestJson('/housekeeping/api/records/' + encodeURIComponent(recordId) + '/status', {
              method: 'PATCH',
              body: JSON.stringify({ status: target.dataset.nextStatus })
            });
            setFeedback('Housekeeping status updated.');
            await loadRecords(false);
          } catch (error) {
            setFeedback(error instanceof Error ? error.message : 'Housekeeping status could not be updated.', true);
            target.disabled = false;
          }
          return;
        }
        if (target.classList.contains('delete-action')) {
          if (target.dataset.confirmed !== 'true') {
            target.dataset.confirmed = 'true';
            target.textContent = 'Confirm delete';
            return;
          }
            target.disabled = true;
            try {
              await requestJson('/housekeeping/api/records/' + encodeURIComponent(recordId), { method: 'DELETE' });
              setFeedback('Housekeeping record deleted.');
              await loadRecords(false);
              await loadStats();
          } catch (error) {
            setFeedback(error instanceof Error ? error.message : 'Housekeeping record could not be deleted.', true);
            target.disabled = false;
          }
        }
      });

      reloadButton.addEventListener('click', () => { void loadRecords(true); });
      void loadSettings();
      void loadRecords(true);
      void loadStats();
    })();
  </script>
</body>
</html>`;

const renderHousekeepingDailyStatsHtml = (): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Daily Stats | Housekeeping | Family Platform</title>
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
    * { box-sizing: border-box; }
    body { margin: 0; }
    main { width: min(1120px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; }
    h1, h2, h3, p { margin-top: 0; }
    h1 { margin-bottom: 8px; font-size: clamp(1.75rem, 4vw, 2.5rem); }
    h2 { margin-bottom: 16px; font-size: 1.2rem; }
    h3 { margin-bottom: 8px; font-size: 1rem; }
    .lede { max-width: 760px; color: #52606d; margin-bottom: 18px; }
    .app-header, .report-toolbar, .section-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
    .nav-links { display: flex; flex-wrap: wrap; gap: 12px; }
    .home-link, .back-link { color: #18556a; font-weight: 750; text-decoration: none; white-space: nowrap; }
    .home-link:hover, .home-link:focus-visible, .back-link:hover, .back-link:focus-visible { text-decoration: underline; }
    .panel { background: #fff; border: 1px solid #d7e0e5; border-radius: 16px; box-shadow: 0 8px 24px rgb(28 48 64 / 6%); padding: 22px; margin-top: 18px; }
    .report-toolbar { align-items: end; flex-wrap: wrap; }
    .date-control { min-width: 220px; flex: 1 1 220px; }
    label { display: grid; gap: 7px; color: #364152; font-size: .9rem; font-weight: 650; }
    input, button { font: inherit; }
    input { width: 100%; min-height: 42px; border: 1px solid #b8c7d1; border-radius: 9px; padding: 8px 10px; background: #fff; color: #17202a; }
    input:focus, button:focus-visible { outline: 3px solid #9ed8e5; outline-offset: 2px; }
    button { min-height: 42px; border: 0; border-radius: 9px; padding: 8px 14px; background: #126782; color: #fff; cursor: pointer; font-weight: 700; }
    button.secondary { background: #e9f1f4; color: #18556a; }
    button:disabled { cursor: wait; opacity: .62; }
    .state { color: #52606d; padding: 22px 0 6px; }
    .state.error { color: #8a2730; }
    .stats-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; margin-top: 18px; }
    .metric { border: 1px solid #d7e0e5; border-radius: 12px; padding: 16px; background: #fbfdfd; }
    .metric-label { color: #52606d; font-size: .82rem; font-weight: 700; }
    .metric-value { margin: 5px 0 0; font-size: 1.5rem; font-weight: 800; }
    .note { color: #52606d; font-size: .9rem; }
    .empty-state { border: 1px dashed #b8c7d1; border-radius: 12px; padding: 22px; margin-top: 18px; color: #52606d; background: #f8fbfc; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 10px 8px; border-bottom: 1px solid #e3eaee; text-align: left; vertical-align: top; }
    th { color: #52606d; font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; }
    .number { text-align: right; white-space: nowrap; }
    .status-line { margin: 16px 0 0; color: #52606d; }
    .record-list { display: grid; gap: 12px; }
    .record-card { border: 1px solid #d7e0e5; border-radius: 12px; padding: 16px; background: #fbfdfd; }
    .record-card-header { display: flex; justify-content: space-between; gap: 12px; }
    .record-card h3 { margin-bottom: 4px; }
    .record-meta { color: #52606d; font-size: .88rem; }
    .room-summary { margin: 12px 0 0; padding: 10px 12px; border-radius: 9px; background: #f0f5f6; color: #364152; }
    .historical { color: #1b5e31; font-weight: 750; }
    @media (max-width: 850px) { .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 560px) { main { width: min(100% - 20px, 1120px); padding-top: 20px; } .panel { padding: 16px; border-radius: 12px; } .app-header, .section-header, .report-toolbar { display: grid; } .stats-grid { grid-template-columns: 1fr; } .nav-links { justify-content: flex-start; } .record-card-header { display: grid; } }
  </style>
</head>
<body>
  <main>
    <header class="app-header">
      <div>
        <nav class="nav-links" aria-label="Housekeeping navigation"><a class="back-link" href="/housekeeping">← Housekeeping</a><a class="back-link" href="${HOUSEKEEPING_REPORTS_PATH}">Open Monthly Reports</a><a class="home-link" href="/">Family Platform Home</a></nav>
        <h1>Daily Stats</h1>
        <p class="lede">Read-only daily operations for the trusted household. Historical settled earnings come from persisted record snapshots; the current-settings estimate is shown separately.</p>
      </div>
    </header>

    <section class="panel" aria-labelledby="report-title">
      <div class="section-header"><div><h2 id="report-title">Housekeeping daily report</h2><p class="note">The report uses the legacy work-date field and includes every record status for the selected day.</p></div></div>
      <form id="stats-form" class="report-toolbar">
        <label class="date-control">Date <input id="stats-date" type="date" required></label>
        <button id="previous-day" class="secondary" type="button">Previous day</button>
        <button id="next-day" class="secondary" type="button">Next day</button>
        <button type="submit">View report</button>
      </form>
      <div id="stats-state" class="state">Loading daily report…</div>
      <div id="report-content" hidden>
        <p id="selected-date" class="status-line"></p>
        <div id="summary-grid" class="stats-grid"></div>
        <p id="empty-state" class="empty-state" data-empty-state hidden>No Housekeeping records for this date.</p>

        <section class="panel" aria-labelledby="breakdown-title">
          <h2 id="breakdown-title">Work type breakdown</h2>
          <p class="note">Per-type amounts are current-settings estimates. Historical settled earnings are shown in the record list and summary card.</p>
          <div class="table-wrap"><table><thead><tr><th>Work type</th><th class="number">Rooms</th><th class="number">Current-settings estimate</th></tr></thead><tbody id="breakdown-body"></tbody></table></div>
          <p id="status-line" class="status-line"></p>
        </section>

        <section class="panel" aria-labelledby="records-title">
          <h2 id="records-title">Records for selected day</h2>
          <div id="records-list" class="record-list"></div>
        </section>
      </div>
    </section>
  </main>
  <script>
    (() => {
      const form = document.getElementById('stats-form');
      const dateInput = document.getElementById('stats-date');
      const previousDay = document.getElementById('previous-day');
      const nextDay = document.getElementById('next-day');
      const state = document.getElementById('stats-state');
      const content = document.getElementById('report-content');
      const selectedDate = document.getElementById('selected-date');
      const summaryGrid = document.getElementById('summary-grid');
      const emptyState = document.getElementById('empty-state');
      const breakdownBody = document.getElementById('breakdown-body');
      const statusLine = document.getElementById('status-line');
      const recordsList = document.getElementById('records-list');

      const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
      })[character]);
      const money = (value) => 'NT$ ' + Number(value ?? 0).toLocaleString();
      const dateWithOffset = (date, offset) => {
        const value = new Date(date + 'T00:00:00Z');
        value.setUTCDate(value.getUTCDate() + offset);
        return value.toISOString().slice(0, 10);
      };
      const requestReport = async (date) => {
        const response = await fetch('/housekeeping/api/stats?date=' + encodeURIComponent(date), { method: 'GET' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.ok === false) throw new Error(payload.error?.message || 'Daily report could not be loaded.');
        return payload;
      };
      const metric = (label, value, className) => '<div class="metric"><div class="metric-label">' + escapeHtml(label) + '</div><div class="metric-value ' + (className || '') + '">' + escapeHtml(value) + '</div></div>';
      const recordCard = (record) => {
        const rooms = Array.isArray(record.rooms) ? record.rooms : [];
        const roomText = rooms.length === 0 ? 'No room details' : rooms.map((room) => escapeHtml(room.roomNumber) + ' · ' + escapeHtml(room.cleaningType)).join(', ');
        return '<article class="record-card"><div class="record-card-header"><div><h3>' + escapeHtml(record.housekeeperName) + '</h3><div class="record-meta">Status: ' + escapeHtml(record.status) + ' · ' + rooms.length + ' room(s)</div></div><div class="historical">' + money(record.totalBonus) + ' settled</div></div><p class="room-summary">' + roomText + '</p></article>';
      };
      const renderReport = (payload) => {
        const stats = payload.stats;
        const reportRecords = Array.isArray(stats.records) ? stats.records : [];
        const breakdown = Array.isArray(stats.roomBreakdown) ? stats.roomBreakdown : [];
        selectedDate.textContent = 'Selected date: ' + stats.date;
        summaryGrid.innerHTML = [
          metric('Work records', stats.recordCount),
          metric('Rooms / work count', stats.totalRooms),
          metric('Historical settled bonus', money(stats.historicalSettledBonus ?? stats.totalBonus), 'historical'),
          metric('Current-settings estimate', money(stats.currentSettingsEstimate ?? stats.calculatedBonus))
        ].join('');
        emptyState.hidden = reportRecords.length !== 0;
        breakdownBody.innerHTML = breakdown.map((row) => '<tr><td>' + escapeHtml(row.cleaningType) + '</td><td class="number">' + escapeHtml(row.count) + '</td><td class="number">' + money(row.currentSettingsAmount) + '</td></tr>').join('') || '<tr><td colspan="3">No room work recorded.</td></tr>';
        const statusCounts = stats.statusCounts || {};
        statusLine.textContent = 'Statuses included: pending ' + Number(statusCounts.pending || 0) + ' · confirmed ' + Number(statusCounts.confirmed || 0) + ' · audited ' + Number(statusCounts.audited || 0) + ' · standard deduction used for estimate ' + money(stats.standardDeduction);
        recordsList.innerHTML = reportRecords.map(recordCard).join('') || '<p class="state">No records for this date.</p>';
        content.hidden = false;
      };
      const loadReport = async () => {
        const date = dateInput.value;
        if (!date) return;
        state.className = 'state';
        state.textContent = 'Loading daily report…';
        try {
          renderReport(await requestReport(date));
          state.textContent = 'Daily report loaded from canonical read-only data.';
        } catch (error) {
          content.hidden = true;
          state.className = 'state error';
          state.textContent = error instanceof Error ? error.message : 'Daily report could not be loaded.';
        }
      };
      dateInput.value = new Date().toISOString().slice(0, 10);
      form.addEventListener('submit', (event) => { event.preventDefault(); void loadReport(); });
      previousDay.addEventListener('click', () => { dateInput.value = dateWithOffset(dateInput.value, -1); void loadReport(); });
      nextDay.addEventListener('click', () => { dateInput.value = dateWithOffset(dateInput.value, 1); void loadReport(); });
      void loadReport();
    })();
  </script>
</body>
</html>`;

const renderHousekeepingReportsHtml = (): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Monthly Reports | Housekeeping | Family Platform</title>
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
    * { box-sizing: border-box; }
    body { margin: 0; }
    main { width: min(1120px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; }
    h1, h2, h3, p { margin-top: 0; }
    h1 { margin-bottom: 8px; font-size: clamp(1.75rem, 4vw, 2.5rem); }
    h2 { margin-bottom: 10px; font-size: 1.2rem; }
    h3 { margin-bottom: 6px; font-size: 1rem; }
    .lede, .record-meta, .note, .state { color: #52606d; }
    .lede { max-width: 760px; line-height: 1.55; }
    .app-header, .section-header, .report-toolbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
    .header-actions, .nav-links { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .home-link, .back-link, .action-link { color: #18556a; font-weight: 750; text-decoration: none; white-space: nowrap; }
    .home-link:hover, .home-link:focus-visible, .back-link:hover, .back-link:focus-visible, .action-link:hover, .action-link:focus-visible { text-decoration: underline; }
    .export-link { padding: 10px 14px; border-radius: 8px; color: #fff; background: #18556a; font-weight: 750; text-decoration: none; white-space: nowrap; }
    .export-link:hover, .export-link:focus-visible { background: #0e4052; text-decoration: underline; }
    .panel { background: #fff; border: 1px solid #d7e0e5; border-radius: 16px; box-shadow: 0 8px 24px rgb(28 48 64 / 6%); padding: 22px; margin-top: 18px; }
    .report-toolbar { align-items: end; flex-wrap: wrap; margin-top: 18px; padding: 12px; border-radius: 12px; background: #f0f5f6; }
    .date-control { min-width: 220px; flex: 1 1 220px; }
    label { display: grid; gap: 7px; color: #364152; font-size: .9rem; font-weight: 650; }
    input, button { font: inherit; }
    input { width: 100%; min-height: 42px; border: 1px solid #b8c7d1; border-radius: 9px; padding: 8px 10px; background: #fff; color: #17202a; }
    input:focus, button:focus-visible { outline: 3px solid #9ed8e5; outline-offset: 2px; }
    button { min-height: 42px; border: 0; border-radius: 9px; padding: 8px 14px; background: #126782; color: #fff; cursor: pointer; font-weight: 700; }
    button:disabled { cursor: wait; opacity: .62; }
    .state { padding: 18px 0 4px; }
    .state.error { color: #8a2730; }
    .report-period { margin: 18px 0 0; color: #52606d; font-weight: 700; }
    .stats-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-top: 18px; }
    .metric { min-width: 0; padding: 16px; border: 1px solid #d7e0e5; border-radius: 12px; background: #fbfdfe; }
    .metric-label { color: #52606d; font-size: .82rem; font-weight: 700; }
    .metric-value { display: block; margin-top: 4px; overflow-wrap: anywhere; font-size: 1.55rem; font-weight: 800; }
    .staff-list { display: grid; gap: 10px; }
    .staff-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 12px; border: 1px solid #d7e0e5; border-radius: 10px; background: #fbfdfd; }
    .staff-total { color: #18556a; font-weight: 800; white-space: nowrap; }
    .table-wrap { max-width: 100%; overflow-x: auto; }
    table { width: 100%; min-width: 650px; border-collapse: collapse; }
    th, td { padding: 10px 8px; border-bottom: 1px solid #e3eaee; text-align: left; vertical-align: top; }
    th { color: #52606d; font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; }
    .number { text-align: right; white-space: nowrap; }
    .status { display: inline-flex; border-radius: 999px; padding: 5px 10px; background: #e9f1f4; color: #18556a; font-size: .82rem; font-weight: 750; white-space: nowrap; }
    .empty-state { border: 1px dashed #b8c7d1; border-radius: 12px; padding: 20px; color: #52606d; background: #f8fbfc; }
    .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    @media (max-width: 850px) { .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 560px) { main { width: min(100% - 20px, 1120px); padding-top: 20px; } .panel { padding: 16px; border-radius: 12px; } .app-header, .section-header, .report-toolbar { display: grid; } .header-actions, .nav-links { justify-content: flex-start; } .stats-grid { grid-template-columns: 1fr; } .staff-row { align-items: flex-start; flex-direction: column; gap: 4px; } }
  </style>
</head>
<body>
  <main data-testid="housekeeping-reports-page">
    <header class="app-header">
      <div>
        <nav class="nav-links" aria-label="Housekeeping navigation"><a class="back-link" href="/housekeeping">← Housekeeping</a><a class="back-link" href="${HOUSEKEEPING_DAILY_STATS_PATH}">Open Daily Stats</a></nav>
        <h1>Housekeeping Monthly Reports</h1>
        <p class="lede">Review the legacy Housekeeping monthly report from canonical records. Historical bonus totals use the persisted record values and report rows are read-only.</p>
      </div>
      <div class="header-actions"><a class="home-link" href="/">Family Platform Home</a></div>
    </header>

    <section class="panel" aria-labelledby="report-title" data-testid="housekeeping-report">
      <div class="section-header"><div><h2 id="report-title">Monthly report</h2><p class="note">Select a month to view the same record, room, staff and bonus breakdown exposed by the legacy Reports workflow.</p></div><a id="export-link" class="export-link" href="${HOUSEKEEPING_REPORT_EXPORT_PATH}" download data-testid="housekeeping-report-export">Export XLSX</a></div>
      <form id="report-form" class="report-toolbar">
        <label class="date-control">Month <input id="report-month" data-testid="housekeeping-report-month" type="month" required></label>
        <button id="report-submit" type="submit" data-testid="housekeeping-report-open">View report</button>
      </form>
      <div id="report-state" class="state" aria-live="polite">Loading monthly report…</div>
      <div id="report-content" hidden>
        <p id="report-period" class="report-period" data-testid="housekeeping-report-period"></p>
        <div id="summary-grid" class="stats-grid" data-testid="housekeeping-report-metrics"></div>

        <section class="panel" aria-labelledby="staff-title">
          <h2 id="staff-title">Staff summary</h2>
          <div id="staff-list" class="staff-list" data-testid="housekeeping-report-staff"></div>
        </section>

        <section class="panel" aria-labelledby="details-title">
          <h2 id="details-title">Report details</h2>
          <div id="empty-state" class="empty-state" data-testid="housekeeping-report-empty" hidden>No Housekeeping records for this month.</div>
          <div id="details-table-wrap" class="table-wrap"><table data-testid="housekeeping-report-details"><caption class="visually-hidden">Housekeeping monthly report details</caption><thead><tr><th scope="col">Date / Housekeeper</th><th scope="col" class="number">Rooms</th><th scope="col" class="number">Bonus</th><th scope="col">Room work</th><th scope="col">Status</th></tr></thead><tbody id="details-body"></tbody></table></div>
        </section>
      </div>
    </section>
  </main>
  <script>
    (() => {
      const form = document.getElementById('report-form');
      const monthInput = document.getElementById('report-month');
      const submitButton = document.getElementById('report-submit');
      const exportLink = document.getElementById('export-link');
      const state = document.getElementById('report-state');
      const content = document.getElementById('report-content');
      const period = document.getElementById('report-period');
      const summaryGrid = document.getElementById('summary-grid');
      const staffList = document.getElementById('staff-list');
      const emptyState = document.getElementById('empty-state');
      const detailsBody = document.getElementById('details-body');

      const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
      })[character]);
      const money = (value) => 'NT$ ' + Number(value ?? 0).toLocaleString();
      const validMonth = (value) => /^(?!0000)\\d{4}-(0[1-9]|1[0-2])$/.test(value);
      const metric = (label, value) => '<div class="metric"><span class="metric-label">' + escapeHtml(label) + '</span><strong class="metric-value">' + escapeHtml(value) + '</strong></div>';
      const requestReport = async (month) => {
        const response = await fetch('${HOUSEKEEPING_USER_SURFACE_REPORTS_API_PATH}?month=' + encodeURIComponent(month), { method: 'GET' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.ok === false) throw new Error(payload.error?.message || 'Housekeeping monthly report could not be loaded.');
        return payload;
      };
      const renderReport = (payload) => {
        const report = payload.report;
        period.textContent = 'Selected month: ' + report.month;
        summaryGrid.innerHTML = [
          metric('Total bonus', money(report.totalBonus)),
          metric('Total rooms', report.totalRooms),
          metric('Housekeepers', report.staffCount),
          metric('Report records', report.recordCount)
        ].join('');
        staffList.innerHTML = report.staffSummaries.length === 0
          ? '<p class="empty-state">No staff records for this month.</p>'
          : report.staffSummaries.map((summary) => '<div class="staff-row"><div><h3>' + escapeHtml(summary.housekeeperName) + '</h3><div class="record-meta">' + escapeHtml(summary.roomCount) + ' room(s)</div></div><div class="staff-total">' + money(summary.totalBonus) + '</div></div>').join('');
        emptyState.hidden = report.records.length !== 0;
        detailsBody.innerHTML = report.records.map((record) => {
          const roomText = record.rooms.length === 0
            ? 'No room details'
            : record.rooms.map((room) => escapeHtml(room.roomNumber) + ' · ' + escapeHtml(room.entryTime) + '–' + escapeHtml(room.exitTime)).join(', ');
          const status = record.status === 'audited' ? 'Audited' : 'Pending review';
          return '<tr><td>' + escapeHtml(record.date) + '<br><span class="record-meta">' + escapeHtml(record.housekeeperName) + '</span></td><td class="number">' + escapeHtml(record.roomCount) + '</td><td class="number">' + escapeHtml(money(record.totalBonus)) + '</td><td>' + roomText + '</td><td><span class="status">' + escapeHtml(status) + '</span></td></tr>';
        }).join('');
        exportLink.href = '${HOUSEKEEPING_REPORT_EXPORT_PATH}?month=' + encodeURIComponent(report.month);
        content.hidden = false;
      };
      const loadReport = async () => {
        const month = monthInput.value;
        if (!validMonth(month)) {
          content.hidden = true;
          state.className = 'state error';
          state.textContent = 'Choose a valid calendar month.';
          return;
        }
        submitButton.disabled = true;
        state.className = 'state';
        state.textContent = 'Loading monthly report…';
        try {
          renderReport(await requestReport(month));
          state.textContent = 'Monthly report loaded from canonical read-only data.';
        } catch (error) {
          content.hidden = true;
          state.className = 'state error';
          state.textContent = error instanceof Error ? error.message : 'Housekeeping monthly report could not be loaded.';
        } finally {
          submitButton.disabled = false;
        }
      };
      const requestedMonth = new URLSearchParams(window.location.search).get('month');
      monthInput.value = validMonth(requestedMonth || '') ? requestedMonth : new Date().toISOString().slice(0, 7);
      form.addEventListener('submit', (event) => { event.preventDefault(); void loadReport(); });
      monthInput.addEventListener('change', () => { void loadReport(); });
      void loadReport();
    })();
  </script>
</body>
</html>`;

export function createHousekeepingUserSurface(
  options: HousekeepingUserSurfaceOptions,
): HousekeepingUserSurface {
  if (typeof options.resolveTrustedContext !== 'function') {
    throw new TypeError('Housekeeping trusted household context is required.');
  }
  const seedHouseholdId = options.seedHouseholdId?.trim();
  if (options.seedHouseholdId !== undefined && !seedHouseholdId) {
    throw new Error('Housekeeping seedHouseholdId must be non-empty.');
  }
  if (options.ocrProvider !== undefined && typeof options.ocrProvider.extract !== 'function') {
    throw new TypeError('Housekeeping OCR provider must expose an extract function.');
  }
  const ocrProvider = resolveHousekeepingOcrProvider({
    configuration: options.ocrServerConfig ?? {},
    fallbackProvider: options.ocrProvider,
  });
  const ocrAvailability: HousekeepingOcrAvailability = ocrProvider === undefined
    ? 'unavailable'
    : 'available';
  const databaseFilePath = options.databaseFilePath ?? DEFAULT_DATABASE_FILE_PATH;
  fs.mkdirSync(path.dirname(databaseFilePath), { recursive: true });
  const repository = new SqliteHousekeepingMigrationRepository(databaseFilePath);
  const clock: Clock = options.clock ?? { now: () => Date.now() };
  if (seedHouseholdId !== undefined) seedHousekeepingRepository(repository, seedHouseholdId, clock);
  const service = createHousekeepingCommandService({ repository, clock });
  const pageHtml = renderHousekeepingHtml(ocrAvailability);
  const dailyStatsHtml = renderHousekeepingDailyStatsHtml();
  const reportsHtml = renderHousekeepingReportsHtml();
  const reportMonthFromUrl = (value: string | null): string => {
    const requested = value?.trim() ?? '';
    if (requested.length === 0) return normalizeHousekeepingReportMonth(undefined, new Date(clock.now()));
    const parsed = parseHousekeepingReportMonth(requested);
    if (parsed === undefined) {
      throw new HousekeepingRequestError(
        400,
        'validation_error',
        'month must be a valid calendar month in YYYY-MM format.',
      );
    }
    return parsed;
  };
  const readMonthlyReport = (
    householdId: string,
    month: string,
  ): HousekeepingMonthlyReport => calculateHousekeepingMonthlyReport(
    readHousekeepingData(repository, householdId).records,
    month,
  );

  const handleApiRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<void> => {
    const trustedContext = await options.resolveTrustedContext(requestInfoFrom(req));
    const householdId = trustedContext.actor.householdId.trim();
    if (!householdId) {
      throw new HousekeepingRequestError(
        500,
        'internal_error',
        'Housekeeping trusted household context is unavailable.',
      );
    }

    if (url.pathname === HOUSEKEEPING_OCR_API_PATH) {
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST');
        return;
      }
      if (ocrProvider === undefined) {
        throw new HousekeepingRequestError(
          503,
          'service_unavailable',
          'Housekeeping OCR is not enabled for this runtime.',
        );
      }
      const body = await readRequestBody(req);
      const parsedRequest = parseHousekeepingOcrRequest(body);
      if (!parsedRequest.ok) {
        sendJson(res, parsedRequest.statusCode, {
          ok: false,
          error: { code: parsedRequest.code, message: parsedRequest.message },
        });
        return;
      }

      let providerOutput: unknown;
      try {
        providerOutput = await ocrProvider.extract(parsedRequest.input);
      } catch {
        sendJson(res, 502, {
          ok: false,
          error: { code: 'provider_failed', message: 'Housekeeping OCR provider failed.' },
        });
        return;
      }
      const normalized = normalizeHousekeepingOcrCandidate(providerOutput);
      if (!normalized.ok) {
        sendJson(res, 502, {
          ok: false,
          error: { code: 'provider_invalid', message: 'Housekeeping OCR provider returned an invalid result.' },
        });
        return;
      }
      sendJson(res, 200, { ok: true, value: normalized.value });
      return;
    }

    if (url.pathname === HOUSEKEEPING_USER_SURFACE_SETTINGS_API_PATH) {
      if (req.method === 'GET') {
        const settings = repository.readSettings(householdId);
        if (settings === undefined) {
          sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'Housekeeping settings not found.' } });
          return;
        }
        sendJson(res, 200, { ok: true, settings: publicSettings(settings) });
        return;
      }
      if (req.method === 'PATCH') {
        const body = await readRequestBody(req);
        sendCommandResult(res, service.updateSettings({
          householdId,
          changes: settingsChangesFromBody(body),
        }));
        return;
      }
      sendMethodNotAllowed(res, 'GET, PATCH');
      return;
    }

    if (url.pathname === HOUSEKEEPING_USER_SURFACE_STATS_API_PATH) {
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET');
        return;
      }
      const dateValue = url.searchParams.get('date')?.trim();
      const readModel = readHousekeepingData(repository, householdId);
      const settings = readModel.settings === undefined ? undefined : publicSettings(readModel.settings);
      sendJson(res, 200, {
        ok: true,
        stats: publicStats(readModel.records, settings, dateValue || undefined),
      });
      return;
    }

    if (url.pathname === HOUSEKEEPING_USER_SURFACE_REPORTS_API_PATH) {
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET');
        return;
      }
      const month = reportMonthFromUrl(url.searchParams.get('month'));
      sendJson(res, 200, {
        ok: true,
        report: readMonthlyReport(householdId, month),
      });
      return;
    }

    if (url.pathname === HOUSEKEEPING_REPORT_EXPORT_PATH) {
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET');
        return;
      }
      const month = reportMonthFromUrl(url.searchParams.get('month'));
      sendXlsx(res, createHousekeepingReportXlsxBuffer(readMonthlyReport(householdId, month)), month);
      return;
    }

    if (url.pathname === HOUSEKEEPING_USER_SURFACE_API_PATH) {
      if (req.method === 'GET') {
        const readModel = readHousekeepingData(repository, householdId);
        const settings = readModel.settings === undefined ? undefined : publicSettings(readModel.settings);
        sendJson(res, 200, {
          ok: true,
          records: readModel.records.map(record => publicRecord(record, settings)),
        });
        return;
      }
      if (req.method === 'POST') {
        const body = await readRequestBody(req);
        rejectClientSuppliedTotalBonus(body);
        sendCommandResult(res, service.createRecord(createInputFromBody(householdId, body)));
        return;
      }
      sendMethodNotAllowed(res, 'GET, POST');
      return;
    }

    const statusRecordId = recordIdFromPath(url.pathname, '/status');
    if (statusRecordId !== undefined) {
      if (req.method !== 'PATCH') {
        sendMethodNotAllowed(res, 'PATCH');
        return;
      }
      const body = await readRequestBody(req);
      const statusValue = typeof body.status === 'string' ? body.status : '';
      sendCommandResult(res, service.updateRecordStatus({
        householdId,
        recordId: statusRecordId,
        status: statusValue as HousekeepingRecordStatus,
      }));
      return;
    }

    const recordId = recordIdFromPath(url.pathname, '');
    if (recordId === undefined) {
      sendNotFound(res);
      return;
    }
    if (req.method === 'PATCH') {
      const body = await readRequestBody(req);
      rejectClientSuppliedTotalBonus(body);
      sendCommandResult(res, service.updateRecord({
        householdId,
        recordId,
        changes: changesFromBody(body),
      }));
      return;
    }
    if (req.method === 'DELETE') {
      sendCommandResult(res, service.deleteRecord({ householdId, recordId }));
      return;
    }
    sendMethodNotAllowed(res, 'PATCH, DELETE');
  };

  return {
    pageHtml,
    ocrAvailability,
    async handleRequest(req, res) {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname === HOUSEKEEPING_USER_SURFACE_PATH || url.pathname === HOUSEKEEPING_USER_SURFACE_PATH + '/') {
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET');
          return;
        }
        sendHtml(res, pageHtml);
        return;
      }
      if (url.pathname === HOUSEKEEPING_DAILY_STATS_PATH) {
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET');
          return;
        }
        sendHtml(res, dailyStatsHtml);
        return;
      }
      if (url.pathname === HOUSEKEEPING_REPORTS_PATH) {
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET');
          return;
        }
        sendHtml(res, reportsHtml);
        return;
      }
      if (url.pathname === HOUSEKEEPING_USER_SURFACE_SETTINGS_API_PATH
        || url.pathname === HOUSEKEEPING_OCR_API_PATH
        || url.pathname === HOUSEKEEPING_USER_SURFACE_API_PATH
        || url.pathname === HOUSEKEEPING_USER_SURFACE_STATS_API_PATH
        || url.pathname === HOUSEKEEPING_USER_SURFACE_REPORTS_API_PATH
        || url.pathname === HOUSEKEEPING_REPORT_EXPORT_PATH
        || url.pathname.startsWith(HOUSEKEEPING_USER_SURFACE_API_PATH + '/')) {
        try {
          await handleApiRequest(req, res, url);
        } catch (error) {
          if (error instanceof HousekeepingRequestError) {
            sendJson(res, error.statusCode, { ok: false, error: { code: error.code, message: error.message } });
          } else {
            sendJson(res, 500, { ok: false, error: { code: 'internal_error', message: 'Housekeeping request failed.' } });
          }
        }
        return;
      }
      sendNotFound(res);
    },
    close() {
      repository.close();
    },
  };
}
