import type {
  AccountingAuthorizationDecision,
  AccountingAuthorizationRequest,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import {
  createAccountingMigrationService,
  createAccountingMigrationSessionWorkflow,
  InMemoryAccountingMigrationRepository,
  InMemoryAccountingSessionRepository,
  type AccountingMigrationRepository,
  type AccountingMigrationSessionWorkflow,
  type AccountingSessionRepository,
} from '../../src/index.js';
import { fixedClock } from './accounting-application-core.js';
import { recordAuthorization, type AuthorizationRecorder } from './accounting-authorization-service.js';

export const SESSION_TTL_MS = 5 * 60 * 1000;

export const BASE_TIME = fixedClock.now();

export interface ControllableClock extends Clock {
  advanceBy(ms: number): void;
}

export const createControllableClock = (startAt: number = BASE_TIME): ControllableClock => {
  let current = startAt;
  return {
    now: () => current,
    advanceBy: ms => {
      current += ms;
    },
  };
};

export const createSequentialSessionIdGenerator = (
  prefix: string,
): AccountingSessionIdGenerator & { count(): number } => {
  let counter = 0;
  return {
    generate: () => {
      counter += 1;
      return `${prefix}-${counter}`;
    },
    count: () => counter,
  };
};

export const constantSessionIdGenerator = (id: string): AccountingSessionIdGenerator => ({
  generate: () => id,
});

export const emptySessionIdGenerator = (): AccountingSessionIdGenerator => ({
  generate: () => '',
});

export const scriptedSessionIdGenerator = (ids: readonly string[]): AccountingSessionIdGenerator => {
  let index = 0;
  return {
    generate: () => {
      const id = ids[index];
      if (id === undefined) {
        throw new Error('The scripted session-id generator has no more ids to return.');
      }
      index += 1;
      return id;
    },
  };
};

export const DEFAULT_AUTHORIZATION_EPOCH = 'authorization-epoch-session-workflow-b016';

export interface SessionWorkflowContext {
  readonly workflow: AccountingMigrationSessionWorkflow;
  readonly clock: ControllableClock;
  readonly sessionIdGenerator: AccountingSessionIdGenerator;
  readonly repository: AccountingMigrationRepository;
  readonly sessionRepository: AccountingSessionRepository;
  readonly authorization: AuthorizationRecorder;
}

export interface SessionWorkflowContextOverrides {
  readonly clock?: ControllableClock;
  readonly sessionIdGenerator?: AccountingSessionIdGenerator;
  readonly sessionTtlMs?: number;
  readonly decide?: (
    request: AccountingAuthorizationRequest,
  ) => AccountingAuthorizationDecision | Promise<AccountingAuthorizationDecision>;
  readonly repository?: AccountingMigrationRepository;
  readonly sessionRepository?: AccountingSessionRepository;
}

export const createSessionWorkflowContext = (
  overrides: SessionWorkflowContextOverrides = {},
): SessionWorkflowContext => {
  const clock = overrides.clock ?? createControllableClock();
  const sessionIdGenerator = overrides.sessionIdGenerator ?? createSequentialSessionIdGenerator('session');
  const authorization = recordAuthorization(overrides.decide);
  const repository = overrides.repository ?? new InMemoryAccountingMigrationRepository();
  const sessionRepository = overrides.sessionRepository ?? new InMemoryAccountingSessionRepository();
  const service = createAccountingMigrationService({ authorization: authorization.port, repository, clock });
  const workflow = createAccountingMigrationSessionWorkflow({
    service,
    sessionRepository,
    authorization: authorization.port,
    clock,
    sessionIdGenerator,
    sessionTtlMs: overrides.sessionTtlMs ?? SESSION_TTL_MS,
  });
  return { workflow, clock, sessionIdGenerator, repository, sessionRepository, authorization };
};
