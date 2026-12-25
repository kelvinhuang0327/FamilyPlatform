import type {
  Clock,
  HouseholdInventoryExpiryState,
  HouseholdInventoryItem,
  HouseholdInventoryItemRecord,
} from '@family-platform/domain';
import {
  HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS,
  householdInventoryExpiryStateOn,
} from '@family-platform/domain';

const readNow = (clockOrNow: Clock | number): number => {
  const now = typeof clockOrNow === 'number' ? clockOrNow : clockOrNow.now();
  if (!Number.isFinite(now)) throw new TypeError('Household Inventory clock must return a finite timestamp.');
  return now;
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

  const utcToday = new Date(readNow(clockOrNow)).toISOString().slice(0, 10);
  return householdInventoryExpiryStateOn(expiresOn, utcToday, dueSoonDays);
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
