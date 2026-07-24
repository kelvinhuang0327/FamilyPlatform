import type { AccountingHttpRequest } from '@family-platform/domain';

export const ACCOUNTING_HTTP_PATH = '/v1/accounting/migration';

export const readLedgerHttpBody = { operation: 'read_ledger', payload: {} } as const;

export const validAccountingHttpRequest = (
  overrides: Partial<AccountingHttpRequest> = {},
): AccountingHttpRequest => ({
  method: 'POST',
  path: ACCOUNTING_HTTP_PATH,
  headers: { 'content-type': 'application/json' },
  bodyText: JSON.stringify(readLedgerHttpBody),
  ...overrides,
});
