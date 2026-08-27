import type {
  Clock,
  HouseholdInventoryExpiryState,
  HouseholdInventoryItem,
  HouseholdInventoryItemRecord,
} from '@family-platform/domain';
import { HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS } from '@family-platform/domain';
import { isValidHouseholdInventoryDate } from './validation.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const readNow = (clockOrNow: Clock | number): number => {
  const now = typeof clockOrNow === 'number' ? clockOrNow : clockOrNow.now();
  if (!Number.isFinite(now)) throw new TypeError('Household Inventory clock must return a finite timestamp.');
  return now;
};

const dateToUtcDay = (date: string): number => {
  if (!isValidHouseholdInventoryDate(date)) {
    throw new TypeError('Household Inventory expiry date must be valid.');
  }
  const [yearText, monthText, dayText] = date.split('-');
  const parsed = new Date(0);
  parsed.setUTCHours(0, 0, 0, 0);
  parsed.setUTCFullYear(Number(yearText), Number(monthText) - 1, Number(dayText));
  return Math.floor(parsed.getTime() / DAY_MS);
};

const nowToUtcDay = (now: number): number => {
  const isoDate = new Date(now).toISOString().slice(0, 10);
  return dateToUtcDay(isoDate);
};

export function calculateHouseholdInventoryExpiryState(
  expiresOn: string | undefined,
  clockOrNow: Clock | number,
  dueSoonDays = HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS,
): HouseholdInventoryExpiryState {
  if (!Number.isSafeInteger(dueSoonDays) || dueSoonDays < 0) {
    throw new TypeError('Household Inventory due-soon days must be a non-negative safe integer.');
  }
  if (expiresOn === undefined) return 'none';

  const difference = dateToUtcDay(expiresOn) - nowToUtcDay(readNow(clockOrNow));
  if (difference < 0) return 'expired';
  if (difference <= dueSoonDays) return 'due_soon';
  return 'normal';
}

export function projectHouseholdInventoryItem(
  record: HouseholdInventoryItemRecord,
  clockOrNow: Clock | number,
  dueSoonDays = HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS,
): HouseholdInventoryItem {
  return {
    ...record,
    lowStock: record.quantity < record.minimumQuantity,
    expiryState: calculateHouseholdInventoryExpiryState(record.expiresOn, clockOrNow, dueSoonDays),
  };
}
