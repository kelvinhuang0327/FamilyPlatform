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

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const calendarDay = (value: unknown): number | undefined => {
  if (typeof value !== 'string') return undefined;
  const match = DATE_PATTERN.exec(value);
  if (match === null) return undefined;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
    ? date.getTime() / DAY_MS
    : undefined;
};

/** A real calendar date written as YYYY-MM-DD. */
export const isValidHouseholdInventoryDate = (value: unknown): value is string =>
  calendarDay(value) !== undefined;

/** Whole calendar days from `today` until `expiresOn`; negative once it has passed. */
export const householdInventoryDaysUntilExpiry = (expiresOn: string, today: string): number => {
  const expiryDay = calendarDay(expiresOn);
  const currentDay = calendarDay(today);
  if (expiryDay === undefined || currentDay === undefined) {
    throw new TypeError('Household Inventory expiry date must be valid.');
  }
  return expiryDay - currentDay;
};

/** The single expiry rule shared by every inventory surface. */
export const householdInventoryExpiryStateOn = (
  expiresOn: string | undefined,
  today: string,
  dueSoonDays = HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS,
): HouseholdInventoryExpiryState => {
  if (expiresOn === undefined) return 'none';
  const difference = householdInventoryDaysUntilExpiry(expiresOn, today);
  if (difference < 0) return 'expired';
  return difference <= dueSoonDays ? 'due_soon' : 'normal';
};
