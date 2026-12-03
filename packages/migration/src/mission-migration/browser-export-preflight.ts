import {
  MISSION_REWARD_STORAGE_VERSION,
  migratePersistedMissionRewardStore,
  type MissionRewardState,
} from '../mission-flow/mission-rewards.js';

export type MissionBrowserExportPreflightStatus =
  | 'invalid_envelope'
  | 'unsupported_version'
  | 'no_ledger'
  | 'invalid_ledger'
  | 'review_required';

export type MissionBrowserExportPreflightReason =
  | 'ENVELOPE_INVALID'
  | 'VERSION_UNSUPPORTED'
  | 'LEDGER_ABSENT'
  | 'LEDGER_INVALID'
  | 'LEGACY_VERSION_0'
  | 'BROWSER_LEDGER_REQUIRES_REVIEW';

export interface MissionBrowserExportPreflightCounts {
  readonly submissionCount: number;
  readonly pendingSubmissionCount: number;
  readonly approvedSubmissionCount: number;
  readonly needsRetrySubmissionCount: number;
  readonly rewardCount: number;
}

export interface MissionBrowserExportPreflightResult {
  readonly status: MissionBrowserExportPreflightStatus;
  /** True only when the supported envelope and any present ledger validate. */
  readonly formatValid: boolean;
  readonly sourceVersion: number | null;
  readonly counts: MissionBrowserExportPreflightCounts | null;
  /** Browser supplied XP is never eligible for an authoritative import. */
  readonly authoritativeXpImportableCount: 0;
  readonly reasonCodes: readonly MissionBrowserExportPreflightReason[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const emptyCounts = (): MissionBrowserExportPreflightCounts => ({
  submissionCount: 0,
  pendingSubmissionCount: 0,
  approvedSubmissionCount: 0,
  needsRetrySubmissionCount: 0,
  rewardCount: 0,
});

const invalidEnvelope = (): MissionBrowserExportPreflightResult => ({
  status: 'invalid_envelope',
  formatValid: false,
  sourceVersion: null,
  counts: null,
  authoritativeXpImportableCount: 0,
  reasonCodes: ['ENVELOPE_INVALID'],
});

const invalidLedger = (sourceVersion: number): MissionBrowserExportPreflightResult => ({
  status: 'invalid_ledger',
  formatValid: false,
  sourceVersion,
  counts: null,
  authoritativeXpImportableCount: 0,
  reasonCodes: ['LEDGER_INVALID'],
});

const summarizeLedger = (
  ledger: MissionRewardState,
): MissionBrowserExportPreflightCounts => ({
  submissionCount: ledger.submissions.length,
  pendingSubmissionCount: ledger.submissions.filter(({ status }) => status === 'pending').length,
  approvedSubmissionCount: ledger.submissions.filter(({ status }) => status === 'approved').length,
  needsRetrySubmissionCount: ledger.submissions.filter(({ status }) => status === 'needs_retry').length,
  rewardCount: ledger.rewards.length,
});

/**
 * Classifies an already-decoded browser export without trusting its review
 * claims or returning its contents. This function performs no storage or I/O.
 */
export const preflightMissionBrowserExport = (
  value: unknown,
): MissionBrowserExportPreflightResult => {
  try {
    if (!isRecord(value) || !isRecord(value.state)) return invalidEnvelope();

    const rawVersion = value.version === undefined ? 0 : value.version;
    if (typeof rawVersion !== 'number' || !Number.isSafeInteger(rawVersion) || rawVersion < 0) {
      return invalidEnvelope();
    }
    if (rawVersion > MISSION_REWARD_STORAGE_VERSION) {
      return {
        status: 'unsupported_version',
        formatValid: false,
        sourceVersion: rawVersion,
        counts: null,
        authoritativeXpImportableCount: 0,
        reasonCodes: ['VERSION_UNSUPPORTED'],
      };
    }

    // Check the original envelope before migration. The migration helper adds
    // an empty ledger when one is absent, which must not look like source data.
    const rawLedger = value.state.missionRewardState;
    if (rawLedger === undefined) {
      return {
        status: 'no_ledger',
        formatValid: true,
        sourceVersion: rawVersion,
        counts: emptyCounts(),
        authoritativeXpImportableCount: 0,
        reasonCodes: ['LEDGER_ABSENT'],
      };
    }

    if (!isRecord(rawLedger) || typeof rawLedger.familyTimeZone !== 'string') {
      return invalidLedger(rawVersion);
    }

    // Use only the ledger's own time zone for schema validation. It remains
    // untrusted browser data and is never used to establish identity or XP.
    let migrated;
    try {
      migrated = migratePersistedMissionRewardStore(value, rawLedger.familyTimeZone);
    } catch {
      return invalidLedger(rawVersion);
    }
    if (migrated === null) {
      return invalidLedger(rawVersion);
    }

    const reasons: MissionBrowserExportPreflightReason[] = [];
    if (rawVersion === 0) reasons.push('LEGACY_VERSION_0');
    reasons.push('BROWSER_LEDGER_REQUIRES_REVIEW');

    return {
      status: 'review_required',
      formatValid: true,
      sourceVersion: rawVersion,
      counts: summarizeLedger(migrated.state.missionRewardState),
      authoritativeXpImportableCount: 0,
      reasonCodes: reasons,
    };
  } catch {
    // Getters, proxies, or invalid time-zone data are not exported as details.
    return invalidEnvelope();
  }
};
