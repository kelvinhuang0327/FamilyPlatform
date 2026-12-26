import { isDeepStrictEqual } from 'node:util';
import type { PantryInventoryItem, ShoppingListItem } from '@family-platform/domain';
import { InventoryShoppingError } from './errors.js';
import type { InventoryShoppingRepositoryTransaction } from './repository.js';

/** How long a purchase or a use can be undone. */
export const UNDO_WINDOW_MS = 10 * 60 * 1000;
/** Kept past the window so a late or repeated press gets the real reason, then dropped. */
export const UNDO_RECORD_RETENTION_MS = 24 * 60 * 60 * 1000;

interface Change<T> {
  readonly before: T;
  readonly after: T;
}

/** The rows one press changed, exactly as they were before and after it. */
export type UndoChange =
  | {
    readonly kind: 'purchase';
    readonly shopping: Change<ShoppingListItem>;
    /** Absent for a manual item that is not linked to inventory. */
    readonly inventory?: Change<PantryInventoryItem>;
  }
  | {
    readonly kind: 'consume';
    readonly inventory: Change<PantryInventoryItem>;
    /** The product's automatic low-stock request before the use, if it had one. */
    readonly lowStockRequest?: ShoppingListItem;
  };

export interface UndoRecord {
  readonly householdId: string;
  readonly undoId: string;
  readonly performedAt: number;
  readonly undoneAt?: number;
  readonly change: UndoChange;
}

export const isWithinUndoWindow = ({ performedAt }: UndoRecord, now: number): boolean =>
  now - performedAt <= UNDO_WINDOW_MS;

const conflict = (message: string): InventoryShoppingError =>
  new InventoryShoppingError('conflict', message);

/** The stock an undo would write over, provided nobody has touched it since. */
const assertStockUnchanged = (
  transaction: InventoryShoppingRepositoryTransaction,
  { after }: Change<PantryInventoryItem>,
): string => {
  const current = transaction.findInventoryItem(after.householdId, after.itemId);
  if (current === undefined) throw conflict(`「${after.name}」已經被刪除，不能復原。`);
  const stock = `現在有 ${Number(current.onHand.toFixed(9))} ${current.unit}`;
  if (!isDeepStrictEqual(current, after)) {
    throw conflict(`「${current.name}」之後又被改過，${stock}，所以沒有復原。需要的話請直接修改數量。`);
  }
  return stock;
};

/**
 * Puts back every row a purchase or a use changed, or throws without writing
 * when any of them has been changed since. The only later change it sets aside
 * is an automatic low-stock request, which is derived from the stock.
 */
export const revertChange = (
  transaction: InventoryShoppingRepositoryTransaction,
  change: UndoChange,
): void => {
  const { householdId } = change.kind === 'purchase' ? change.shopping.before : change.inventory.before;
  const stock = change.inventory === undefined ? undefined : assertStockUnchanged(transaction, change.inventory);
  const openRequest = change.inventory === undefined
    ? undefined
    : transaction.listOpenShoppingItems(householdId)
      .find(item => item.inventoryItemId === change.inventory?.before.itemId);

  let request: ShoppingListItem | undefined;
  if (change.kind === 'purchase') {
    const { before, after } = change.shopping;
    const current = transaction.findShoppingItem(householdId, after.itemId);
    if (current === undefined) throw conflict(`「${after.name}」的購買紀錄已經被移除，不能復原。`);
    if (!isDeepStrictEqual(current, after)) throw conflict(`「${after.name}」的購買紀錄之後又被改過，所以沒有復原。`);
    if (openRequest?.source === 'manual') {
      throw conflict(`「${after.name}」之後又被加入採購清單，${stock}，所以沒有復原。請先移除清單上的那一筆。`);
    }
    request = before;
  } else if (openRequest?.source !== 'manual') {
    request = change.lowStockRequest;
  }

  if (openRequest?.source === 'inventory' && openRequest.itemId !== request?.itemId) {
    transaction.deleteShoppingItem(householdId, openRequest.itemId);
  }
  if (change.inventory !== undefined) transaction.saveInventoryItem(change.inventory.before);
  if (request !== undefined) transaction.saveShoppingItem(request);
};
