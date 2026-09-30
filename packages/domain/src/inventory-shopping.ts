export interface PantryInventoryItem {
  readonly householdId: string;
  readonly itemId: string;
  readonly name: string;
  readonly unit: string;
  readonly onHand: number;
  readonly lowStockAt: number;
  readonly restockTo: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type ShoppingListSource = 'inventory' | 'manual';
export type ShoppingListStatus = 'needed' | 'purchased';

export interface ShoppingListItem {
  readonly householdId: string;
  readonly itemId: string;
  readonly name: string;
  readonly unit: string;
  readonly quantity: number;
  readonly source: ShoppingListSource;
  readonly inventoryItemId?: string;
  readonly status: ShoppingListStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly purchasedAt?: number;
}

export interface InventoryShoppingWorkspace {
  readonly inventory: readonly PantryInventoryItem[];
  readonly shoppingList: readonly ShoppingListItem[];
  readonly lowStockCount: number;
  readonly neededCount: number;
}
