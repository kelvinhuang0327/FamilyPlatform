import type { HouseholdId } from './household.js';

export type HouseholdInventoryItemId = string;

export type HouseholdInventoryExpiryState =
  | 'none'
  | 'normal'
  | 'due_soon'
  | 'expired';

/** The persisted fields for one household-owned inventory item. */
export interface HouseholdInventoryItemRecord {
  readonly id: HouseholdInventoryItemId;
  readonly householdId: HouseholdId;
  readonly name: string;
  readonly location?: string;
  readonly quantity: number;
  readonly minimumQuantity: number;
  readonly expiresOn?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** A household inventory item with read-time stock and expiry projections. */
export interface HouseholdInventoryItem extends HouseholdInventoryItemRecord {
  readonly lowStock: boolean;
  readonly expiryState: HouseholdInventoryExpiryState;
}

export interface HouseholdInventoryItemInput {
  readonly name: string;
  readonly location?: string | null | undefined;
  readonly quantity: number;
  readonly minimumQuantity: number;
  readonly expiresOn?: string | null | undefined;
}

export interface HouseholdInventoryItemChanges {
  readonly name?: string | undefined;
  readonly location?: string | null | undefined;
  readonly quantity?: number | undefined;
  readonly minimumQuantity?: number | undefined;
  readonly expiresOn?: string | null | undefined;
}

export const HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS = 5;
