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
  /** Where the item is kept, e.g. a fridge or cupboard. */
  readonly location?: string;
  /** Calendar date (YYYY-MM-DD) the item expires on. */
  readonly expiresOn?: string;
}

/** An in-stock item that has expired or expires within the due-soon window. */
export interface PantryExpiryAlert {
  readonly item: PantryInventoryItem;
  readonly state: 'expired' | 'due_soon';
  /** Negative once expired, 0 on the expiry date itself. */
  readonly daysUntilExpiry: number;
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
  /** Links low-stock requests and user-selected inventory products to their tracked product. */
  readonly inventoryItemId?: string;
  readonly status: ShoppingListStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly purchasedAt?: number;
}

export interface InventoryShoppingWorkspace {
  readonly inventory: readonly PantryInventoryItem[];
  readonly selectableProducts: readonly PantryInventoryItem[];
  /** Expired and due-soon items, soonest first; follows the location filter only. */
  readonly expiryAlerts: readonly PantryExpiryAlert[];
  /** Every location in use in the household, regardless of filters. */
  readonly locations: readonly string[];
  readonly shoppingList: readonly ShoppingListItem[];
  readonly lowStockCount: number;
  readonly neededCount: number;
}
