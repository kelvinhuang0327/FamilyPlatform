import type {
  HousekeepingDailySummaryV2,
  HousekeepingRoomDetailV2,
  HousekeepingSettingsV2,
  HousekeepingRecordStatus,
} from '../family-platform-v2/housekeeping.js';

export const HOUSEKEEPING_SOURCE_SYSTEM = 'family-platform' as const;
export const HOUSEKEEPING_SOURCE_VERSION = 2 as const;

export interface HousekeepingRecordPreview {
  readonly householdId: string;
  readonly sourceSystem: typeof HOUSEKEEPING_SOURCE_SYSTEM;
  readonly sourceVersion: typeof HOUSEKEEPING_SOURCE_VERSION;
  readonly legacyId: string;
  readonly idempotencyKey: string;
  readonly housekeeperName: string;
  readonly date: string;
  readonly rooms: HousekeepingRoomDetailV2[];
  readonly totalBonus: number;
  readonly status: HousekeepingRecordStatus;
  readonly dailySummary?: HousekeepingDailySummaryV2;
  readonly createdAt: number;
  readonly updatedAt?: string;
}

export interface HousekeepingSettingsPreview extends HousekeepingSettingsV2 {
  readonly householdId: string;
  readonly sourceSystem: typeof HOUSEKEEPING_SOURCE_SYSTEM;
  readonly sourceVersion: typeof HOUSEKEEPING_SOURCE_VERSION;
}

export interface HousekeepingSettingsSummary {
  readonly baseRate: number;
  readonly bonusPerRoom: number;
  readonly roomTypeCount: number;
  readonly roomBonusConfigCount: number;
  readonly roomMappingCount: number;
  readonly standardCheckoutCount: number;
}

export type HousekeepingPreviewIssueCode =
  | 'INVALID_ENVELOPE'
  | 'INVALID_RECORD'
  | 'INVALID_SETTINGS'
  | 'DUPLICATE_LEGACY_ID';

export interface HousekeepingPreviewIssue {
  readonly code: HousekeepingPreviewIssueCode;
  readonly severity: 'error';
  readonly path: string;
  readonly message: string;
  readonly legacyId?: string;
  readonly index?: number;
}

export interface HousekeepingRejectedRecord {
  readonly index: number;
  readonly legacyId?: string;
  readonly issues: HousekeepingPreviewIssue[];
}

export interface HousekeepingDuplicateRecord {
  readonly legacyId: string;
  readonly firstIndex: number;
  readonly duplicateIndex: number;
}

export interface HousekeepingPreviewCounts {
  readonly totalRecords: number;
  readonly acceptedRecords: number;
  readonly duplicateRecords: number;
  readonly rejectedRecords: number;
  readonly settingsPresent: boolean;
}

export interface HousekeepingMigrationPreview {
  readonly householdId: string;
  readonly sourceSystem: typeof HOUSEKEEPING_SOURCE_SYSTEM;
  readonly sourceVersion: typeof HOUSEKEEPING_SOURCE_VERSION;
  readonly sourceFingerprint: string;
  readonly acceptedRecords: HousekeepingRecordPreview[];
  readonly settings?: HousekeepingSettingsPreview;
  readonly settingsSummary?: HousekeepingSettingsSummary;
  readonly duplicates: HousekeepingDuplicateRecord[];
  readonly rejectedItems: HousekeepingRejectedRecord[];
  readonly issues: HousekeepingPreviewIssue[];
  readonly counts: HousekeepingPreviewCounts;
}

export interface HousekeepingMigrationRun {
  readonly migrationRunId: string;
  readonly householdId: string;
  readonly sourceSystem: typeof HOUSEKEEPING_SOURCE_SYSTEM;
  readonly sourceVersion: typeof HOUSEKEEPING_SOURCE_VERSION;
  readonly sourceFingerprint: string;
  readonly status: 'committed';
  readonly createdAt: number;
  readonly committedRecordCount: number;
  readonly settingsPersisted: boolean;
}

export interface CommittedHousekeepingRecord extends HousekeepingRecordPreview {
  readonly migrationRunId: string;
  readonly recordId: string;
}

export interface CommittedHousekeepingSettings extends HousekeepingSettingsPreview {
  readonly migrationRunId: string;
}

export interface HousekeepingReadModel {
  readonly householdId: string;
  readonly records: CommittedHousekeepingRecord[];
  readonly settings?: CommittedHousekeepingSettings;
  readonly migrationRuns: HousekeepingMigrationRun[];
}

export type HousekeepingCommitResult =
  | {
      readonly status: 'committed' | 'existing';
      readonly run: HousekeepingMigrationRun;
      readonly createdRecordCount: number;
      readonly settingsPersisted: boolean;
    }
  | {
      readonly status: 'blocked';
      readonly issues: HousekeepingPreviewIssue[];
    }
  | {
      readonly status: 'failed';
      readonly code: 'ATOMIC_COMMIT_FAILED';
      readonly message: string;
    };
