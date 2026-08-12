import {
  validateLegacyHousekeepingRecord,
  type HousekeepingDailySummaryV2,
  type HousekeepingRoomDetailV2,
} from '../family-platform-v2/housekeeping.js';

export const HOUSEKEEPING_OCR_API_PATH = '/housekeeping/api/ocr';
export const HOUSEKEEPING_OCR_MAX_INPUT_BYTES = 128 * 1024;

export const HOUSEKEEPING_OCR_SUPPORTED_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
] as const;

export type HousekeepingOcrContentType =
  typeof HOUSEKEEPING_OCR_SUPPORTED_CONTENT_TYPES[number];

export interface HousekeepingOcrInput {
  readonly contentType: HousekeepingOcrContentType;
  readonly bytes: Uint8Array;
}

export interface HousekeepingOcrCandidate {
  readonly housekeeperName: string;
  readonly date: string;
  readonly rooms: readonly HousekeepingRoomDetailV2[];
  readonly dailySummary?: HousekeepingDailySummaryV2;
}

export interface HousekeepingOcrProvider {
  extract(input: HousekeepingOcrInput): Promise<unknown>;
}

export type HousekeepingOcrRequestParseResult =
  | { readonly ok: true; readonly input: HousekeepingOcrInput }
  | {
      readonly ok: false;
      readonly statusCode: 400 | 413 | 415;
      readonly code: 'invalid_request' | 'payload_too_large' | 'unsupported_media';
      readonly message: string;
    };

export type HousekeepingOcrCandidateNormalizationResult =
  | { readonly ok: true; readonly value: HousekeepingOcrCandidate }
  | { readonly ok: false; readonly issues: readonly string[] };

type PlainObject = Record<string, unknown>;

const isRecord = (value: unknown): value is PlainObject => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const hasOnlyKeys = (
  value: PlainObject,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean => {
  const allowed = new Set([...required, ...optional]);
  return required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => allowed.has(key));
};

const isFiniteNumber = (value: unknown): value is number => (
  typeof value === 'number' && Number.isFinite(value)
);

const isNonEmptyString = (value: unknown): value is string => (
  typeof value === 'string' && value.trim().length > 0
);

const isContentType = (value: unknown): value is HousekeepingOcrContentType => (
  value === 'image/jpeg' || value === 'image/png'
);

const isPng = (bytes: Uint8Array): boolean => (
  bytes.byteLength >= 8
  && bytes[0] === 0x89
  && bytes[1] === 0x50
  && bytes[2] === 0x4e
  && bytes[3] === 0x47
  && bytes[4] === 0x0d
  && bytes[5] === 0x0a
  && bytes[6] === 0x1a
  && bytes[7] === 0x0a
);

const isJpeg = (bytes: Uint8Array): boolean => (
  bytes.byteLength >= 3
  && bytes[0] === 0xff
  && bytes[1] === 0xd8
  && bytes[2] === 0xff
);

const isCanonicalBase64 = (value: string): boolean => (
  value.length > 0
  && value.length % 4 === 0
  && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
);

const invalidRequest = (
  message: string,
): Extract<HousekeepingOcrRequestParseResult, { readonly ok: false }> => ({
  ok: false,
  statusCode: 400,
  code: 'invalid_request',
  message,
});

export function parseHousekeepingOcrRequest(
  value: unknown,
): HousekeepingOcrRequestParseResult {
  if (!isRecord(value) || !hasOnlyKeys(value, ['contentType', 'data'])) {
    return invalidRequest('The OCR request must contain only contentType and data.');
  }
  if (!isContentType(value.contentType)) {
    return {
      ok: false,
      statusCode: 415,
      code: 'unsupported_media',
      message: 'Only JPEG and PNG Housekeeping images are supported.',
    };
  }
  if (typeof value.data !== 'string' || value.data.length === 0) {
    return invalidRequest('A non-empty base64 image is required.');
  }
  if (!isCanonicalBase64(value.data)) {
    return invalidRequest('The OCR image encoding is invalid.');
  }

  const bytes = Buffer.from(value.data, 'base64');
  if (bytes.byteLength === 0) return invalidRequest('The OCR image cannot be empty.');
  if (bytes.byteLength > HOUSEKEEPING_OCR_MAX_INPUT_BYTES) {
    return {
      ok: false,
      statusCode: 413,
      code: 'payload_too_large',
      message: 'The OCR image exceeds the maximum supported size.',
    };
  }

  const validSignature = value.contentType === 'image/png' ? isPng(bytes) : isJpeg(bytes);
  if (!validSignature) {
    return {
      ok: false,
      statusCode: 415,
      code: 'unsupported_media',
      message: 'The OCR image bytes do not match the declared media type.',
    };
  }

  return {
    ok: true,
    input: {
      contentType: value.contentType,
      bytes: new Uint8Array(bytes),
    },
  };
}

const normalizeDate = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(value.trim());
  if (match === null) return undefined;
  const [, year, month, day] = match;
  if (year === undefined || month === undefined || day === undefined) return undefined;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
};

const cleaningTypes = new Set([
  'checkout',
  'vacant',
  'stay',
  'stay_deep',
  'stay_bedding',
  'public',
  'simple_stay',
  'maintenance',
]);

const roomNumberFields = [
  'pillowcase',
  'bedSheet',
  'duvetCover',
  'largeTowel',
  'mediumTowel',
  'footCloth',
  'blanket',
] as const;

const normalizeRoom = (
  value: unknown,
  index: number,
  issues: string[],
): HousekeepingRoomDetailV2 | undefined => {
  if (!isRecord(value)) {
    issues.push(`rooms[${index}] must be an object.`);
    return undefined;
  }
  if (!hasOnlyKeys(value, ['roomNumber', 'cleaningType'], [
    'no',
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
    'hasReservationMark',
    'colorIndicator',
  ])) {
    issues.push(`rooms[${index}] contains unsupported fields or misses roomNumber/cleaningType.`);
    return undefined;
  }

  const roomNumber = value.roomNumber;
  if (!isNonEmptyString(roomNumber)) {
    issues.push(`rooms[${index}].roomNumber must be a non-empty string.`);
  }
  if (typeof value.cleaningType !== 'string' || !cleaningTypes.has(value.cleaningType)) {
    issues.push(`rooms[${index}].cleaningType is unsupported.`);
  }

  const stringValue = (field: string): string => {
    const candidate = value[field];
    if (candidate === undefined) return '';
    if (typeof candidate !== 'string') {
      issues.push(`rooms[${index}].${field} must be a string when present.`);
      return '';
    }
    return candidate;
  };
  const numberValue = (field: typeof roomNumberFields[number]): number => {
    const candidate = value[field];
    if (candidate === undefined) return 0;
    if (!isFiniteNumber(candidate)) {
      issues.push(`rooms[${index}].${field} must be finite when present.`);
      return 0;
    }
    return candidate;
  };
  const audited = value.audited === undefined ? false : value.audited;
  if (typeof audited !== 'boolean') issues.push(`rooms[${index}].audited must be boolean when present.`);
  if (value.hasReservationMark !== undefined && typeof value.hasReservationMark !== 'boolean') {
    issues.push(`rooms[${index}].hasReservationMark must be boolean when present.`);
  }
  if (value.colorIndicator !== undefined
    && value.colorIndicator !== 'red'
    && value.colorIndicator !== 'normal') {
    issues.push(`rooms[${index}].colorIndicator is unsupported.`);
  }

  const room: HousekeepingRoomDetailV2 = {
    no: value.no === undefined ? String(index + 1) : stringValue('no'),
    roomNumber: typeof roomNumber === 'string' ? roomNumber.trim() : '',
    disinfectionTime: stringValue('disinfectionTime'),
    entryTime: stringValue('entryTime'),
    exitTime: stringValue('exitTime'),
    pillowcase: numberValue('pillowcase'),
    bedSheet: numberValue('bedSheet'),
    duvetCover: numberValue('duvetCover'),
    largeTowel: numberValue('largeTowel'),
    mediumTowel: numberValue('mediumTowel'),
    footCloth: numberValue('footCloth'),
    blanket: numberValue('blanket'),
    audited: typeof audited === 'boolean' ? audited : false,
    cleaningType: value.cleaningType as HousekeepingRoomDetailV2['cleaningType'],
    ...(value.hasReservationMark === undefined ? {} : { hasReservationMark: value.hasReservationMark as boolean }),
    ...(value.colorIndicator === undefined ? {} : { colorIndicator: value.colorIndicator as 'red' | 'normal' }),
  };
  return room;
};

const normalizeDailySummary = (
  value: unknown,
  issues: string[],
): HousekeepingDailySummaryV2 | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !hasOnlyKeys(value, [], [
    'checkout',
    'stay',
    'simple_stay',
    'maintenance',
    'roomChange',
    'deepClean',
    'beddingChange',
    'publicClean',
    'notes',
  ])) {
    issues.push('dailySummary contains unsupported fields.');
    return undefined;
  }
  const numberValue = (field: string): number => {
    const candidate = value[field];
    if (candidate === undefined) return 0;
    if (!isFiniteNumber(candidate)) {
      issues.push(`dailySummary.${field} must be finite when present.`);
      return 0;
    }
    return candidate;
  };
  const summary: HousekeepingDailySummaryV2 = {
    checkout: numberValue('checkout'),
    stay: numberValue('stay'),
    simple_stay: numberValue('simple_stay'),
    maintenance: numberValue('maintenance'),
    ...(value.roomChange === undefined ? {} : { roomChange: numberValue('roomChange') }),
    ...(value.deepClean === undefined ? {} : { deepClean: numberValue('deepClean') }),
    ...(value.beddingChange === undefined ? {} : { beddingChange: numberValue('beddingChange') }),
    ...(value.publicClean === undefined ? {} : { publicClean: numberValue('publicClean') }),
    ...(value.notes === undefined ? {} : {
      notes: typeof value.notes === 'string' ? value.notes : '',
    }),
  };
  if (value.notes !== undefined && typeof value.notes !== 'string') {
    issues.push('dailySummary.notes must be a string when present.');
  }
  return summary;
};

export function normalizeHousekeepingOcrCandidate(
  value: unknown,
): HousekeepingOcrCandidateNormalizationResult {
  if (!isRecord(value) || !hasOnlyKeys(value, ['housekeeperName', 'date', 'rooms'], ['dailySummary'])) {
    return { ok: false, issues: ['Provider output has an unsupported candidate shape.'] };
  }

  const issues: string[] = [];
  if (!isNonEmptyString(value.housekeeperName)) {
    issues.push('housekeeperName must be a non-empty string.');
  }
  const date = normalizeDate(value.date);
  if (date === undefined) issues.push('date must be YYYY-MM-DD or YYYY/MM/DD.');
  if (!Array.isArray(value.rooms)) {
    issues.push('rooms must be an array.');
  }
  const rooms = Array.isArray(value.rooms)
    ? value.rooms.map((room, index) => normalizeRoom(room, index, issues)).filter(
      (room): room is HousekeepingRoomDetailV2 => room !== undefined,
    )
    : [];
  const dailySummary = normalizeDailySummary(value.dailySummary, issues);

  if (issues.length > 0 || date === undefined || typeof value.housekeeperName !== 'string') {
    return { ok: false, issues };
  }

  const candidate: HousekeepingOcrCandidate = {
    housekeeperName: value.housekeeperName.trim(),
    date,
    rooms,
    ...(dailySummary === undefined ? {} : { dailySummary }),
  };
  const validation = validateLegacyHousekeepingRecord({
    id: 'ocr-preview',
    housekeeperName: candidate.housekeeperName,
    date: candidate.date,
    rooms: candidate.rooms,
    totalBonus: 0,
    status: 'pending',
    createdAt: 0,
    ...(candidate.dailySummary === undefined ? {} : { dailySummary: candidate.dailySummary }),
  });
  return validation.ok
    ? { ok: true, value: structuredClone(candidate) }
    : { ok: false, issues: validation.messages };
}

export type DeterministicFakeHousekeepingOcrMode =
  | 'success'
  | 'malformed'
  | 'failure'
  | 'timeout';

export interface CreateDeterministicFakeHousekeepingOcrProviderOptions {
  readonly mode?: DeterministicFakeHousekeepingOcrMode;
}

const SYNTHETIC_CANDIDATE: HousekeepingOcrCandidate = {
  housekeeperName: '合成房務員',
  date: '2026-08-12',
  dailySummary: {
    checkout: 1,
    stay: 1,
    simple_stay: 0,
    maintenance: 0,
    notes: 'Synthetic OCR preview',
  },
  rooms: [
    {
      no: '1',
      roomNumber: '101',
      disinfectionTime: '08:30',
      entryTime: '08:35',
      exitTime: '09:15',
      pillowcase: 2,
      bedSheet: 1,
      duvetCover: 1,
      largeTowel: 2,
      mediumTowel: 2,
      footCloth: 1,
      blanket: 0,
      audited: false,
      cleaningType: 'checkout',
      hasReservationMark: true,
      colorIndicator: 'red',
    },
    {
      no: '2',
      roomNumber: '102',
      disinfectionTime: '09:20',
      entryTime: '09:25',
      exitTime: '10:05',
      pillowcase: 2,
      bedSheet: 1,
      duvetCover: 1,
      largeTowel: 2,
      mediumTowel: 2,
      footCloth: 1,
      blanket: 0,
      audited: false,
      cleaningType: 'stay',
      hasReservationMark: false,
      colorIndicator: 'normal',
    },
  ],
};

export class DeterministicFakeHousekeepingOcrProvider implements HousekeepingOcrProvider {
  readonly mode: DeterministicFakeHousekeepingOcrMode;

  constructor(options: CreateDeterministicFakeHousekeepingOcrProviderOptions = {}) {
    this.mode = options.mode ?? 'success';
  }

  async extract(_input: HousekeepingOcrInput): Promise<unknown> {
    switch (this.mode) {
      case 'malformed':
        return { housekeeperName: 'malformed provider output' };
      case 'failure':
        throw new Error('Synthetic Housekeeping OCR provider failure.');
      case 'timeout':
        throw new Error('Synthetic Housekeeping OCR provider timeout.');
      case 'success':
        return structuredClone(SYNTHETIC_CANDIDATE);
    }
  }
}

export const createDeterministicFakeHousekeepingOcrProvider = (
  options: CreateDeterministicFakeHousekeepingOcrProviderOptions = {},
): HousekeepingOcrProvider => new DeterministicFakeHousekeepingOcrProvider(options);
