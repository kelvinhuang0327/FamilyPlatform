import { randomUUID } from 'node:crypto';
import type { Clock } from '@family-platform/domain';
import {
  validateLegacyHousekeepingRecord,
  type HousekeepingDailySummaryV2,
  type HousekeepingRecordStatus,
  type HousekeepingRecordV2,
  type HousekeepingRoomDetailV2,
} from '../family-platform-v2/housekeeping.js';
import {
  HOUSEKEEPING_SOURCE_SYSTEM,
  HOUSEKEEPING_SOURCE_VERSION,
  type CommittedHousekeepingRecord,
} from './types.js';
import type { HousekeepingMigrationRepository } from './repository.js';

export interface CreateHousekeepingRecordInput {
  readonly householdId: string;
  readonly housekeeperName: string;
  readonly date: string;
  readonly rooms: readonly HousekeepingRoomDetailV2[];
  readonly totalBonus: number;
  readonly status?: HousekeepingRecordStatus;
  readonly dailySummary?: HousekeepingDailySummaryV2;
}

export interface UpdateHousekeepingRecordChanges {
  readonly housekeeperName?: string;
  readonly date?: string;
  readonly rooms?: readonly HousekeepingRoomDetailV2[];
  readonly totalBonus?: number;
  readonly status?: HousekeepingRecordStatus;
  readonly dailySummary?: HousekeepingDailySummaryV2;
}

export interface UpdateHousekeepingRecordInput {
  readonly householdId: string;
  readonly recordId: string;
  readonly changes: UpdateHousekeepingRecordChanges;
}

export interface UpdateHousekeepingRecordStatusInput {
  readonly householdId: string;
  readonly recordId: string;
  readonly status: HousekeepingRecordStatus;
}

export interface UpdateHousekeepingRecordAuditInput {
  readonly householdId: string;
  readonly recordId: string;
  readonly roomIndices: readonly number[];
  readonly audited: boolean;
}

export interface DeleteHousekeepingRecordInput {
  readonly householdId: string;
  readonly recordId: string;
}

export type HousekeepingCommandOperation =
  | 'created'
  | 'updated'
  | 'status_updated'
  | 'audit_updated'
  | 'deleted';

export type HousekeepingCommandResult<T> =
  | {
      readonly status: 'success';
      readonly operation: HousekeepingCommandOperation;
      readonly value: T;
    }
  | {
      readonly status: 'invalid';
      readonly issues: readonly string[];
    }
  | {
      readonly status: 'not_found';
    }
  | {
      readonly status: 'conflict';
      readonly message: string;
    }
  | {
      readonly status: 'failed';
      readonly message: string;
    };

export interface HousekeepingCommandServiceDependencies {
  readonly repository: HousekeepingMigrationRepository;
  readonly clock: Clock;
  readonly idGenerator?: () => string;
}

export interface HousekeepingCommandService {
  createRecord(
    input: CreateHousekeepingRecordInput,
  ): HousekeepingCommandResult<CommittedHousekeepingRecord>;
  updateRecord(
    input: UpdateHousekeepingRecordInput,
  ): HousekeepingCommandResult<CommittedHousekeepingRecord>;
  updateRecordStatus(
    input: UpdateHousekeepingRecordStatusInput,
  ): HousekeepingCommandResult<CommittedHousekeepingRecord>;
  updateRecordAuditStatus(
    input: UpdateHousekeepingRecordAuditInput,
  ): HousekeepingCommandResult<CommittedHousekeepingRecord>;
  deleteRecord(
    input: DeleteHousekeepingRecordInput,
  ): HousekeepingCommandResult<{ readonly recordId: string }>;
}

const invalid = <T>(issues: readonly string[]): HousekeepingCommandResult<T> => ({
  status: 'invalid',
  issues,
});

const failed = <T>(): HousekeepingCommandResult<T> => ({
  status: 'failed',
  message: 'Housekeeping command failed.',
});

const normalizeHouseholdId = (value: string): string | undefined => {
  const normalized = value.trim();
  return normalized.length === 0 ? undefined : normalized;
};

const normalizeRecordId = (value: string): string | undefined => {
  const normalized = value.trim();
  return normalized.length === 0 ? undefined : normalized;
};

const isRecordStatus = (value: unknown): value is HousekeepingRecordStatus =>
  value === 'pending' || value === 'confirmed' || value === 'audited';

const operationalMigrationRunIdFor = (householdId: string): string =>
  [
    HOUSEKEEPING_SOURCE_SYSTEM,
    'v' + HOUSEKEEPING_SOURCE_VERSION,
    householdId,
    'housekeeping-operational',
  ].join(':');

const idempotencyKeyFor = (householdId: string, recordId: string): string =>
  [
    HOUSEKEEPING_SOURCE_SYSTEM,
    'v' + HOUSEKEEPING_SOURCE_VERSION,
    householdId,
    'housekeeping-record',
    recordId,
  ].join(':');

const legacyRecordFromCommitted = (
  record: CommittedHousekeepingRecord,
): HousekeepingRecordV2 => ({
  id: record.legacyId,
  housekeeperName: record.housekeeperName,
  date: record.date,
  rooms: structuredClone(record.rooms),
  totalBonus: record.totalBonus,
  status: record.status,
  ...(record.dailySummary === undefined ? {} : {
    dailySummary: structuredClone(record.dailySummary),
  }),
  createdAt: record.createdAt,
  ...(record.updatedAt === undefined ? {} : { updatedAt: record.updatedAt }),
});

const committedFromValidated = (
  validated: HousekeepingRecordV2,
  metadata: Pick<CommittedHousekeepingRecord, 'householdId' | 'idempotencyKey' | 'migrationRunId' | 'recordId'>,
): CommittedHousekeepingRecord => {
  const { id, imageUrl: _imageUrl, ...canonicalFields } = validated;
  void id;
  void _imageUrl;
  return {
    ...metadata,
    sourceSystem: HOUSEKEEPING_SOURCE_SYSTEM,
    sourceVersion: HOUSEKEEPING_SOURCE_VERSION,
    legacyId: metadata.recordId,
    idempotencyKey: metadata.idempotencyKey,
    ...canonicalFields,
  };
};

const validateRecord = (
  record: HousekeepingRecordV2,
): { ok: true; value: HousekeepingRecordV2 } | { ok: false; messages: readonly string[] } => {
  const result = validateLegacyHousekeepingRecord(record);
  return result.ok ? result : { ok: false, messages: result.messages };
};

const success = <T>(
  operation: HousekeepingCommandOperation,
  value: T,
): HousekeepingCommandResult<T> => ({
  status: 'success',
  operation,
  value,
});

export function createHousekeepingCommandService({
  repository,
  clock,
  idGenerator = randomUUID,
}: HousekeepingCommandServiceDependencies): HousekeepingCommandService {
  const service: HousekeepingCommandService = {
    createRecord(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      if (householdId === undefined) return invalid(['householdId must be a non-empty string.']);
      const recordId = normalizeRecordId(idGenerator());
      if (recordId === undefined) return invalid(['Generated record ID must be a non-empty string.']);
      const createdAt = clock.now();
      if (!Number.isFinite(createdAt)) return invalid(['createdAt must be finite.']);

      const candidate: HousekeepingRecordV2 = {
        id: recordId,
        housekeeperName: input.housekeeperName,
        date: input.date,
        rooms: input.rooms.map(room => structuredClone(room)),
        totalBonus: input.totalBonus,
        status: input.status ?? 'pending',
        ...(input.dailySummary === undefined ? {} : {
          dailySummary: structuredClone(input.dailySummary),
        }),
        createdAt,
        updatedAt: new Date(createdAt).toISOString(),
      };
      const validation = validateRecord(candidate);
      if (!validation.ok) return invalid(validation.messages);

      try {
        return repository.transaction(transaction => {
          if (transaction.findRecord(householdId, recordId) !== undefined) {
            return {
              status: 'conflict',
              message: 'A Housekeeping record with that identity already exists.',
            } as const;
          }
          const record = committedFromValidated(validation.value, {
            householdId,
            idempotencyKey: idempotencyKeyFor(householdId, recordId),
            migrationRunId: operationalMigrationRunIdFor(householdId),
            recordId,
          });
          transaction.saveRecord(record);
          return success('created', record);
        });
      } catch {
        return failed();
      }
    },

    updateRecord(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const recordId = normalizeRecordId(input.recordId);
      if (householdId === undefined) return invalid(['householdId must be a non-empty string.']);
      if (recordId === undefined) return invalid(['recordId must be a non-empty string.']);

      try {
        return repository.transaction(transaction => {
          const existing = transaction.findRecord(householdId, recordId);
          if (existing === undefined) return { status: 'not_found' } as const;
          const current = legacyRecordFromCommitted(existing);
          const candidate: HousekeepingRecordV2 = {
            ...current,
            housekeeperName: input.changes.housekeeperName ?? current.housekeeperName,
            date: input.changes.date ?? current.date,
            rooms: (input.changes.rooms ?? current.rooms).map(room => structuredClone(room)),
            totalBonus: input.changes.totalBonus ?? current.totalBonus,
            status: input.changes.status ?? current.status,
            ...(input.changes.dailySummary === undefined
              ? current.dailySummary === undefined ? {} : {
                dailySummary: structuredClone(current.dailySummary),
              }
              : { dailySummary: structuredClone(input.changes.dailySummary) }),
          };
          const validation = validateRecord(candidate);
          if (!validation.ok) return invalid(validation.messages);
          const record = committedFromValidated(validation.value, {
            householdId,
            idempotencyKey: existing.idempotencyKey,
            migrationRunId: existing.migrationRunId,
            recordId: existing.recordId,
          });
          transaction.saveRecord(record);
          return success('updated', record);
        });
      } catch {
        return failed();
      }
    },

    updateRecordStatus(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const recordId = normalizeRecordId(input.recordId);
      if (householdId === undefined) return invalid(['householdId must be a non-empty string.']);
      if (recordId === undefined) return invalid(['recordId must be a non-empty string.']);
      if (!isRecordStatus(input.status)) return invalid(['status is unsupported.']);

      const result = service.updateRecord({
        householdId,
        recordId,
        changes: { status: input.status },
      });
      return result.status === 'success'
        ? { ...result, operation: 'status_updated' as const }
        : result;
    },

    updateRecordAuditStatus(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const recordId = normalizeRecordId(input.recordId);
      if (householdId === undefined) return invalid(['householdId must be a non-empty string.']);
      if (recordId === undefined) return invalid(['recordId must be a non-empty string.']);
      if (!Array.isArray(input.roomIndices)
        || input.roomIndices.some(index => !Number.isInteger(index) || index < 0)) {
        return invalid(['roomIndices must contain non-negative integers.']);
      }
      if (typeof input.audited !== 'boolean') return invalid(['audited must be boolean.']);

      try {
        return repository.transaction(transaction => {
          const existing = transaction.findRecord(householdId, recordId);
          if (existing === undefined) return { status: 'not_found' } as const;
          const current = legacyRecordFromCommitted(existing);
          const rooms = structuredClone(current.rooms);
          for (const index of input.roomIndices) {
            if (rooms[index] !== undefined) rooms[index] = { ...rooms[index], audited: input.audited };
          }
          const candidate: HousekeepingRecordV2 = {
            ...current,
            rooms,
            ...(rooms.every(room => room.audited) ? { status: 'audited' as const } : {}),
          };
          const validation = validateRecord(candidate);
          if (!validation.ok) return invalid(validation.messages);
          const record = committedFromValidated(validation.value, {
            householdId,
            idempotencyKey: existing.idempotencyKey,
            migrationRunId: existing.migrationRunId,
            recordId: existing.recordId,
          });
          transaction.saveRecord(record);
          return success('audit_updated', record);
        });
      } catch {
        return failed();
      }
    },

    deleteRecord(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const recordId = normalizeRecordId(input.recordId);
      if (householdId === undefined) return invalid(['householdId must be a non-empty string.']);
      if (recordId === undefined) return invalid(['recordId must be a non-empty string.']);

      try {
        return repository.transaction(transaction => {
          if (!transaction.deleteRecord(householdId, recordId)) {
            return { status: 'not_found' } as const;
          }
          return success('deleted', { recordId });
        });
      } catch {
        return failed();
      }
    },
  };
  return service;
}
