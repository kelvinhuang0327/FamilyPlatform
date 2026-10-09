import type {
  AccountingCommitResult,
  AccountingPlanSession,
  AccountingPreviewSession,
  AccountingSessionId,
  Clock,
  HouseholdId,
} from '@family-platform/domain';

export type AccountingSessionClaimResult<T> =
  | { readonly status: 'claimed'; readonly value: T }
  | { readonly status: 'lost' };

export interface ClaimPreviewSessionForPlanInput {
  readonly previewSessionId: AccountingSessionId;
  readonly subjectId: string;
  readonly householdId: HouseholdId;
  readonly authorizationEpoch: string;
  readonly now: number;
  readonly planSession: AccountingPlanSession;
}

export interface AccountingSessionRepository {
  savePreviewSession(session: AccountingPreviewSession): void;
  findPreviewSessionById(previewSessionId: AccountingSessionId): AccountingPreviewSession | undefined;
  replacePreviewSession(session: AccountingPreviewSession): void;

  /**
   * Atomically consumes/minimizes the preview and inserts the plan in one transition.
   * Re-validates actor, epoch, active status, and expiry at claim time so at most one
   * concurrent caller can succeed for a given previewSessionId.
   */
  claimPreviewSessionForPlan(
    input: ClaimPreviewSessionForPlanInput,
  ): AccountingSessionClaimResult<void>;

  savePlanSession(session: AccountingPlanSession): void;
  findPlanSessionById(planSessionId: AccountingSessionId): AccountingPlanSession | undefined;
  replacePlanSession(session: AccountingPlanSession): void;
}

/**
 * Optional capability implemented only by a session repository sharing one DatabaseSync
 * with the Accounting migration repository. When present, it lets migration-commit writes
 * and the plan-session committed/minimized transition share a single BEGIN IMMEDIATE
 * transaction. Repositories that cannot share a transaction (e.g. an in-memory session
 * store paired with a separate in-memory migration repository) simply omit this method;
 * callers must feature-detect it rather than assume its presence.
 */
export interface AccountingAtomicPlanCommitCapable {
  runAtomicPlanCommit(input: {
    readonly planSessionId: AccountingSessionId;
    readonly subjectId: string;
    readonly householdId: HouseholdId;
    readonly authorizationEpoch: string;
    readonly now: number;
    readonly clock: Clock;
  }):
    | { readonly status: 'claimed'; readonly value: AccountingCommitResult }
    | { readonly status: 'lost' }
    | { readonly status: 'duplicates_changed' }
    | { readonly status: 'not_ready' };
}
