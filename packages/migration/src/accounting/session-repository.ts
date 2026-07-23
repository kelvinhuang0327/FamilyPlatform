import type {
  AccountingPlanSession,
  AccountingPreviewSession,
  AccountingSessionId,
} from '@family-platform/domain';

export interface AccountingSessionRepository {
  savePreviewSession(session: AccountingPreviewSession): void;
  findPreviewSessionById(previewSessionId: AccountingSessionId): AccountingPreviewSession | undefined;
  replacePreviewSession(session: AccountingPreviewSession): void;

  savePlanSession(session: AccountingPlanSession): void;
  findPlanSessionById(planSessionId: AccountingSessionId): AccountingPlanSession | undefined;
  replacePlanSession(session: AccountingPlanSession): void;
}
