import { randomUUID } from 'node:crypto';
import type {
  Clock,
  InventoryShoppingWorkspace,
  PantryInventoryItem,
  ShoppingListItem,
  ShoppingListStatus,
} from '@family-platform/domain';
import type {
  InventoryShoppingRepository,
  InventoryShoppingRepositoryTransaction,
} from './repository.js';
import { InventoryShoppingError } from './errors.js';

export { InventoryShoppingError } from './errors.js';
export type { InventoryShoppingErrorCode } from './errors.js';

export interface InventoryItemInput {
  readonly name: string;
  readonly unit: string;
  readonly onHand: number;
  readonly lowStockAt: number;
  readonly restockTo: number;
}

export interface ManualShoppingItemInput {
  readonly name: string;
  readonly unit: string;
  readonly quantity: number;
}

export type ShoppingListFilterStatus = ShoppingListStatus | 'all';

export interface GetInventoryShoppingWorkspaceInput {
  readonly householdId: string;
  readonly query?: string;
  readonly inventoryQuery?: string;
  readonly status?: ShoppingListFilterStatus;
}

export interface InventoryShoppingService {
  getWorkspace(input: GetInventoryShoppingWorkspaceInput): InventoryShoppingWorkspace;
  createInventoryItem(input: { readonly householdId: string } & InventoryItemInput): PantryInventoryItem;
  updateInventoryItem(
    input: { readonly householdId: string; readonly itemId: string } & InventoryItemInput,
  ): PantryInventoryItem;
  selectInventoryProduct(input: {
    readonly householdId: string;
    readonly inventoryItemId: string;
    readonly quantity: number;
  }): ShoppingListItem;
  createManualShoppingItem(
    input: { readonly householdId: string } & ManualShoppingItemInput,
  ): ShoppingListItem;
  updateManualShoppingItem(
    input: { readonly householdId: string; readonly itemId: string } & ManualShoppingItemInput,
  ): ShoppingListItem;
  purchaseShoppingItem(input: {
    readonly householdId: string;
    readonly itemId: string;
  }): ShoppingListItem;
  removeManualShoppingItem(input: {
    readonly householdId: string;
    readonly itemId: string;
  }): { readonly itemId: string };
}

export interface InventoryShoppingServiceDependencies {
  readonly repository: InventoryShoppingRepository;
  readonly clock?: Clock;
  readonly idGenerator?: () => string;
}

const normalizeHouseholdId = (value: string): string => {
  const normalized = value.trim();
  if (normalized.length === 0) throw new InventoryShoppingError('invalid_input', 'A household is required.');
  return normalized;
};

const normalizeItemId = (value: string): string => {
  const normalized = value.trim();
  if (normalized.length === 0) throw new InventoryShoppingError('invalid_input', 'A shopping item is required.');
  return normalized;
};

const normalizeInventoryItemId = (value: string): string => {
  const normalized = value.trim();
  if (normalized.length === 0) {
    throw new InventoryShoppingError('invalid_input', 'Choose an inventory product.');
  }
  return normalized;
};

const normalizeText = (value: string, label: string, maxLength: number): string => {
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maxLength) {
    throw new InventoryShoppingError('invalid_input', `Enter a ${label} using 1 to ${maxLength} characters.`);
  }
  return normalized;
};

const assertNonNegativeQuantity = (value: number, label: string): void => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new InventoryShoppingError('invalid_input', `Enter a valid non-negative ${label}.`);
  }
};

const assertPositiveQuantity = (value: number, label: string): void => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new InventoryShoppingError('invalid_input', `Enter a valid ${label} greater than zero.`);
  }
};

const validateInventoryInput = (input: InventoryItemInput): InventoryItemInput => {
  const name = normalizeText(input.name, 'item name', 100);
  const unit = normalizeText(input.unit, 'unit', 24);
  assertNonNegativeQuantity(input.onHand, 'on-hand quantity');
  assertNonNegativeQuantity(input.lowStockAt, 'low-stock threshold');
  assertPositiveQuantity(input.restockTo, 'restock target');
  if (input.restockTo <= input.lowStockAt) {
    throw new InventoryShoppingError('invalid_input', 'The restock target must be greater than the low-stock threshold.');
  }
  return { name, unit, onHand: input.onHand, lowStockAt: input.lowStockAt, restockTo: input.restockTo };
};

const validateManualItemInput = (input: ManualShoppingItemInput): ManualShoppingItemInput => ({
  name: normalizeText(input.name, 'item name', 100),
  unit: normalizeText(input.unit, 'unit', 24),
  quantity: (() => {
    assertPositiveQuantity(input.quantity, 'quantity');
    return input.quantity;
  })(),
});

const notFound = (): InventoryShoppingError =>
  new InventoryShoppingError('not_found', 'That inventory or shopping item is no longer available.');

const conflict = (message: string): InventoryShoppingError =>
  new InventoryShoppingError('conflict', message);

export function createInventoryShoppingService({
  repository,
  clock = { now: () => Date.now() },
  idGenerator = randomUUID,
}: InventoryShoppingServiceDependencies): InventoryShoppingService {
  const synchronizeLowStockItems = (
    transaction: InventoryShoppingRepositoryTransaction,
    householdId: string,
    timestamp: number,
  ): void => {
    const inventory = transaction.listInventoryItems(householdId);
    const shoppingItems = transaction.listShoppingItems(householdId);
    const openLinkedItems = new Map(
      shoppingItems
        .filter(item => item.status === 'needed' && item.inventoryItemId !== undefined)
        .map(item => [item.inventoryItemId!, item]),
    );

    for (const item of inventory) {
      const existing = openLinkedItems.get(item.itemId);
      if (existing?.source === 'manual') {
        if (existing.name !== item.name || existing.unit !== item.unit) {
          transaction.saveShoppingItem({
            ...existing,
            name: item.name,
            unit: item.unit,
            updatedAt: timestamp,
          });
        }
        continue;
      }
      if (item.onHand > item.lowStockAt) {
        if (existing !== undefined) transaction.deleteShoppingItem(householdId, existing.itemId);
        continue;
      }

      const shoppingItem: ShoppingListItem = {
        householdId,
        itemId: existing?.itemId ?? idGenerator(),
        name: item.name,
        unit: item.unit,
        quantity: Math.max(0, item.restockTo - item.onHand),
        source: 'inventory',
        inventoryItemId: item.itemId,
        status: 'needed',
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      transaction.saveShoppingItem(shoppingItem);
    }
  };

  return {
    getWorkspace({ householdId: householdIdInput, query = '', inventoryQuery = '', status = 'all' }) {
      const householdId = normalizeHouseholdId(householdIdInput);
      const shoppingSearch = query.trim().toLocaleLowerCase();
      const inventorySearch = inventoryQuery.trim().toLocaleLowerCase();
      const workspace = repository.transaction(transaction => {
        synchronizeLowStockItems(transaction, householdId, clock.now());
        const inventory = transaction.listInventoryItems(householdId);
        const shoppingList = transaction.listShoppingItems(householdId);
        return { inventory, shoppingList };
      });
      const filteredInventory = workspace.inventory.filter(item => (
        inventorySearch.length === 0
        || item.name.toLocaleLowerCase().includes(inventorySearch)
        || item.unit.toLocaleLowerCase().includes(inventorySearch)
      ));
      const filteredItems = workspace.shoppingList.filter(item => (
        (status === 'all' || item.status === status)
        && (shoppingSearch.length === 0
          || item.name.toLocaleLowerCase().includes(shoppingSearch)
          || item.unit.toLocaleLowerCase().includes(shoppingSearch))
      ));
      const openProductIds = new Set(workspace.shoppingList
        .filter(item => item.status === 'needed' && item.inventoryItemId !== undefined)
        .map(item => item.inventoryItemId));
      return {
        inventory: filteredInventory,
        selectableProducts: filteredInventory.filter(item => !openProductIds.has(item.itemId)),
        shoppingList: filteredItems,
        lowStockCount: workspace.inventory.filter(item => item.onHand <= item.lowStockAt).length,
        neededCount: workspace.shoppingList.filter(item => item.status === 'needed').length,
      };
    },

    createInventoryItem(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const values = validateInventoryInput(input);
      return repository.transaction(transaction => {
        const timestamp = clock.now();
        const item: PantryInventoryItem = {
          householdId,
          itemId: idGenerator(),
          ...values,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        transaction.saveInventoryItem(item);
        synchronizeLowStockItems(transaction, householdId, timestamp);
        return item;
      });
    },

    updateInventoryItem(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const itemId = normalizeItemId(input.itemId);
      const values = validateInventoryInput(input);
      return repository.transaction(transaction => {
        const existing = transaction.findInventoryItem(householdId, itemId);
        if (existing === undefined) throw notFound();
        const updated: PantryInventoryItem = {
          ...existing,
          ...values,
          updatedAt: clock.now(),
        };
        transaction.saveInventoryItem(updated);
        synchronizeLowStockItems(transaction, householdId, updated.updatedAt);
        return updated;
      });
    },

    selectInventoryProduct({ householdId: householdIdInput, inventoryItemId: inventoryItemIdInput, quantity }) {
      const householdId = normalizeHouseholdId(householdIdInput);
      const inventoryItemId = normalizeInventoryItemId(inventoryItemIdInput);
      assertPositiveQuantity(quantity, 'quantity');
      return repository.transaction(transaction => {
        const timestamp = clock.now();
        synchronizeLowStockItems(transaction, householdId, timestamp);
        const inventoryItem = transaction.findInventoryItem(householdId, inventoryItemId);
        if (inventoryItem === undefined) throw notFound();
        const alreadyRequested = transaction.listShoppingItems(householdId).some(item => (
          item.status === 'needed' && item.inventoryItemId === inventoryItemId
        ));
        if (alreadyRequested) throw conflict('This product is already on the shopping list.');

        const shoppingItem: ShoppingListItem = {
          householdId,
          itemId: idGenerator(),
          name: inventoryItem.name,
          unit: inventoryItem.unit,
          quantity,
          source: 'manual',
          inventoryItemId: inventoryItem.itemId,
          status: 'needed',
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        transaction.saveShoppingItem(shoppingItem);
        return shoppingItem;
      });
    },

    createManualShoppingItem(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const values = validateManualItemInput(input);
      return repository.transaction(transaction => {
        const timestamp = clock.now();
        const item: ShoppingListItem = {
          householdId,
          itemId: idGenerator(),
          ...values,
          source: 'manual',
          status: 'needed',
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        transaction.saveShoppingItem(item);
        return item;
      });
    },

    updateManualShoppingItem(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const itemId = normalizeItemId(input.itemId);
      const values = validateManualItemInput(input);
      return repository.transaction(transaction => {
        const existing = transaction.findShoppingItem(householdId, itemId);
        if (existing === undefined) throw notFound();
        if (existing.source !== 'manual') {
          throw conflict('Inventory shopping quantities are controlled by their inventory item.');
        }
        if (existing.status !== 'needed') {
          throw conflict('Purchased items cannot be edited.');
        }
        if (existing.inventoryItemId !== undefined
          && (values.name !== existing.name || values.unit !== existing.unit)) {
          throw conflict('Selected product name and unit cannot be changed here.');
        }
        const updated: ShoppingListItem = {
          ...existing,
          ...values,
          updatedAt: clock.now(),
        };
        transaction.saveShoppingItem(updated);
        return updated;
      });
    },

    purchaseShoppingItem({ householdId: householdIdInput, itemId: itemIdInput }) {
      const householdId = normalizeHouseholdId(householdIdInput);
      const itemId = normalizeItemId(itemIdInput);
      return repository.transaction(transaction => {
        const timestamp = clock.now();
        synchronizeLowStockItems(transaction, householdId, timestamp);
        const item = transaction.findShoppingItem(householdId, itemId);
        if (item === undefined) throw notFound();
        if (item.status !== 'needed') throw conflict('This item has already been purchased.');

        let quantity = item.quantity;
        if (item.source === 'inventory') {
          const inventoryItemId = item.inventoryItemId;
          if (inventoryItemId === undefined) throw notFound();
          const inventoryItem = transaction.findInventoryItem(householdId, inventoryItemId);
          if (inventoryItem === undefined) throw notFound();
          quantity = Math.max(0, inventoryItem.restockTo - inventoryItem.onHand);
          if (quantity <= 0) throw conflict('This inventory item no longer needs restocking.');
          transaction.saveInventoryItem({
            ...inventoryItem,
            onHand: inventoryItem.onHand + quantity,
            updatedAt: timestamp,
          });
        } else if (item.inventoryItemId !== undefined) {
          const inventoryItem = transaction.findInventoryItem(householdId, item.inventoryItemId);
          if (inventoryItem === undefined) throw notFound();
          const onHand = inventoryItem.onHand + item.quantity;
          if (!Number.isFinite(onHand)) throw conflict('That purchase quantity is too large to add to inventory.');
          transaction.saveInventoryItem({
            ...inventoryItem,
            onHand,
            updatedAt: timestamp,
          });
        }

        const purchased: ShoppingListItem = {
          ...item,
          quantity,
          status: 'purchased',
          updatedAt: timestamp,
          purchasedAt: timestamp,
        };
        transaction.saveShoppingItem(purchased);
        return purchased;
      });
    },

    removeManualShoppingItem({ householdId: householdIdInput, itemId: itemIdInput }) {
      const householdId = normalizeHouseholdId(householdIdInput);
      const itemId = normalizeItemId(itemIdInput);
      return repository.transaction(transaction => {
        const existing = transaction.findShoppingItem(householdId, itemId);
        if (existing === undefined) throw notFound();
        if (existing.source !== 'manual') {
          throw conflict('Remove inventory shopping items by updating their inventory stock.');
        }
        transaction.deleteShoppingItem(householdId, itemId);
        return { itemId };
      });
    },
  };
}
