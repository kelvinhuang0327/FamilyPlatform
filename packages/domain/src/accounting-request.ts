import type { AccountingActorContext } from './authorization.js';

export type AccountingRequestOperation =
  | 'start_preview'
  | 'prepare_plan'
  | 'commit_plan'
  | 'read_ledger'
  | 'rollback_migration';

export interface AccountingRequestContext {
  readonly actor: AccountingActorContext;
  /** Host-provided, trusted authorization epoch. Never accepted from client headers, URL data, or request bodies. */
  readonly authorizationEpoch: string;
  readonly requestId?: string;
}

export type AccountingRequestErrorCode =
  | 'invalid_request'
  | 'access_denied'
  | 'service_unavailable'
  | 'resource_unavailable'
  | 'operation_conflict'
  | 'internal_error';

export type AccountingRequestResponse<T> =
  | {
      readonly ok: true;
      readonly data: T;
      readonly requestId?: string;
    }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: AccountingRequestErrorCode;
      };
      readonly requestId?: string;
    };
