import type {
  AccountingCommitResult,
  AccountingMigrationPlanResult,
} from './accounting-migration.js';
import type { AccountingMigrationPreview } from './accounting.js';
import type { HouseholdId } from './household.js';

export type AccountingSessionId = string;

export interface AccountingSessionIdGenerator {
  generate(): AccountingSessionId;
}

export type AccountingPreviewSessionStatus = 'active' | 'consumed';

export type AccountingPlanSessionStatus = 'active' | 'committed';

export interface AccountingPreviewSession {
  previewSessionId: AccountingSessionId;
  subjectId: string;
  householdId: HouseholdId;
  authorizationEpoch: string;
  /** Undefined once the session is 'consumed': the payload is minimized, only lineage/expiry are retained. */
  preview?: AccountingMigrationPreview | undefined;
  createdAt: number;
  expiresAt: number;
  status: AccountingPreviewSessionStatus;
}

export interface AccountingPlanSession {
  planSessionId: AccountingSessionId;
  previewSessionId: AccountingSessionId;
  subjectId: string;
  householdId: HouseholdId;
  authorizationEpoch: string;
  /** Undefined once the session is 'committed': the payload is minimized, only the sanitized commitResult is retained. */
  plan?: AccountingMigrationPlanResult | undefined;
  createdAt: number;
  expiresAt: number;
  status: AccountingPlanSessionStatus;
  commitResult?: AccountingCommitResult | undefined;
}
