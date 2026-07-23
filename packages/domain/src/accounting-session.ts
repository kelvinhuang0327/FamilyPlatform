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
  preview: AccountingMigrationPreview;
  createdAt: number;
  expiresAt: number;
  status: AccountingPreviewSessionStatus;
}

export interface AccountingPlanSession {
  planSessionId: AccountingSessionId;
  previewSessionId: AccountingSessionId;
  subjectId: string;
  householdId: HouseholdId;
  plan: AccountingMigrationPlanResult;
  createdAt: number;
  expiresAt: number;
  status: AccountingPlanSessionStatus;
  commitResult?: AccountingCommitResult;
}
