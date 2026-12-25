import { randomUUID } from 'node:crypto';
import {
  householdInventoryDaysUntilExpiry,
  householdInventoryExpiryStateOn,
  isValidHouseholdInventoryDate,
} from '@family-platform/domain';
import type {
  Clock,
  InventoryShoppingWorkspace,
  PantryExpiryAlert,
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
  /** Omit to leave unchanged on update; null or blank clears it. */
  readonly location?: string | null | undefined;
  /** YYYY-MM-DD. Omit to leave unchanged on update; null or blank clears it. */
  readonly expiresOn?: string | null | undefined;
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
  /** Limits inventory and expiry alerts to one storage location. */
  readonly location?: string;
  readonly status?: ShoppingListFilterStatus;
}

export interface InventoryShoppingService {
  getWorkspace(input: GetInventoryShoppingWorkspaceInput): InventoryShoppingWorkspace;
  createInventoryItem(input: { readonly householdId: string } & InventoryItemInput): PantryInventoryItem;
  updateInventoryItem(
    input: { readonly householdId: string; readonly itemId: string } & InventoryItemInput,
  ): PantryInventoryItem;
  /** Takes used-up stock off the on-hand quantity; never below zero. */
  consumeInventoryItem(input: {
    readonly householdId: string;
    readonly itemId: string;
    readonly quantity: number;
  }): PantryInventoryItem;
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
  if (normalized.length === 0) throw new InventoryShoppingError('invalid_input', '缺少家庭資料。');
  return normalized;
};

const normalizeItemId = (value: string): string => {
  const normalized = value.trim();
  if (normalized.length === 0) throw new InventoryShoppingError('invalid_input', '請選擇項目。');
  return normalized;
};

const normalizeInventoryItemId = (value: string): string => {
  const normalized = value.trim();
  if (normalized.length === 0) {
    throw new InventoryShoppingError('invalid_input', '請選擇庫存品項。');
  }
  return normalized;
};

const normalizeText = (value: string, label: string, maxLength: number): string => {
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maxLength) {
    throw new InventoryShoppingError('invalid_input', `請輸入${label}（1 到 ${maxLength} 個字）。`);
  }
  return normalized;
};

const assertNonNegativeQuantity = (value: number, label: string): void => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new InventoryShoppingError('invalid_input', `${label}必須是 0 以上的數字。`);
  }
};

const assertPositiveQuantity = (value: number, label: string): void => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new InventoryShoppingError('invalid_input', `${label}必須是大於 0 的數字。`);
  }
};

const normalizeLocation = (value: string | null): string | undefined => {
  const location = value?.trim() ?? '';
  return location === '' ? undefined : normalizeText(location, '存放位置', 100);
};

const normalizeExpiry = (value: string | null): string | undefined => {
  const expiresOn = value?.trim() ?? '';
  if (expiresOn === '') return undefined;
  if (!isValidHouseholdInventoryDate(expiresOn)) {
    throw new InventoryShoppingError('invalid_input', '到期日必須是有效日期（YYYY-MM-DD）。');
  }
  return expiresOn;
};

const resolveStorageDetails = (
  input: Pick<InventoryItemInput, 'location' | 'expiresOn'>,
  existing?: PantryInventoryItem,
): Pick<PantryInventoryItem, 'location' | 'expiresOn'> => {
  const location = input.location === undefined ? existing?.location : normalizeLocation(input.location);
  const expiresOn = input.expiresOn === undefined ? existing?.expiresOn : normalizeExpiry(input.expiresOn);
  return {
    ...(location === undefined ? {} : { location }),
    ...(expiresOn === undefined ? {} : { expiresOn }),
  };
};

/** Drops binary floating-point dust so using 0.1 three times empties 0.3. */
const roundStock = (value: number): number => Number(value.toFixed(9));

/** The date on the wall where the server runs, which is the family's own day. */
const localCalendarDate = (timestamp: number): string => {
  const date = new Date(timestamp);
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
};

/** Out-of-stock items never alert: there is nothing left to expire. */
const collectExpiryAlerts = (inventory: readonly PantryInventoryItem[], today: string): PantryExpiryAlert[] =>
  inventory.flatMap((item): PantryExpiryAlert[] => {
    if (item.expiresOn === undefined || item.onHand <= 0) return [];
    const state = householdInventoryExpiryStateOn(item.expiresOn, today);
    return state === 'expired' || state === 'due_soon'
      ? [{ item, state, daysUntilExpiry: householdInventoryDaysUntilExpiry(item.expiresOn, today) }]
      : [];
  }).sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry);

const validateInventoryInput = (
  input: InventoryItemInput,
): Pick<PantryInventoryItem, 'name' | 'unit' | 'onHand' | 'lowStockAt' | 'restockTo'> => {
  const name = normalizeText(input.name, '品名', 100);
  const unit = normalizeText(input.unit, '單位', 24);
  assertNonNegativeQuantity(input.onHand, '現有數量');
  assertNonNegativeQuantity(input.lowStockAt, '低庫存門檻');
  assertPositiveQuantity(input.restockTo, '補貨目標');
  if (input.restockTo <= input.lowStockAt) {
    throw new InventoryShoppingError('invalid_input', '補貨目標必須大於低庫存門檻。');
  }
  return { name, unit, onHand: input.onHand, lowStockAt: input.lowStockAt, restockTo: input.restockTo };
};

const validateManualItemInput = (input: ManualShoppingItemInput): ManualShoppingItemInput => ({
  name: normalizeText(input.name, '品名', 100),
  unit: normalizeText(input.unit, '單位', 24),
  quantity: (() => {
    assertPositiveQuantity(input.quantity, '數量');
    return input.quantity;
  })(),
});

const notFound = (): InventoryShoppingError =>
  new InventoryShoppingError('not_found', '找不到這個品項，可能已被移除。');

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
    getWorkspace({ householdId: householdIdInput, query = '', inventoryQuery = '', location = '', status = 'all' }) {
      const householdId = normalizeHouseholdId(householdIdInput);
      const shoppingSearch = query.trim().toLocaleLowerCase();
      const inventorySearch = inventoryQuery.trim().toLocaleLowerCase();
      const selectedLocation = location.trim();
      const now = clock.now();
      const workspace = repository.transaction(transaction => {
        synchronizeLowStockItems(transaction, householdId, now);
        const inventory = transaction.listInventoryItems(householdId);
        const shoppingList = transaction.listShoppingItems(householdId);
        return { inventory, shoppingList };
      });
      const inventoryAtLocation = selectedLocation === ''
        ? workspace.inventory
        : workspace.inventory.filter(item => item.location === selectedLocation);
      const filteredInventory = inventoryAtLocation.filter(item => (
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
        expiryAlerts: collectExpiryAlerts(inventoryAtLocation, localCalendarDate(now)),
        locations: [...new Set(workspace.inventory.flatMap(item => item.location ?? []))]
          .sort((a, b) => a.localeCompare(b, 'zh-Hant')),
        shoppingList: filteredItems,
        lowStockCount: workspace.inventory.filter(item => item.onHand <= item.lowStockAt).length,
        neededCount: workspace.shoppingList.filter(item => item.status === 'needed').length,
      };
    },

    createInventoryItem(input) {
      const householdId = normalizeHouseholdId(input.householdId);
      const values = { ...validateInventoryInput(input), ...resolveStorageDetails(input) };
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
        const { location: _location, expiresOn: _expiresOn, ...kept } = existing;
        const updated: PantryInventoryItem = {
          ...kept,
          ...values,
          ...resolveStorageDetails(input, existing),
          updatedAt: clock.now(),
        };
        transaction.saveInventoryItem(updated);
        synchronizeLowStockItems(transaction, householdId, updated.updatedAt);
        return updated;
      });
    },

    consumeInventoryItem({ householdId: householdIdInput, itemId: itemIdInput, quantity }) {
      const householdId = normalizeHouseholdId(householdIdInput);
      const itemId = normalizeInventoryItemId(itemIdInput);
      assertPositiveQuantity(quantity, '用量');
      return repository.transaction(transaction => {
        const existing = transaction.findInventoryItem(householdId, itemId);
        if (existing === undefined) throw notFound();
        const onHand = roundStock(existing.onHand - quantity);
        if (onHand < 0) {
          throw conflict(`「${existing.name}」只剩 ${roundStock(existing.onHand)} ${existing.unit}，不能扣掉 ${quantity} ${existing.unit}。`);
        }
        const consumed: PantryInventoryItem = {
          ...existing,
          onHand: Math.max(0, onHand),
          updatedAt: clock.now(),
        };
        transaction.saveInventoryItem(consumed);
        synchronizeLowStockItems(transaction, householdId, consumed.updatedAt);
        return consumed;
      });
    },

    selectInventoryProduct({ householdId: householdIdInput, inventoryItemId: inventoryItemIdInput, quantity }) {
      const householdId = normalizeHouseholdId(householdIdInput);
      const inventoryItemId = normalizeInventoryItemId(inventoryItemIdInput);
      assertPositiveQuantity(quantity, '數量');
      return repository.transaction(transaction => {
        const timestamp = clock.now();
        synchronizeLowStockItems(transaction, householdId, timestamp);
        const inventoryItem = transaction.findInventoryItem(householdId, inventoryItemId);
        if (inventoryItem === undefined) throw notFound();
        const alreadyRequested = transaction.listShoppingItems(householdId).some(item => (
          item.status === 'needed' && item.inventoryItemId === inventoryItemId
        ));
        if (alreadyRequested) throw conflict('這個品項已經在採購清單上。');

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
          throw conflict('這是低庫存自動加入的項目，數量由庫存決定，不能在這裡修改。');
        }
        if (existing.status !== 'needed') {
          throw conflict('已購買的項目不能修改。');
        }
        if (existing.inventoryItemId !== undefined
          && (values.name !== existing.name || values.unit !== existing.unit)) {
          throw conflict('從庫存選取的品項，不能在這裡改名稱或單位。');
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
        if (item.status !== 'needed') throw conflict('這個項目已經買過了。');

        let quantity = item.quantity;
        if (item.source === 'inventory') {
          const inventoryItemId = item.inventoryItemId;
          if (inventoryItemId === undefined) throw notFound();
          const inventoryItem = transaction.findInventoryItem(householdId, inventoryItemId);
          if (inventoryItem === undefined) throw notFound();
          quantity = Math.max(0, inventoryItem.restockTo - inventoryItem.onHand);
          if (quantity <= 0) throw conflict('這個品項已經不需要補貨。');
          transaction.saveInventoryItem({
            ...inventoryItem,
            onHand: inventoryItem.onHand + quantity,
            updatedAt: timestamp,
          });
        } else if (item.inventoryItemId !== undefined) {
          const inventoryItem = transaction.findInventoryItem(householdId, item.inventoryItemId);
          if (inventoryItem === undefined) throw notFound();
          const onHand = inventoryItem.onHand + item.quantity;
          if (!Number.isFinite(onHand)) throw conflict('購買數量太大，無法加進庫存。');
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
          throw conflict('這是低庫存自動加入的項目，請改為更新庫存數量。');
        }
        transaction.deleteShoppingItem(householdId, itemId);
        return { itemId };
      });
    },
  };
}
