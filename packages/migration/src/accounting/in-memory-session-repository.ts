import type {
  AccountingPlanSession,
  AccountingPreviewSession,
  AccountingSessionId,
} from '@family-platform/domain';
import type {
  AccountingSessionClaimResult,
  AccountingSessionRepository,
  ClaimPreviewSessionForPlanInput,
} from './session-repository.js';

const clone = <T>(value: T): T => structuredClone(value);

export class InMemoryAccountingSessionRepository implements AccountingSessionRepository {
  #previewSessions = new Map<AccountingSessionId, AccountingPreviewSession>();
  #planSessions = new Map<AccountingSessionId, AccountingPlanSession>();

  savePreviewSession(session: AccountingPreviewSession): void {
    if (this.#previewSessions.has(session.previewSessionId)) {
      throw new Error('A preview session already exists for this session ID.');
    }
    this.#previewSessions.set(session.previewSessionId, clone(session));
  }

  findPreviewSessionById(previewSessionId: AccountingSessionId): AccountingPreviewSession | undefined {
    const session = this.#previewSessions.get(previewSessionId);
    return session === undefined ? undefined : clone(session);
  }

  replacePreviewSession(session: AccountingPreviewSession): void {
    if (!this.#previewSessions.has(session.previewSessionId)) {
      throw new Error('The preview session does not exist.');
    }
    this.#previewSessions.set(session.previewSessionId, clone(session));
  }

  claimPreviewSessionForPlan(
    input: ClaimPreviewSessionForPlanInput,
  ): AccountingSessionClaimResult<void> {
    const session = this.#previewSessions.get(input.previewSessionId);
    if (
      session === undefined
      || session.status !== 'active'
      || session.subjectId !== input.subjectId
      || session.householdId !== input.householdId
      || session.authorizationEpoch !== input.authorizationEpoch
      || input.now >= session.expiresAt
    ) {
      return { status: 'lost' };
    }
    if (this.#planSessions.has(input.planSession.planSessionId)) {
      throw new Error('A plan session already exists for this session ID.');
    }

    this.#previewSessions.set(input.previewSessionId, clone({ ...session, status: 'consumed', preview: undefined }));
    this.#planSessions.set(input.planSession.planSessionId, clone(input.planSession));
    return { status: 'claimed', value: undefined };
  }

  savePlanSession(session: AccountingPlanSession): void {
    if (this.#planSessions.has(session.planSessionId)) {
      throw new Error('A plan session already exists for this session ID.');
    }
    this.#planSessions.set(session.planSessionId, clone(session));
  }

  findPlanSessionById(planSessionId: AccountingSessionId): AccountingPlanSession | undefined {
    const session = this.#planSessions.get(planSessionId);
    return session === undefined ? undefined : clone(session);
  }

  replacePlanSession(session: AccountingPlanSession): void {
    if (!this.#planSessions.has(session.planSessionId)) {
      throw new Error('The plan session does not exist.');
    }
    this.#planSessions.set(session.planSessionId, clone(session));
  }
}
