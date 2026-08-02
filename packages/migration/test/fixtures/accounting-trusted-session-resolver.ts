import type {
  AccountingHttpRequestInfo,
  AccountingVerifiedSession,
} from '../../src/index.js';

export const trustedSessionRequestInfo: AccountingHttpRequestInfo = {
  method: 'POST',
  path: '/v1/accounting/migration',
  headers: {
    'content-type': 'application/json',
  },
};

export function accountingVerifiedSession(
  suffix = 'one',
  authorizationEpoch = `trusted-epoch-${suffix}`,
): AccountingVerifiedSession {
  const subjectId = `trusted-subject-${suffix}`;
  const householdId = `trusted-household-${suffix}`;

  return {
    subjectId,
    actor: {
      subjectId,
      householdId,
      requestId: `trusted-actor-request-${suffix}`,
    },
    authorizedHouseholdId: householdId,
    authorizationEpoch,
    active: true,
    revoked: false,
    requestId: `trusted-context-request-${suffix}`,
  };
}
