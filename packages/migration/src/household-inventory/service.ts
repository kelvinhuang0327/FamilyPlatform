import { randomUUID } from 'node:crypto';
import type {
  AccountingActorContext,
  Clock,
  HouseholdInventoryItem,
  HouseholdInventoryItemChanges,
  HouseholdInventoryItemId,
  HouseholdInventoryItemInput,
  HouseholdInventoryItemRecord,
} from '@family-platform/domain';
import { HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS } from '@family-platform/domain';
import {
  normalizeHouseholdInventoryItemChanges,
  normalizeHouseholdInventoryItemInput,
  HouseholdInventoryValidationError,
  type NormalizedHouseholdInventoryItemChanges,
} from './validation.js';
import { projectHouseholdInventoryItem } from './status.js';
import type { HouseholdInventoryRepository } from './repository.js';

export type HouseholdInventoryServiceErrorCode =
  | 'invalid_actor_context'
  | 'invalid_inventory_item'
  | 'inventory_item_not_found'
  | 'inventory_operation_failed';

export interface HouseholdInventoryServiceError {
  readonly code: HouseholdInventoryServiceErrorCode;
  readonly message: string;
}

export type HouseholdInventoryServiceResult<T> =
  | { readonly status: 'success'; readonly value: T }
  | { readonly status: 'error'; readonly error: HouseholdInventoryServiceError };

export interface HouseholdInventoryDeleteResult {
  readonly id: HouseholdInventoryItemId;
  readonly deleted: true;
}

export interface HouseholdInventoryIdGenerator {
  generate(): HouseholdInventoryItemId;
}

export interface HouseholdInventoryServiceDependencies {
  readonly repository: HouseholdInventoryRepository;
  readonly clock: Clock;
  readonly idGenerator?: HouseholdInventoryIdGenerator | undefined;
  readonly dueSoonDays?: number | undefined;
}

export interface HouseholdInventoryService {
  listItems(actor: AccountingActorContext): HouseholdInventoryServiceResult<HouseholdInventoryItem[]>;
  getItem(
    actor: AccountingActorContext,
    itemId: HouseholdInventoryItemId,
  ): HouseholdInventoryServiceResult<HouseholdInventoryItem>;
  createItem(
    actor: AccountingActorContext,
    input: HouseholdInventoryItemInput,
  ): HouseholdInventoryServiceResult<HouseholdInventoryItem>;
  updateItem(
    actor: AccountingActorContext,
    itemId: HouseholdInventoryItemId,
    changes: HouseholdInventoryItemChanges,
  ): HouseholdInventoryServiceResult<HouseholdInventoryItem>;
  deleteItem(
    actor: AccountingActorContext,
    itemId: HouseholdInventoryItemId,
  ): HouseholdInventoryServiceResult<HouseholdInventoryDeleteResult>;
}

const defaultIdGenerator: HouseholdInventoryIdGenerator = {
  generate: () => randomUUID(),
};

const success = <T>(value: T): HouseholdInventoryServiceResult<T> => ({
  status: 'success',
  value,
});

const failure = <T>(
  code: HouseholdInventoryServiceErrorCode,
  message: string,
): HouseholdInventoryServiceResult<T> => ({
  status: 'error',
  error: { code, message },
});

const isValidActor = (actor: AccountingActorContext): boolean =>
  typeof actor?.subjectId === 'string'
  && actor.subjectId.trim().length > 0
  && typeof actor?.householdId === 'string'
  && actor.householdId.trim().length > 0
  && (actor.requestId === undefined
    || (typeof actor.requestId === 'string' && actor.requestId.trim().length > 0));

const validItemId = (itemId: string): boolean =>
  typeof itemId === 'string' && itemId.trim().length > 0 && !itemId.includes('/');

const readNow = (clock: Clock): number => {
  const now = clock.now();
  if (!Number.isFinite(now)) throw new Error('Invalid Household Inventory clock.');
  return now;
};

const normalizedToRecord = (
  actor: AccountingActorContext,
  id: HouseholdInventoryItemId,
  input: {
    readonly name: string;
    readonly location?: string;
    readonly quantity: number;
    readonly minimumQuantity: number;
    readonly expiresOn?: string;
  },
  now: number,
): HouseholdInventoryItemRecord => ({
  id,
  householdId: actor.householdId,
  name: input.name,
  ...(input.location === undefined ? {} : { location: input.location }),
  quantity: input.quantity,
  minimumQuantity: input.minimumQuantity,
  ...(input.expiresOn === undefined ? {} : { expiresOn: input.expiresOn }),
  createdAt: now,
  updatedAt: now,
});

const mergeChanges = (
  existing: HouseholdInventoryItemRecord,
  changes: NormalizedHouseholdInventoryItemChanges,
  now: number,
): HouseholdInventoryItemRecord => {
  const location = Object.hasOwn(changes, 'location') ? changes.location : existing.location;
  const expiresOn = Object.hasOwn(changes, 'expiresOn') ? changes.expiresOn : existing.expiresOn;
  return {
    id: existing.id,
    householdId: existing.householdId,
    name: Object.hasOwn(changes, 'name') ? changes.name! : existing.name,
    ...(location === undefined ? {} : { location }),
    quantity: Object.hasOwn(changes, 'quantity') ? changes.quantity! : existing.quantity,
    minimumQuantity: Object.hasOwn(changes, 'minimumQuantity')
      ? changes.minimumQuantity!
      : existing.minimumQuantity,
    ...(expiresOn === undefined ? {} : { expiresOn }),
    createdAt: existing.createdAt,
    updatedAt: now,
  };
};

const project = (
  record: HouseholdInventoryItemRecord,
  clockOrNow: Clock | number,
  dueSoonDays: number,
): HouseholdInventoryItem => projectHouseholdInventoryItem(record, clockOrNow, dueSoonDays);

export function createHouseholdInventoryService({
  repository,
  clock,
  idGenerator = defaultIdGenerator,
  dueSoonDays = HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS,
}: HouseholdInventoryServiceDependencies): HouseholdInventoryService {
  if (repository === null || repository === undefined || typeof repository.listItems !== 'function') {
    throw new TypeError('Household Inventory repository is required.');
  }
  if (clock === null || clock === undefined || typeof clock.now !== 'function') {
    throw new TypeError('Household Inventory clock is required.');
  }
  if (idGenerator === null || idGenerator === undefined || typeof idGenerator.generate !== 'function') {
    throw new TypeError('Household Inventory ID generator is required.');
  }
  if (!Number.isSafeInteger(dueSoonDays) || dueSoonDays < 0) {
    throw new TypeError('Household Inventory due-soon days must be a non-negative safe integer.');
  }

  return {
    listItems(actor) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      try {
        const now = readNow(clock);
        return success(repository.listItems(actor.householdId).map(item => project(item, now, dueSoonDays)));
      } catch {
        return failure('inventory_operation_failed', 'Household Inventory is temporarily unavailable.');
      }
    },

    getItem(actor, itemId) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      if (!validItemId(itemId)) return failure('inventory_item_not_found', 'Household inventory item not found.');
      try {
        const now = readNow(clock);
        const item = repository.findItem(actor.householdId, itemId);
        return item === undefined
          ? failure('inventory_item_not_found', 'Household inventory item not found.')
          : success(project(item, now, dueSoonDays));
      } catch {
        return failure('inventory_operation_failed', 'Household Inventory is temporarily unavailable.');
      }
    },

    createItem(actor, input) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      try {
        const normalized = normalizeHouseholdInventoryItemInput(input);
        const id = idGenerator.generate();
        if (!validItemId(id)) throw new Error('Invalid generated item ID.');
        const now = readNow(clock);
        const record = normalizedToRecord(actor, id, normalized, now);
        repository.insertItem(record);
        return success(project(record, now, dueSoonDays));
      } catch (error) {
        if (error instanceof HouseholdInventoryValidationError) {
          return failure('invalid_inventory_item', error.message);
        }
        return failure('inventory_operation_failed', 'Household Inventory is temporarily unavailable.');
      }
    },

    updateItem(actor, itemId, changes) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      if (!validItemId(itemId)) return failure('inventory_item_not_found', 'Household inventory item not found.');
      try {
        const existing = repository.findItem(actor.householdId, itemId);
        if (existing === undefined) return failure('inventory_item_not_found', 'Household inventory item not found.');
        const normalized = normalizeHouseholdInventoryItemChanges(changes);
        const now = readNow(clock);
        const next = mergeChanges(existing, normalized, now);
        if (!repository.replaceItem(next)) {
          return failure('inventory_item_not_found', 'Household inventory item not found.');
        }
        return success(project(next, now, dueSoonDays));
      } catch (error) {
        if (error instanceof HouseholdInventoryValidationError) {
          return failure('invalid_inventory_item', error.message);
        }
        return failure('inventory_operation_failed', 'Household Inventory is temporarily unavailable.');
      }
    },

    deleteItem(actor, itemId) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      if (!validItemId(itemId)) return failure('inventory_item_not_found', 'Household inventory item not found.');
      try {
        const existing = repository.findItem(actor.householdId, itemId);
        if (existing === undefined) return failure('inventory_item_not_found', 'Household inventory item not found.');
        if (!repository.deleteItem(actor.householdId, itemId)) {
          return failure('inventory_item_not_found', 'Household inventory item not found.');
        }
        return success({ id: itemId, deleted: true });
      } catch {
        return failure('inventory_operation_failed', 'Household Inventory is temporarily unavailable.');
      }
    },
  };
}
