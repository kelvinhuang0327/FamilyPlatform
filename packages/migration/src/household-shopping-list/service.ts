import { randomUUID } from 'node:crypto';
import type {
  AccountingActorContext,
  Clock,
  HouseholdInventoryItemId,
  HouseholdShoppingListItem,
  HouseholdShoppingListItemId,
  HouseholdShoppingListItemRecord,
} from '@family-platform/domain';
import type { HouseholdInventoryService } from '../household-inventory/service.js';
import type {
  HouseholdShoppingListRepository,
  HouseholdShoppingListPurchaseTransactionResult,
} from './repository.js';

export type HouseholdShoppingListServiceErrorCode =
  | 'invalid_actor_context'
  | 'invalid_shopping_list_item'
  | 'inventory_item_not_found'
  | 'inventory_item_not_low_stock'
  | 'shopping_list_item_not_found'
  | 'shopping_list_operation_failed';

export interface HouseholdShoppingListServiceError {
  readonly code: HouseholdShoppingListServiceErrorCode;
  readonly message: string;
}

export type HouseholdShoppingListServiceResult<T> =
  | { readonly status: 'success'; readonly value: T }
  | { readonly status: 'error'; readonly error: HouseholdShoppingListServiceError };

export interface HouseholdShoppingListDeleteResult {
  readonly id: HouseholdShoppingListItemId;
  readonly deleted: true;
}

export interface HouseholdShoppingListPurchaseResult {
  readonly id: HouseholdShoppingListItemId;
  readonly purchased: true;
  readonly sourceInventoryItemId: HouseholdInventoryItemId | null;
  readonly requestedQuantity: number;
  readonly inventoryQuantity: number | null;
}

export interface HouseholdShoppingListIdGenerator {
  generate(): HouseholdShoppingListItemId;
}

export interface HouseholdShoppingListServiceDependencies {
  readonly repository: HouseholdShoppingListRepository;
  readonly inventoryService: Pick<HouseholdInventoryService, 'getItem'>;
  readonly clock: Clock;
  readonly idGenerator?: HouseholdShoppingListIdGenerator | undefined;
}

export interface HouseholdShoppingListService {
  addManualItem(
    actor: AccountingActorContext,
    itemName: string,
    requestedQuantity: number,
  ): HouseholdShoppingListServiceResult<HouseholdShoppingListItem>;
  updateManualItem(
    actor: AccountingActorContext,
    itemId: HouseholdShoppingListItemId,
    itemName: string,
    requestedQuantity: number,
  ): HouseholdShoppingListServiceResult<HouseholdShoppingListItem>;
  addInventoryItem(
    actor: AccountingActorContext,
    sourceInventoryItemId: HouseholdInventoryItemId,
  ): HouseholdShoppingListServiceResult<HouseholdShoppingListItem>;
  listItems(
    actor: AccountingActorContext,
  ): HouseholdShoppingListServiceResult<HouseholdShoppingListItem[]>;
  deleteItem(
    actor: AccountingActorContext,
    itemId: HouseholdShoppingListItemId,
  ): HouseholdShoppingListServiceResult<HouseholdShoppingListDeleteResult>;
  purchaseItem(
    actor: AccountingActorContext,
    itemId: HouseholdShoppingListItemId,
  ): HouseholdShoppingListServiceResult<HouseholdShoppingListPurchaseResult>;
}

const defaultIdGenerator: HouseholdShoppingListIdGenerator = {
  generate: () => randomUUID(),
};

const success = <T>(value: T): HouseholdShoppingListServiceResult<T> => ({
  status: 'success',
  value,
});

const failure = <T>(
  code: HouseholdShoppingListServiceErrorCode,
  message: string,
): HouseholdShoppingListServiceResult<T> => ({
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

const validManualItemName = (itemName: string): boolean =>
  typeof itemName === 'string' && itemName.trim().length > 0;

const validRequestedQuantity = (requestedQuantity: number): boolean =>
  typeof requestedQuantity === 'number'
  && Number.isFinite(requestedQuantity)
  && requestedQuantity > 0;

const readNow = (clock: Clock): number => {
  const now = clock.now();
  if (!Number.isFinite(now)) throw new Error('Invalid Household Shopping List clock.');
  return now;
};

export function createHouseholdShoppingListService({
  repository,
  inventoryService,
  clock,
  idGenerator = defaultIdGenerator,
}: HouseholdShoppingListServiceDependencies): HouseholdShoppingListService {
  if (repository === null || repository === undefined || typeof repository.listItems !== 'function') {
    throw new TypeError('Household Shopping List repository is required.');
  }
  if (inventoryService === null
    || inventoryService === undefined
    || typeof inventoryService.getItem !== 'function') {
    throw new TypeError('Canonical Household Inventory service is required.');
  }
  if (clock === null || clock === undefined || typeof clock.now !== 'function') {
    throw new TypeError('Household Shopping List clock is required.');
  }
  if (idGenerator === null || idGenerator === undefined || typeof idGenerator.generate !== 'function') {
    throw new TypeError('Household Shopping List ID generator is required.');
  }

  return {
    addManualItem(actor, itemName, requestedQuantity) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      if (!validManualItemName(itemName) || !validRequestedQuantity(requestedQuantity)) {
        return failure(
          'invalid_shopping_list_item',
          'A non-empty item name and a positive quantity are required.',
        );
      }

      try {
        const id = idGenerator.generate();
        if (!validItemId(id)) throw new Error('Invalid generated Shopping List item ID.');
        const now = readNow(clock);
        const request: HouseholdShoppingListItemRecord = {
          id,
          householdId: actor.householdId,
          sourceInventoryItemId: null,
          itemName: itemName.trim(),
          requestedQuantity,
          createdAt: now,
          updatedAt: now,
        };
        return success(repository.upsertItem(request));
      } catch {
        return failure('shopping_list_operation_failed', 'Household Shopping List is temporarily unavailable.');
      }
    },

    updateManualItem(actor, itemId, itemName, requestedQuantity) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      if (!validItemId(itemId)) {
        return failure('shopping_list_item_not_found', 'Household Shopping List item not found.');
      }
      if (!validManualItemName(itemName) || !validRequestedQuantity(requestedQuantity)) {
        return failure(
          'invalid_shopping_list_item',
          'A non-empty item name and a positive quantity are required.',
        );
      }

      try {
        const existing = repository.findItem(actor.householdId, itemId);
        if (existing === undefined || existing.sourceInventoryItemId !== null) {
          return failure('shopping_list_item_not_found', 'Household Shopping List item not found.');
        }
        const updated = repository.updateManualItem(
          actor.householdId,
          itemId,
          itemName.trim(),
          requestedQuantity,
          readNow(clock),
        );
        return updated === undefined
          ? failure('shopping_list_item_not_found', 'Household Shopping List item not found.')
          : success(updated);
      } catch {
        return failure('shopping_list_operation_failed', 'Household Shopping List is temporarily unavailable.');
      }
    },

    addInventoryItem(actor, sourceInventoryItemId) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      if (!validItemId(sourceInventoryItemId)) {
        return failure('inventory_item_not_found', 'Household inventory item not found.');
      }

      try {
        const inventoryResult = inventoryService.getItem(actor, sourceInventoryItemId);
        if (inventoryResult.status === 'error') {
          return inventoryResult.error.code === 'inventory_item_not_found'
            ? failure('inventory_item_not_found', 'Household inventory item not found.')
            : failure('shopping_list_operation_failed', 'Household Shopping List is temporarily unavailable.');
        }

        const inventoryItem = inventoryResult.value;
        const requestedQuantity = Math.max(
          inventoryItem.minimumQuantity - inventoryItem.quantity,
          0,
        );
        if (!inventoryItem.lowStock || requestedQuantity <= 0) {
          return failure(
            'inventory_item_not_low_stock',
            'Only a low-stock inventory item can be added to the Shopping List.',
          );
        }

        const id = idGenerator.generate();
        if (!validItemId(id)) throw new Error('Invalid generated Shopping List item ID.');
        const now = readNow(clock);
        const request: HouseholdShoppingListItemRecord = {
          id,
          householdId: actor.householdId,
          sourceInventoryItemId: inventoryItem.id,
          itemName: inventoryItem.name,
          requestedQuantity,
          createdAt: now,
          updatedAt: now,
        };
        return success(repository.upsertItem(request));
      } catch {
        return failure('shopping_list_operation_failed', 'Household Shopping List is temporarily unavailable.');
      }
    },

    listItems(actor) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      try {
        return success(repository.listItems(actor.householdId));
      } catch {
        return failure('shopping_list_operation_failed', 'Household Shopping List is temporarily unavailable.');
      }
    },

    deleteItem(actor, itemId) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      if (!validItemId(itemId)) {
        return failure('shopping_list_item_not_found', 'Household Shopping List item not found.');
      }
      try {
        const existing = repository.findItem(actor.householdId, itemId);
        if (existing === undefined) {
          return failure('shopping_list_item_not_found', 'Household Shopping List item not found.');
        }
        if (!repository.deleteItem(actor.householdId, itemId)) {
          return failure('shopping_list_item_not_found', 'Household Shopping List item not found.');
        }
        return success({ id: itemId, deleted: true });
      } catch {
        return failure('shopping_list_operation_failed', 'Household Shopping List is temporarily unavailable.');
      }
    },

    purchaseItem(actor, itemId) {
      if (!isValidActor(actor)) return failure('invalid_actor_context', 'A valid household context is required.');
      if (!validItemId(itemId)) {
        return failure('shopping_list_item_not_found', 'Household Shopping List item not found.');
      }
      if (typeof repository.purchaseItem !== 'function') {
        return failure('shopping_list_operation_failed', 'Household Shopping List is temporarily unavailable.');
      }

      try {
        const transactionResult: HouseholdShoppingListPurchaseTransactionResult =
          repository.purchaseItem(actor.householdId, itemId, readNow(clock));
        if (transactionResult.status === 'shopping_list_item_not_found') {
          return failure('shopping_list_item_not_found', 'Household Shopping List item not found.');
        }
        if (transactionResult.status === 'inventory_item_not_found') {
          return failure('inventory_item_not_found', 'Household inventory item not found.');
        }
        return success({
          id: transactionResult.value.shoppingItem.id,
          purchased: true,
          sourceInventoryItemId: transactionResult.value.shoppingItem.sourceInventoryItemId,
          requestedQuantity: transactionResult.value.shoppingItem.requestedQuantity,
          inventoryQuantity: transactionResult.value.inventoryItem?.quantity ?? null,
        });
      } catch {
        return failure('shopping_list_operation_failed', 'Household Shopping List is temporarily unavailable.');
      }
    },
  };
}
