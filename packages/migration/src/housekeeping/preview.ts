import { createSourceFingerprint } from '../accounting/idempotency.js';
import {
  readHousekeepingEnvelope,
  validateLegacyHousekeepingRecord,
  validateLegacyHousekeepingSettings,
  type HousekeepingBackupEnvelopeV2,
  type HousekeepingRecordV2,
  type HousekeepingSettingsV2,
} from '../family-platform-v2/housekeeping.js';
import {
  HOUSEKEEPING_SOURCE_SYSTEM,
  HOUSEKEEPING_SOURCE_VERSION,
  type HousekeepingMigrationPreview,
  type HousekeepingPreviewIssue,
  type HousekeepingRecordPreview,
  type HousekeepingSettingsPreview,
  type HousekeepingSettingsSummary,
} from './types.js';

const issue = (
  code: HousekeepingPreviewIssue['code'],
  path: string,
  message: string,
  extra: Pick<HousekeepingPreviewIssue, 'legacyId' | 'index'> = {},
): HousekeepingPreviewIssue => ({
  code,
  severity: 'error',
  path,
  message,
  ...(extra.legacyId === undefined ? {} : { legacyId: extra.legacyId }),
  ...(extra.index === undefined ? {} : { index: extra.index }),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const legacyIdFrom = (value: unknown): string | undefined =>
  isRecord(value) && typeof value.id === 'string' && value.id.trim() !== ''
    ? value.id
    : undefined;

const withoutImageUrl = (value: unknown): unknown => {
  if (!isRecord(value)) return value;
  const { imageUrl: _imageUrl, ...record } = value;
  return record;
};

const fingerprintInput = (envelope: HousekeepingBackupEnvelopeV2): unknown => ({
  format: envelope.format,
  version: envelope.version,
  createdAt: envelope.createdAt,
  includedDomains: [...envelope.includedDomains],
  domains: {
    housekeeping: {
      records: Array.isArray(envelope.domains.housekeeping.records)
        ? envelope.domains.housekeeping.records.map(withoutImageUrl)
        : envelope.domains.housekeeping.records,
      settings: envelope.domains.housekeeping.settings,
    },
  },
});

const normalizeRecord = (
  source: HousekeepingRecordV2,
  householdId: string,
): HousekeepingRecordPreview => ({
  householdId,
  sourceSystem: HOUSEKEEPING_SOURCE_SYSTEM,
  sourceVersion: HOUSEKEEPING_SOURCE_VERSION,
  legacyId: source.id,
  idempotencyKey: [
    HOUSEKEEPING_SOURCE_SYSTEM,
    'v2',
    householdId,
    'housekeeping-record',
    source.id,
  ].join(':'),
  housekeeperName: source.housekeeperName,
  date: source.date,
  rooms: structuredClone(source.rooms),
  totalBonus: source.totalBonus,
  status: source.status,
  ...(source.dailySummary === undefined ? {} : {
    dailySummary: structuredClone(source.dailySummary),
  }),
  createdAt: source.createdAt,
  ...(source.updatedAt === undefined ? {} : { updatedAt: source.updatedAt }),
});

const normalizeSettings = (
  source: HousekeepingSettingsV2,
  householdId: string,
): HousekeepingSettingsPreview => ({
  householdId,
  sourceSystem: HOUSEKEEPING_SOURCE_SYSTEM,
  sourceVersion: HOUSEKEEPING_SOURCE_VERSION,
  baseRate: source.baseRate,
  bonusPerRoom: source.bonusPerRoom,
  defaultRates: structuredClone(source.defaultRates),
  roomBonusConfigs: structuredClone(source.roomBonusConfigs),
  roomTypes: structuredClone(source.roomTypes),
  roomMapping: structuredClone(source.roomMapping),
  standardCheckoutCount: source.standardCheckoutCount,
});

const settingsSummary = (
  settings: HousekeepingSettingsV2,
): HousekeepingSettingsSummary => ({
  baseRate: settings.baseRate,
  bonusPerRoom: settings.bonusPerRoom,
  roomTypeCount: settings.roomTypes.length,
  roomBonusConfigCount: settings.roomBonusConfigs.length,
  roomMappingCount: Object.keys(settings.roomMapping).length,
  standardCheckoutCount: settings.standardCheckoutCount,
});

export function previewHousekeepingBackup(
  input: unknown,
  householdIdArgument: string,
): HousekeepingMigrationPreview {
  const householdId = householdIdArgument.trim();
  if (!householdId) throw new TypeError('householdId must be a non-empty string.');

  const envelopeResult = readHousekeepingEnvelope(input);
  const issues: HousekeepingPreviewIssue[] = [];
  const acceptedRecords: HousekeepingRecordPreview[] = [];
  const rejectedItems: HousekeepingMigrationPreview['rejectedItems'] = [];
  const duplicates: HousekeepingMigrationPreview['duplicates'] = [];
  let settings: HousekeepingSettingsPreview | undefined;
  let settingsSummaryValue: HousekeepingSettingsSummary | undefined;
  let sourceFingerprint = createSourceFingerprint(input);

  if (!envelopeResult.ok) {
    issues.push(...envelopeResult.issues.map(message =>
      issue('INVALID_ENVELOPE', '$', message)));
  } else {
    sourceFingerprint = createSourceFingerprint(fingerprintInput(envelopeResult.envelope));
    const domain = envelopeResult.envelope.domains.housekeeping;
    const settingsResult = validateLegacyHousekeepingSettings(domain.settings);
    if (!settingsResult.ok) {
      const settingIssues = settingsResult.messages.map(message =>
        issue('INVALID_SETTINGS', '$.domains.housekeeping.settings', message));
      issues.push(...settingIssues);
    } else {
      settings = normalizeSettings(settingsResult.value, householdId);
      settingsSummaryValue = settingsSummary(settingsResult.value);
    }

    const seen = new Map<string, number>();
    const records = Array.isArray(domain.records) ? domain.records : [];
    records.forEach((candidate, index) => {
      const legacyId = legacyIdFrom(candidate);
      if (legacyId !== undefined && seen.has(legacyId)) {
        duplicates.push({
          legacyId,
          firstIndex: seen.get(legacyId) as number,
          duplicateIndex: index,
        });
        issues.push(issue(
          'DUPLICATE_LEGACY_ID',
          '$.domains.housekeeping.records[' + index + '].id',
          'Duplicate legacy ID was skipped.',
          { legacyId, index },
        ));
        return;
      }
      if (legacyId !== undefined) seen.set(legacyId, index);

      const result = validateLegacyHousekeepingRecord(candidate);
      if (!result.ok) {
        const recordIssues = result.messages.map(message =>
          issue(
            'INVALID_RECORD',
            '$.domains.housekeeping.records[' + index + ']',
            message,
            legacyId === undefined ? { index } : { legacyId, index },
          ));
        rejectedItems.push({
          index,
          ...(legacyId === undefined ? {} : { legacyId }),
          issues: recordIssues,
        });
        issues.push(...recordIssues);
        return;
      }
      acceptedRecords.push(normalizeRecord(result.value, householdId));
    });
  }

  return {
    householdId,
    sourceSystem: HOUSEKEEPING_SOURCE_SYSTEM,
    sourceVersion: HOUSEKEEPING_SOURCE_VERSION,
    sourceFingerprint,
    acceptedRecords,
    ...(settings === undefined ? {} : { settings }),
    ...(settingsSummaryValue === undefined ? {} : { settingsSummary: settingsSummaryValue }),
    duplicates,
    rejectedItems,
    issues,
    counts: {
      totalRecords: envelopeResult.ok && Array.isArray(envelopeResult.envelope.domains.housekeeping.records)
        ? envelopeResult.envelope.domains.housekeeping.records.length
        : 0,
      acceptedRecords: acceptedRecords.length,
      duplicateRecords: duplicates.length,
      rejectedRecords: rejectedItems.length,
      settingsPresent: settings !== undefined,
    },
  };
}
