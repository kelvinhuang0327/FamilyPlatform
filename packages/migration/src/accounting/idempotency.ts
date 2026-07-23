import { createHash } from 'node:crypto';
import type { AccountingEntityType, HouseholdId } from '@family-platform/domain';

const stableSerialize = (value: unknown, ancestors = new Set<object>()): string => {
  if (value === null) return 'null';
  if (value === undefined) return '"[undefined]"';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '"[number:NaN]"';
    if (value === Infinity) return '"[number:Infinity]"';
    if (value === -Infinity) return '"[number:-Infinity]"';
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint') return JSON.stringify(`[bigint:${value.toString()}]`);
  if (typeof value === 'symbol') return JSON.stringify(`[symbol:${value.description ?? ''}]`);
  if (typeof value === 'function') return JSON.stringify('[function]');

  if (ancestors.has(value)) return JSON.stringify('[circular]');
  ancestors.add(value);
  let serialized: string;
  if (Array.isArray(value)) {
    serialized = `[${value.map(item => stableSerialize(item, ancestors)).join(',')}]`;
  } else {
    const entries = Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableSerialize((value as Record<string, unknown>)[key], ancestors)}`);
    serialized = `{${entries.join(',')}}`;
  }
  ancestors.delete(value);
  return serialized;
};

export const createSourceFingerprint = (input: unknown): string =>
  createHash('sha256').update(stableSerialize(input)).digest('hex');

export const createAccountingIdempotencyKey = (
  householdId: HouseholdId,
  entityType: AccountingEntityType,
  legacyId: string,
): string => `family-platform:v2:${householdId}:${entityType}:${legacyId}`;
