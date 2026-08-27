import type { HouseholdId } from './household.js';
import type { HouseholdInventoryItemId } from './household-inventory.js';

export type HouseholdShoppingListItemId = string;

/** One persisted replenishment request owned by a household. */
export interface HouseholdShoppingListItemRecord {
  readonly id: HouseholdShoppingListItemId;
  readonly householdId: HouseholdId;
  readonly sourceInventoryItemId: HouseholdInventoryItemId;
  readonly itemName: string;
  readonly requestedQuantity: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type HouseholdShoppingListItem = HouseholdShoppingListItemRecord;
