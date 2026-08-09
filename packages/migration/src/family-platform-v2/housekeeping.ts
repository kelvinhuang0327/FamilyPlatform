import {
  FAMILY_PLATFORM_BACKUP_FORMAT,
  FAMILY_PLATFORM_BACKUP_VERSION,
} from './envelope.js';

export type HousekeepingCleaningType =
  | 'checkout'
  | 'vacant'
  | 'stay'
  | 'stay_deep'
  | 'stay_bedding'
  | 'public'
  | 'simple_stay'
  | 'maintenance';

export type HousekeepingRecordStatus = 'pending' | 'confirmed' | 'audited';

export interface HousekeepingRoomDetailV2 {
  no: string;
  roomNumber: string;
  disinfectionTime: string;
  entryTime: string;
  exitTime: string;
  pillowcase: number;
  bedSheet: number;
  duvetCover: number;
  largeTowel: number;
  mediumTowel: number;
  footCloth: number;
  blanket: number;
  audited: boolean;
  cleaningType: HousekeepingCleaningType;
  hasReservationMark?: boolean;
  colorIndicator?: 'red' | 'normal';
}

export interface HousekeepingDailySummaryV2 {
  checkout: number;
  stay: number;
  simple_stay: number;
  maintenance: number;
  roomChange?: number;
  deepClean?: number;
  beddingChange?: number;
  publicClean?: number;
  notes?: string;
}

export interface HousekeepingRecordV2 {
  id: string;
  housekeeperName: string;
  date: string;
  rooms: HousekeepingRoomDetailV2[];
  totalBonus: number;
  status: HousekeepingRecordStatus;
  imageUrl?: string;
  dailySummary?: HousekeepingDailySummaryV2;
  createdAt: number;
  updatedAt?: string;
}

export interface HousekeepingRoomBonusConfigV2 {
  roomNumber: string;
  checkout: number;
  vacant: number;
  stay: number;
  stayDeep: number;
  stayBedding: number;
  public: number;
}

export interface HousekeepingDefaultRatesV2 {
  checkout: number;
  vacant: number;
  stay: number;
  stayDeep: number;
  stayBedding: number;
  public: number;
}

export interface HousekeepingRoomTypeV2 {
  id: string;
  name: string;
  ratios: {
    checkout: number;
    vacant?: number;
    stay: number;
    stay_deep?: number;
    stay_bedding?: number;
    public?: number;
    simple_stay: number;
    maintenance: number;
  };
}

export interface HousekeepingSettingsV2 {
  baseRate: number;
  bonusPerRoom: number;
  defaultRates: HousekeepingDefaultRatesV2;
  roomBonusConfigs: HousekeepingRoomBonusConfigV2[];
  roomTypes: HousekeepingRoomTypeV2[];
  roomMapping: Record<string, string>;
  standardCheckoutCount: number;
}

export interface HousekeepingDomainSourceV2 {
  records: unknown;
  settings: unknown;
  [key: string]: unknown;
}

export interface HousekeepingBackupEnvelopeV2 {
  format: typeof FAMILY_PLATFORM_BACKUP_FORMAT;
  version: typeof FAMILY_PLATFORM_BACKUP_VERSION;
  createdAt: number;
  includedDomains: string[];
  domains: {
    housekeeping: HousekeepingDomainSourceV2;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type HousekeepingValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; messages: string[] };

export type HousekeepingEnvelopeReadResult =
  | { ok: true; envelope: HousekeepingBackupEnvelopeV2; issues: [] }
  | { ok: false; issues: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean => {
  const allowed = new Set([...required, ...optional]);
  return required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => allowed.has(key));
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value === value.trim();

const isString = (value: unknown): value is string => typeof value === 'string';

const isCalendarDate = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const match = /^(?!0000)(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return month >= 1 && month <= 12 && day >= 1 && day <= (monthLengths[month - 1] ?? 0);
};

const isCleaningType = (value: unknown): value is HousekeepingCleaningType =>
  value === 'checkout'
  || value === 'vacant'
  || value === 'stay'
  || value === 'stay_deep'
  || value === 'stay_bedding'
  || value === 'public'
  || value === 'simple_stay'
  || value === 'maintenance';

const validateRoom = (
  input: unknown,
  path: string,
): HousekeepingValidationResult<HousekeepingRoomDetailV2> => {
  if (!isRecord(input)) return { ok: false, messages: [path + ' must be an object.'] };
  const messages: string[] = [];
  if (!hasOnlyKeys(input, [
    'no',
    'roomNumber',
    'disinfectionTime',
    'entryTime',
    'exitTime',
    'pillowcase',
    'bedSheet',
    'duvetCover',
    'largeTowel',
    'mediumTowel',
    'footCloth',
    'blanket',
    'audited',
    'cleaningType',
  ], ['hasReservationMark', 'colorIndicator'])) {
    messages.push(path + ' contains unsupported fields.');
  }
  for (const field of ['no', 'roomNumber', 'disinfectionTime', 'entryTime', 'exitTime']) {
    if (!isString(input[field])) messages.push(path + '.' + field + ' must be a string.');
  }
  for (const field of [
    'pillowcase',
    'bedSheet',
    'duvetCover',
    'largeTowel',
    'mediumTowel',
    'footCloth',
    'blanket',
  ]) {
    if (!isFiniteNumber(input[field])) messages.push(path + '.' + field + ' must be finite.');
  }
  if (typeof input.audited !== 'boolean') messages.push(path + '.audited must be boolean.');
  if (!isCleaningType(input.cleaningType)) {
    messages.push(path + '.cleaningType is unsupported.');
  }
  if (input.hasReservationMark !== undefined && typeof input.hasReservationMark !== 'boolean') {
    messages.push(path + '.hasReservationMark must be boolean when present.');
  }
  if (input.colorIndicator !== undefined
    && input.colorIndicator !== 'red'
    && input.colorIndicator !== 'normal') {
    messages.push(path + '.colorIndicator is unsupported.');
  }
  return messages.length === 0
    ? { ok: true, value: input as unknown as HousekeepingRoomDetailV2 }
    : { ok: false, messages };
};

const validateDailySummary = (
  input: unknown,
  path: string,
): HousekeepingValidationResult<HousekeepingDailySummaryV2> => {
  if (!isRecord(input)) return { ok: false, messages: [path + ' must be an object.'] };
  const messages: string[] = [];
  if (!hasOnlyKeys(input, ['checkout', 'stay', 'simple_stay', 'maintenance'], [
    'roomChange',
    'deepClean',
    'beddingChange',
    'publicClean',
    'notes',
  ])) {
    messages.push(path + ' contains unsupported fields.');
  }
  for (const field of ['checkout', 'stay', 'simple_stay', 'maintenance']) {
    if (!isFiniteNumber(input[field])) messages.push(path + '.' + field + ' must be finite.');
  }
  for (const field of ['roomChange', 'deepClean', 'beddingChange', 'publicClean']) {
    if (input[field] !== undefined && !isFiniteNumber(input[field])) {
      messages.push(path + '.' + field + ' must be finite when present.');
    }
  }
  if (input.notes !== undefined && !isString(input.notes)) {
    messages.push(path + '.notes must be a string when present.');
  }
  return messages.length === 0
    ? { ok: true, value: input as unknown as HousekeepingDailySummaryV2 }
    : { ok: false, messages };
};

export function validateLegacyHousekeepingRecord(
  input: unknown,
): HousekeepingValidationResult<HousekeepingRecordV2> {
  if (!isRecord(input)) return { ok: false, messages: ['Housekeeping record must be an object.'] };
  const messages: string[] = [];
  if (!hasOnlyKeys(input, [
    'id',
    'housekeeperName',
    'date',
    'rooms',
    'totalBonus',
    'status',
    'createdAt',
  ], ['imageUrl', 'dailySummary', 'updatedAt'])) {
    messages.push('Housekeeping record contains unsupported fields.');
  }
  if (!isNonEmptyString(input.id)) messages.push('id must be a stable non-empty string.');
  if (!isNonEmptyString(input.housekeeperName)) {
    messages.push('housekeeperName must be a non-empty string.');
  }
  if (!isCalendarDate(input.date)) messages.push('date must be a real YYYY-MM-DD date.');
  if (!Array.isArray(input.rooms)) {
    messages.push('rooms must be an array.');
  } else {
    input.rooms.forEach((room, index) => {
      const result = validateRoom(room, '$.rooms[' + index + ']');
      if (!result.ok) messages.push(...result.messages);
    });
  }
  if (!isFiniteNumber(input.totalBonus)) messages.push('totalBonus must be finite.');
  if (input.status !== 'pending' && input.status !== 'confirmed' && input.status !== 'audited') {
    messages.push('status is unsupported.');
  }
  if (!isFiniteNumber(input.createdAt)) messages.push('createdAt must be finite.');
  if (input.imageUrl !== undefined && !isString(input.imageUrl)) {
    messages.push('imageUrl must be a string when present.');
  }
  if (input.updatedAt !== undefined && !isNonEmptyString(input.updatedAt)) {
    messages.push('updatedAt must be a non-empty string when present.');
  }
  if (input.dailySummary !== undefined) {
    const result = validateDailySummary(input.dailySummary, '$.dailySummary');
    if (!result.ok) messages.push(...result.messages);
  }
  return messages.length === 0
    ? { ok: true, value: input as unknown as HousekeepingRecordV2 }
    : { ok: false, messages };
}

const validateRoomBonusConfig = (
  input: unknown,
  path: string,
): HousekeepingValidationResult<HousekeepingRoomBonusConfigV2> => {
  if (!isRecord(input)) return { ok: false, messages: [path + ' must be an object.'] };
  const messages: string[] = [];
  if (!hasOnlyKeys(input, [
    'roomNumber',
    'checkout',
    'vacant',
    'stay',
    'stayDeep',
    'stayBedding',
    'public',
  ])) {
    messages.push(path + ' contains unsupported fields.');
  }
  if (!isNonEmptyString(input.roomNumber)) messages.push(path + '.roomNumber must be non-empty.');
  for (const field of ['checkout', 'vacant', 'stay', 'stayDeep', 'stayBedding', 'public']) {
    if (!isFiniteNumber(input[field])) messages.push(path + '.' + field + ' must be finite.');
  }
  return messages.length === 0
    ? { ok: true, value: input as unknown as HousekeepingRoomBonusConfigV2 }
    : { ok: false, messages };
};

const validateRoomType = (
  input: unknown,
  path: string,
): HousekeepingValidationResult<HousekeepingRoomTypeV2> => {
  if (!isRecord(input)) return { ok: false, messages: [path + ' must be an object.'] };
  const messages: string[] = [];
  if (!hasOnlyKeys(input, ['id', 'name', 'ratios'])) {
    messages.push(path + ' contains unsupported fields.');
  }
  if (!isNonEmptyString(input.id)) messages.push(path + '.id must be non-empty.');
  if (!isString(input.name)) messages.push(path + '.name must be a string.');
  if (!isRecord(input.ratios)) {
    messages.push(path + '.ratios must be an object.');
  } else {
    if (!hasOnlyKeys(input.ratios, ['checkout', 'stay', 'simple_stay', 'maintenance'], [
      'vacant',
      'stay_deep',
      'stay_bedding',
      'public',
    ])) {
      messages.push(path + '.ratios contains unsupported fields.');
    }
    for (const field of ['checkout', 'stay', 'simple_stay', 'maintenance']) {
      if (!isFiniteNumber(input.ratios[field])) {
        messages.push(path + '.ratios.' + field + ' must be finite.');
      }
    }
    for (const field of ['vacant', 'stay_deep', 'stay_bedding', 'public']) {
      if (input.ratios[field] !== undefined && !isFiniteNumber(input.ratios[field])) {
        messages.push(path + '.ratios.' + field + ' must be finite when present.');
      }
    }
  }
  return messages.length === 0
    ? { ok: true, value: input as unknown as HousekeepingRoomTypeV2 }
    : { ok: false, messages };
};

export function validateLegacyHousekeepingSettings(
  input: unknown,
): HousekeepingValidationResult<HousekeepingSettingsV2> {
  if (!isRecord(input)) return { ok: false, messages: ['Housekeeping settings must be an object.'] };
  const messages: string[] = [];
  if (!hasOnlyKeys(input, [
    'baseRate',
    'bonusPerRoom',
    'defaultRates',
    'roomBonusConfigs',
    'roomTypes',
    'roomMapping',
    'standardCheckoutCount',
  ])) {
    messages.push('Housekeeping settings contain unsupported fields.');
  }
  for (const field of ['baseRate', 'bonusPerRoom', 'standardCheckoutCount']) {
    if (!isFiniteNumber(input[field])) messages.push(field + ' must be finite.');
  }
  if (!isRecord(input.defaultRates)) {
    messages.push('defaultRates must be an object.');
  } else {
    if (!hasOnlyKeys(input.defaultRates, [
      'checkout',
      'vacant',
      'stay',
      'stayDeep',
      'stayBedding',
      'public',
    ])) {
      messages.push('defaultRates contains unsupported fields.');
    }
    for (const field of ['checkout', 'vacant', 'stay', 'stayDeep', 'stayBedding', 'public']) {
      if (!isFiniteNumber(input.defaultRates[field])) {
        messages.push('defaultRates.' + field + ' must be finite.');
      }
    }
  }
  if (!Array.isArray(input.roomBonusConfigs)) {
    messages.push('roomBonusConfigs must be an array.');
  } else {
    input.roomBonusConfigs.forEach((value, index) => {
      const result = validateRoomBonusConfig(value, '$.roomBonusConfigs[' + index + ']');
      if (!result.ok) messages.push(...result.messages);
    });
  }
  if (!Array.isArray(input.roomTypes)) {
    messages.push('roomTypes must be an array.');
  } else {
    input.roomTypes.forEach((value, index) => {
      const result = validateRoomType(value, '$.roomTypes[' + index + ']');
      if (!result.ok) messages.push(...result.messages);
    });
  }
  if (!isRecord(input.roomMapping)) {
    messages.push('roomMapping must be an object.');
  } else {
    for (const [roomNumber, roomTypeId] of Object.entries(input.roomMapping)) {
      if (!roomNumber.trim() || !isNonEmptyString(roomTypeId)) {
        messages.push('roomMapping entries must map non-empty room numbers to room type IDs.');
      }
    }
  }
  return messages.length === 0
    ? { ok: true, value: input as unknown as HousekeepingSettingsV2 }
    : { ok: false, messages };
}

export function readHousekeepingEnvelope(input: unknown): HousekeepingEnvelopeReadResult {
  if (!isRecord(input)) return { ok: false, issues: ['Backup must be an object.'] };
  const issues: string[] = [];
  if (input.format !== FAMILY_PLATFORM_BACKUP_FORMAT) {
    issues.push('Unsupported backup format.');
  }
  if (input.version !== FAMILY_PLATFORM_BACKUP_VERSION) {
    issues.push('Unsupported backup version.');
  }
  if (!isFiniteNumber(input.createdAt)) issues.push('Backup creation time must be finite.');
  if (!Array.isArray(input.includedDomains) || !input.includedDomains.includes('housekeeping')) {
    issues.push('Backup must declare the housekeeping domain.');
  }
  if (!isRecord(input.domains) || !isRecord(input.domains.housekeeping)) {
    issues.push('Backup must contain the housekeeping domain.');
  } else {
    const housekeeping = input.domains.housekeeping;
    if (!Array.isArray(housekeeping.records)) {
      issues.push('Housekeeping records must be an array.');
    }
    if (!isRecord(housekeeping.settings)) {
      issues.push('Housekeeping settings must be an object.');
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    envelope: input as unknown as HousekeepingBackupEnvelopeV2,
    issues: [],
  };
}
