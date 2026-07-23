import type { AccountingPreviewIssue } from '@family-platform/domain';

export const FAMILY_PLATFORM_BACKUP_FORMAT = 'family-platform-local-backup';
export const FAMILY_PLATFORM_BACKUP_VERSION = 2;

export interface AccountingEnvelopeSource {
  format: typeof FAMILY_PLATFORM_BACKUP_FORMAT;
  version: typeof FAMILY_PLATFORM_BACKUP_VERSION;
  createdAt: number;
  includedDomains: string[];
  domains: {
    accounting: {
      transactions: unknown;
      accountBalances: unknown;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type AccountingEnvelopeReadResult =
  | { ok: true; envelope: AccountingEnvelopeSource; issues: AccountingPreviewIssue[] }
  | { ok: false; issues: AccountingPreviewIssue[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const issue = (
  code: AccountingPreviewIssue['code'],
  path: string,
  message: string,
): AccountingPreviewIssue => ({ code, severity: 'error', path, message });

export function readAccountingEnvelope(input: unknown): AccountingEnvelopeReadResult {
  if (!isRecord(input)) {
    return { ok: false, issues: [issue('INVALID_ENVELOPE', '$', 'Backup must be an object.')] };
  }
  if (input.format !== FAMILY_PLATFORM_BACKUP_FORMAT) {
    return {
      ok: false,
      issues: [issue('UNSUPPORTED_FORMAT', '$.format', 'Unsupported backup format.')],
    };
  }
  if (input.version !== FAMILY_PLATFORM_BACKUP_VERSION) {
    return {
      ok: false,
      issues: [issue('UNSUPPORTED_VERSION', '$.version', 'Unsupported backup version.')],
    };
  }
  if (typeof input.createdAt !== 'number' || !Number.isFinite(input.createdAt)) {
    return {
      ok: false,
      issues: [issue('INVALID_ENVELOPE', '$.createdAt', 'Backup creation time must be finite.')],
    };
  }
  if (
    !Array.isArray(input.includedDomains)
    || !input.includedDomains.includes('accounting')
  ) {
    return {
      ok: false,
      issues: [
        issue(
          'MISSING_ACCOUNTING_DOMAIN',
          '$.includedDomains',
          'Backup must declare the Accounting domain.',
        ),
      ],
    };
  }
  if (!isRecord(input.domains) || !isRecord(input.domains.accounting)) {
    return {
      ok: false,
      issues: [
        issue(
          'MISSING_ACCOUNTING_DOMAIN',
          '$.domains.accounting',
          'Backup must contain the Accounting domain.',
        ),
      ],
    };
  }

  const issues: AccountingPreviewIssue[] = [];
  if (!Array.isArray(input.domains.accounting.transactions)) {
    issues.push(
      issue(
        'INVALID_COLLECTION',
        '$.domains.accounting.transactions',
        'Accounting transactions must be an array.',
      ),
    );
  }
  if (!Array.isArray(input.domains.accounting.accountBalances)) {
    issues.push(
      issue(
        'INVALID_COLLECTION',
        '$.domains.accounting.accountBalances',
        'Accounting account balances must be an array.',
      ),
    );
  }

  return {
    ok: true,
    envelope: input as AccountingEnvelopeSource,
    issues,
  };
}
