import type {
  HouseholdInventoryItemChanges,
  HouseholdInventoryItemInput,
} from '@family-platform/domain';

export class HouseholdInventoryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HouseholdInventoryValidationError';
    delete this.stack;
  }
}

const invalid = (message: string): HouseholdInventoryValidationError =>
  new HouseholdInventoryValidationError(message);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOnlyKeys = (
  value: Record<string, unknown>,
  allowedKeys: readonly string[],
): boolean => Object.keys(value).every(key => allowedKeys.includes(key));

const normalizeName = (value: unknown): string => {
  if (typeof value !== 'string') throw invalid('name must be a non-empty string.');
  const name = value.trim();
  if (name.length === 0) throw invalid('name must be a non-empty string.');
  return name;
};

const normalizeOptionalText = (
  value: unknown,
  fieldName: string,
): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalid(`${fieldName} must be a string when present.`);
  const normalized = value.trim();
  return normalized.length === 0 ? undefined : normalized;
};

const normalizeQuantity = (value: unknown, fieldName: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw invalid(`${fieldName} must be finite and greater than or equal to zero.`);
  }
  return value;
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isValidHouseholdInventoryDate = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const match = DATE_PATTERN.exec(value);
  if (match === null) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
};

const normalizeExpiry = (value: unknown): string | undefined => {
  const expiresOn = normalizeOptionalText(value, 'expiresOn');
  if (expiresOn !== undefined && !isValidHouseholdInventoryDate(expiresOn)) {
    throw invalid('expiresOn must be a valid date in YYYY-MM-DD format.');
  }
  return expiresOn;
};

export interface NormalizedHouseholdInventoryItemInput {
  readonly name: string;
  readonly location?: string;
  readonly quantity: number;
  readonly minimumQuantity: number;
  readonly expiresOn?: string;
}

export function normalizeHouseholdInventoryItemInput(
  input: HouseholdInventoryItemInput,
): NormalizedHouseholdInventoryItemInput {
  if (!isPlainObject(input)
    || !hasOnlyKeys(input, ['name', 'location', 'quantity', 'minimumQuantity', 'expiresOn'])
    || !Object.hasOwn(input, 'name')
    || !Object.hasOwn(input, 'quantity')
    || !Object.hasOwn(input, 'minimumQuantity')) {
    throw invalid('A complete household inventory item is required.');
  }

  const name = normalizeName(input.name);
  const location = normalizeOptionalText(input.location, 'location');
  const quantity = normalizeQuantity(input.quantity, 'quantity');
  const minimumQuantity = normalizeQuantity(input.minimumQuantity, 'minimumQuantity');
  const expiresOn = normalizeExpiry(input.expiresOn);

  return {
    name,
    ...(location === undefined ? {} : { location }),
    quantity,
    minimumQuantity,
    ...(expiresOn === undefined ? {} : { expiresOn }),
  };
}

export interface NormalizedHouseholdInventoryItemChanges {
  readonly name?: string | undefined;
  readonly location?: string | undefined;
  readonly quantity?: number | undefined;
  readonly minimumQuantity?: number | undefined;
  readonly expiresOn?: string | undefined;
}

export function normalizeHouseholdInventoryItemChanges(
  changes: HouseholdInventoryItemChanges,
): NormalizedHouseholdInventoryItemChanges {
  if (!isPlainObject(changes)
    || !hasOnlyKeys(changes, ['name', 'location', 'quantity', 'minimumQuantity', 'expiresOn'])
    || Object.keys(changes).length === 0) {
    throw invalid('At least one household inventory field must be updated.');
  }

  const normalized: {
    name?: string | undefined;
    location?: string | undefined;
    quantity?: number | undefined;
    minimumQuantity?: number | undefined;
    expiresOn?: string | undefined;
  } = {};

  if (Object.hasOwn(changes, 'name')) normalized.name = normalizeName(changes.name);
  if (Object.hasOwn(changes, 'location')) normalized.location = normalizeOptionalText(changes.location, 'location');
  if (Object.hasOwn(changes, 'quantity')) normalized.quantity = normalizeQuantity(changes.quantity, 'quantity');
  if (Object.hasOwn(changes, 'minimumQuantity')) {
    normalized.minimumQuantity = normalizeQuantity(changes.minimumQuantity, 'minimumQuantity');
  }
  if (Object.hasOwn(changes, 'expiresOn')) normalized.expiresOn = normalizeExpiry(changes.expiresOn);

  return normalized;
}
