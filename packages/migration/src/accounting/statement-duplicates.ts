import type {
  AccountingLedger, AccountingMigrationPreview, AccountingStatementDuplicateCheck,
  CommittedImportedTransaction, ResolvedImportedTransaction,
} from '@family-platform/domain';
import { createSourceFingerprint } from './idempotency.js';
import { statementMinorUnits } from './statement-reconciliation.js';

type Candidate = Pick<ResolvedImportedTransaction, 'householdId' | 'legacyId' | 'occurredOn' | 'direction'
  | 'sourceMagnitude' | 'currency' | 'sourceDescription' | 'sourceReferenceId' | 'sourceImportBatch'>;
const text = (value: string): string => value.trim().replace(/\s+/g, ' ');
const emptyFingerprint = createSourceFingerprint([]);
const key = (row: Candidate): string | undefined => {
  const scope = row.sourceImportBatch?.statementScope;
  const amount = statementMinorUnits(row.sourceMagnitude);
  if (!scope || scope.currency !== row.currency || amount === undefined) return undefined;
  return JSON.stringify([row.householdId, scope.accountId, row.currency,
    row.occurredOn.replaceAll('/', '-'), row.direction, amount]);
};

/** Suspicions only. Never filters or mutates candidate or ledger transactions. */
export function compareStatementTransactions(
  candidates: readonly Candidate[], existing: readonly CommittedImportedTransaction[],
): AccountingStatementDuplicateCheck {
  const byKey = new Map<string, CommittedImportedTransaction[]>();
  for (const row of existing) {
    const value = key(row); if (value === undefined) continue;
    const group = byKey.get(value) ?? []; group.push(row); byKey.set(value, group);
  }
  const pairs: string[][] = [];
  const matches: AccountingStatementDuplicateCheck['matches'][number][] = [];
  let possibleDuplicateCount = 0;
  for (const row of candidates) {
    const value = key(row); if (value === undefined) continue;
    let first: AccountingStatementDuplicateCheck['matches'][number] | undefined;
    for (const prior of byKey.get(value) ?? []) {
      const reference = row.sourceReferenceId;
      const priorReference = prior.sourceReferenceId;
      if (reference && priorReference && reference !== priorReference) continue;
      const description = text(row.sourceDescription);
      const priorDescription = text(prior.sourceDescription);
      const sameReference = !!reference && reference === priorReference;
      if (!sameReference && description && priorDescription && description !== priorDescription) continue;
      const reason = sameReference ? 'same_reference' : description && priorDescription ? 'same_details' : 'incomplete_details';
      pairs.push([row.legacyId, prior.recordId, reason]);
      first ??= { rowNumber: Number(/:row-(\d+)$/.exec(row.legacyId)?.[1] ?? 0),
        existingTransactionId: prior.recordId,
        ...(prior.sourceImportBatch?.sourceFileName ? { existingSourceFileName: prior.sourceImportBatch.sourceFileName } : {}), reason };
    }
    if (first) { possibleDuplicateCount++; if (matches.length < 20) matches.push(first); }
  }
  pairs.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return { status: possibleDuplicateCount ? 'possible_duplicates' : 'no_candidates',
    possibleDuplicateCount, matchFingerprint: createSourceFingerprint(pairs), matches };
}

export function inspectStatementDuplicates(
  preview: AccountingMigrationPreview, ledger: AccountingLedger,
): AccountingStatementDuplicateCheck {
  const reconciliation = preview.statementReconciliation;
  if (!reconciliation?.required || reconciliation.status !== 'matched' || !reconciliation.scope) {
    return { status: 'not_checked', possibleDuplicateCount: 0, matchFingerprint: emptyFingerprint, matches: [] };
  }
  if (ledger.migrationRuns.some(run => run.sourceFingerprint === preview.sourceFingerprint
    || run.sourceFingerprint === preview.statementFileFingerprint)) {
    return { status: 'source_already_imported', possibleDuplicateCount: 0, matchFingerprint: emptyFingerprint, matches: [] };
  }
  return compareStatementTransactions(preview.acceptedTransactions.map(row => ({
    householdId: row.householdId, legacyId: row.legacyId, occurredOn: row.date, direction: row.type,
    sourceMagnitude: row.amount, currency: reconciliation.scope!.currency, sourceDescription: row.description,
    ...(row.referenceId === undefined ? {} : { sourceReferenceId: row.referenceId }),
    ...(row.importBatch === undefined ? {} : { sourceImportBatch: row.importBatch }),
  })), ledger.transactions);
}
