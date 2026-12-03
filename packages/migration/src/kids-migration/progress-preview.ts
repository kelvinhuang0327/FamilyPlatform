const supportedGameIds = [
  'strategy-maze',
  'sudoku',
  'time-management',
  'shape-match',
] as const;

export type SupportedKidsGameId = (typeof supportedGameIds)[number];

export interface PreviewableGameProgress {
  readonly completed: boolean;
  readonly bestScore: number;
  readonly bestTime: number | null;
  readonly attempts: number;
  readonly lastPlayed: string;
}

export type KidsProgressClassification =
  | 'preview_candidate'
  | 'review'
  | 'rejected'
  | 'unsupported';

export interface KidsProgressPreviewEntry {
  readonly gameId: SupportedKidsGameId | null;
  readonly classification: KidsProgressClassification;
  readonly attribution: 'unmapped';
  readonly reasonCode: string;
  readonly progress: PreviewableGameProgress | null;
}

export interface KidsProgressPreviewCounts {
  readonly total: number;
  readonly previewCandidates: number;
  readonly review: number;
  readonly rejected: number;
  readonly unsupported: number;
  readonly unattributed: number;
}

export interface KidsProgressPreview {
  readonly sourceStatus: 'valid' | 'rejected';
  readonly sourceReasonCode: 'valid_progress_map' | 'invalid_progress_map';
  readonly counts: KidsProgressPreviewCounts;
  readonly entries: readonly KidsProgressPreviewEntry[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isSupportedGameId = (gameId: string): gameId is SupportedKidsGameId =>
  supportedGameIds.includes(gameId as SupportedKidsGameId);

const isIsoTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }

  const isoTimestamp = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;
  const match = value.match(isoTimestamp);
  if (match === null || !Number.isFinite(Date.parse(value))) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const calendarDate = new Date(0);
  calendarDate.setUTCFullYear(year, month - 1, day);
  calendarDate.setUTCHours(hour, minute, second, 0);

  if (
    calendarDate.getUTCFullYear() !== year
    || calendarDate.getUTCMonth() !== month - 1
    || calendarDate.getUTCDate() !== day
    || calendarDate.getUTCHours() !== hour
    || calendarDate.getUTCMinutes() !== minute
    || calendarDate.getUTCSeconds() !== second
  ) {
    return false;
  }

  if (match[7] !== 'Z') {
    const offsetHours = Number(match[9]);
    const offsetMinutes = Number(match[10]);
    if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0)) {
      return false;
    }
  }

  return true;
};

const rejectedEntry = (
  gameId: SupportedKidsGameId,
  reasonCode: string,
): KidsProgressPreviewEntry => ({
  gameId,
  classification: 'rejected',
  attribution: 'unmapped',
  reasonCode,
  progress: null,
});

const reviewEntry = (
  gameId: SupportedKidsGameId,
  reasonCode: string,
): KidsProgressPreviewEntry => ({
  gameId,
  classification: 'review',
  attribution: 'unmapped',
  reasonCode,
  progress: null,
});

const previewEntry = (
  gameId: SupportedKidsGameId,
  progress: PreviewableGameProgress,
): KidsProgressPreviewEntry => ({
  gameId,
  classification: 'preview_candidate',
  attribution: 'unmapped',
  reasonCode: 'preview_candidate_unmapped',
  progress,
});

const countsFor = (entries: readonly KidsProgressPreviewEntry[]): KidsProgressPreviewCounts => {
  const previewCandidates = entries.filter((entry) => entry.classification === 'preview_candidate').length;
  const review = entries.filter((entry) => entry.classification === 'review').length;
  const rejected = entries.filter((entry) => entry.classification === 'rejected').length;
  const unsupported = entries.filter((entry) => entry.classification === 'unsupported').length;

  return {
    total: entries.length,
    previewCandidates,
    review,
    rejected,
    unsupported,
    unattributed: entries.filter((entry) => entry.attribution === 'unmapped').length,
  };
};

const rejectedMap = (): KidsProgressPreview => ({
  sourceStatus: 'rejected',
  sourceReasonCode: 'invalid_progress_map',
  counts: {
    total: 0,
    previewCandidates: 0,
    review: 0,
    rejected: 0,
    unsupported: 0,
    unattributed: 0,
  },
  entries: [],
});

const classifySupportedEntry = (
  gameId: SupportedKidsGameId,
  value: unknown,
): KidsProgressPreviewEntry => {
  if (!isRecord(value)) {
    return rejectedEntry(gameId, 'invalid_progress_record');
  }

  if (typeof value.completed !== 'boolean') {
    return rejectedEntry(gameId, 'invalid_completed');
  }

  if (typeof value.bestScore !== 'number' || !Number.isFinite(value.bestScore) || value.bestScore < 0) {
    return rejectedEntry(gameId, 'invalid_best_score');
  }

  if (!Number.isInteger(value.attempts) || typeof value.attempts !== 'number' || value.attempts < 0) {
    return rejectedEntry(gameId, 'invalid_attempts');
  }

  if (value.bestTime !== null && (
    typeof value.bestTime !== 'number'
    || !Number.isFinite(value.bestTime)
    || value.bestTime <= 0
  )) {
    return reviewEntry(gameId, 'invalid_best_time');
  }

  if (!isIsoTimestamp(value.lastPlayed)) {
    return reviewEntry(gameId, 'invalid_last_played');
  }

  return previewEntry(gameId, {
    completed: value.completed,
    bestScore: value.bestScore,
    bestTime: value.bestTime,
    attempts: value.attempts,
    lastPlayed: value.lastPlayed,
  });
};

/**
 * Classifies a decoded legacy progress map without reading or writing external state.
 * Valid records remain preview-only because the donor does not identify a child.
 */
export const previewKidsGameProgress = (input: unknown): KidsProgressPreview => {
  if (!isRecord(input)) {
    return rejectedMap();
  }

  const entries = Object.keys(input).sort().map((sourceGameId) => {
    if (!isSupportedGameId(sourceGameId)) {
      return {
        gameId: null,
        classification: 'unsupported' as const,
        attribution: 'unmapped' as const,
        reasonCode: 'unsupported_game',
        progress: null,
      };
    }

    return classifySupportedEntry(sourceGameId, input[sourceGameId]);
  });

  return {
    sourceStatus: 'valid',
    sourceReasonCode: 'valid_progress_map',
    counts: countsFor(entries),
    entries,
  };
};
