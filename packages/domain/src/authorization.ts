import type { HouseholdId } from './household.js';

export interface AccountingActorContext {
  readonly subjectId: string;
  readonly householdId: HouseholdId;
  readonly requestId?: string;
}

export type AccountingCapability =
  | 'accounting.backup.preview'
  | 'accounting.migration.plan'
  | 'accounting.migration.commit'
  | 'accounting.ledger.read'
  | 'accounting.migration.rollback';

export interface AccountingAuthorizationRequest {
  readonly subjectId: string;
  readonly householdId: HouseholdId;
  readonly capability: AccountingCapability;
}

export type AccountingAuthorizationDecision = 'allow' | 'deny';

export interface AccountingAuthorizationPort {
  authorize(
    request: AccountingAuthorizationRequest,
  ): AccountingAuthorizationDecision | Promise<AccountingAuthorizationDecision>;
}
