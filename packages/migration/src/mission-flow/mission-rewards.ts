/**
 * Demo-only mission review and reward ledger.
 *
 * This module records a review decision supplied by its caller. It does not
 * authenticate a parent or make browser storage tamper-resistant. A production
 * integration must obtain reviewer identity from a trusted server session and
 * enforce the daily reward key with a transactional server-side repository.
 */

export const MISSION_REWARD_STORAGE_KEY = 'kids-mission-storage';
export const MISSION_REWARD_STORAGE_VERSION = 1;
export const DEMO_ONLY_REVIEW_MODE = 'demo-only' as const;

export type MissionReviewStatus = 'pending' | 'approved' | 'needs_retry';
export type MissionReviewDecision = Exclude<MissionReviewStatus, 'pending'>;

export interface MissionRewardDefinition {
  readonly id: string;
  readonly title: string;
  readonly xp: number;
}

export const DEFAULT_MISSION_REWARDS: readonly MissionRewardDefinition[] = [
  { id: 'shoes-home', title: '鞋子回家', xp: 10 },
  { id: 'bright-teeth', title: '牙齒亮晶晶', xp: 10 },
  { id: 'toys-to-base', title: '玩具回基地', xp: 15 },
  { id: 'backpack-captain', title: '書包小隊長', xp: 15 },
  { id: 'story-time', title: '故事時間', xp: 10 },
];

export interface MissionSubmission {
  readonly id: string;
  readonly childId: string;
  readonly missionId: string;
  readonly missionTitle: string;
  readonly localDate: string;
  readonly xp: number;
  readonly attempt: number;
  readonly status: MissionReviewStatus;
  readonly submittedAt: string;
  readonly reviewedAt?: string;
  /** An audit label only; this is not a verified account identity. */
  readonly reviewerId?: string;
  readonly retryNote?: string;
}

export interface MissionRewardRecord {
  /** Deterministic child + mission + family-local-date idempotency key. */
  readonly id: string;
  readonly childId: string;
  readonly missionId: string;
  readonly missionTitle: string;
  readonly localDate: string;
  readonly xp: number;
  readonly submissionId: string;
  readonly approvedAt: string;
}

export interface MissionRewardState {
  readonly schemaVersion: typeof MISSION_REWARD_STORAGE_VERSION;
  /** Supplied from household settings; UTC is never selected as a fallback. */
  readonly familyTimeZone: string;
  readonly submissions: readonly MissionSubmission[];
  readonly rewards: readonly MissionRewardRecord[];
}

/**
 * The legacy Zustand state remains opaque and is copied through migration.
 * This lets profiles, missions, stars, stickers, streaks, weekly progress,
 * and fields added by older clients survive without interpreting their shape.
 */
export interface PersistedMissionRewardStore {
  readonly version: typeof MISSION_REWARD_STORAGE_VERSION;
  readonly state: Readonly<Record<string, unknown>> & {
    readonly missionRewardState: MissionRewardState;
  };
}

export interface MissionStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SubmitMissionInput {
  readonly childId: string;
  readonly missionId: string;
  readonly submittedAt: Date | string;
}

export interface DemoOnlyMissionReviewInput {
  readonly submissionId: string;
  readonly decision: MissionReviewDecision;
  readonly reviewedAt: Date | string;
  /** Caller-provided display/audit label, not authentication. */
  readonly reviewerId: string;
  readonly reviewMode: typeof DEMO_ONLY_REVIEW_MODE;
  readonly retryNote?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const assertTimeZone = (timeZone: string): void => {
  if (timeZone.trim().length === 0) throw new RangeError('A family time zone is required.');
  // Intl throws for unknown IANA time zones.
  new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
};

const toIsoString = (value: Date | string): string => {
  if (typeof value === 'string' && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new RangeError('Date-time strings must include a time-zone offset.');
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError('Expected a valid date and time.');
  return date.toISOString();
};

export const getFamilyLocalDate = (instant: Date | string, timeZone: string): string => {
  assertTimeZone(timeZone);
  const date = new Date(toIsoString(instant));

  const parts = new Intl.DateTimeFormat('en-US', {
    calendar: 'gregory',
    day: '2-digit',
    month: '2-digit',
    numberingSystem: 'latn',
    timeZone,
    year: 'numeric',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const year = values.year;
  const month = values.month;
  const day = values.day;
  if (year === undefined || month === undefined || day === undefined) {
    throw new RangeError('The family-local date could not be calculated.');
  }
  return `${year}-${month}-${day}`;
};

export const createMissionRewardState = (familyTimeZone: string): MissionRewardState => {
  assertTimeZone(familyTimeZone);
  return {
    schemaVersion: MISSION_REWARD_STORAGE_VERSION,
    familyTimeZone,
    submissions: [],
    rewards: [],
  };
};

const missionKey = (childId: string, missionId: string, localDate: string): string =>
  JSON.stringify([childId, missionId, localDate]);

const rewardId = (childId: string, missionId: string, localDate: string): string =>
  `mission-reward:${missionKey(childId, missionId, localDate)}`;

const assertNonEmptyId = (value: string, label: string): void => {
  if (value.trim().length === 0) throw new RangeError(`${label} is required.`);
};

export const submitMissionForReview = (
  state: MissionRewardState,
  input: SubmitMissionInput,
  definitions: readonly MissionRewardDefinition[] = DEFAULT_MISSION_REWARDS,
): MissionRewardState => {
  assertNonEmptyId(input.childId, 'Child id');
  assertNonEmptyId(input.missionId, 'Mission id');
  const definition = definitions.find(({ id }) => id === input.missionId);
  if (definition === undefined || !Number.isSafeInteger(definition.xp) || definition.xp <= 0) {
    return state;
  }

  const submittedAt = toIsoString(input.submittedAt);
  const localDate = getFamilyLocalDate(submittedAt, state.familyTimeZone);
  const key = missionKey(input.childId, input.missionId, localDate);
  if (state.rewards.some((reward) => reward.id === rewardId(input.childId, input.missionId, localDate))) {
    return state;
  }

  const sameDaySubmissions = state.submissions.filter((submission) =>
    missionKey(submission.childId, submission.missionId, submission.localDate) === key);
  if (sameDaySubmissions.some(({ status }) => status === 'pending' || status === 'approved')) {
    return state;
  }

  const attempt = sameDaySubmissions.reduce((highest, submission) => Math.max(highest, submission.attempt), 0) + 1;
  const submission: MissionSubmission = {
    id: `mission-submission:${JSON.stringify([input.childId, input.missionId, localDate, attempt])}`,
    childId: input.childId,
    missionId: definition.id,
    missionTitle: definition.title,
    localDate,
    xp: definition.xp,
    attempt,
    status: 'pending',
    submittedAt,
  };

  return { ...state, submissions: [...state.submissions, submission] };
};

/**
 * Applies a demo-only review decision. `reviewMode` is a scope label, not a
 * security check. Production callers must authorize a reviewer server-side.
 */
export const reviewMissionSubmissionDemoOnly = (
  state: MissionRewardState,
  input: DemoOnlyMissionReviewInput,
): MissionRewardState => {
  if (input.reviewMode !== DEMO_ONLY_REVIEW_MODE
    || (input.decision !== 'approved' && input.decision !== 'needs_retry')) return state;
  assertNonEmptyId(input.submissionId, 'Submission id');
  assertNonEmptyId(input.reviewerId, 'Reviewer label');
  const reviewedAt = toIsoString(input.reviewedAt);
  const submissionIndex = state.submissions.findIndex(({ id, status }) =>
    id === input.submissionId && status === 'pending');
  if (submissionIndex < 0) return state;

  const submission = state.submissions[submissionIndex];
  if (submission === undefined) return state;
  const reviewedSubmission: MissionSubmission = {
    ...submission,
    status: input.decision,
    reviewedAt,
    reviewerId: input.reviewerId,
    ...(input.decision === 'needs_retry' && input.retryNote !== undefined
      ? { retryNote: input.retryNote }
      : {}),
  };
  const submissions = state.submissions.map((candidate, index) =>
    index === submissionIndex ? reviewedSubmission : candidate);

  if (input.decision === 'needs_retry') return { ...state, submissions };

  const id = rewardId(submission.childId, submission.missionId, submission.localDate);
  const existingReward = state.rewards.some((reward) => reward.id === id);
  if (existingReward) return { ...state, submissions };

  const reward: MissionRewardRecord = {
    id,
    childId: submission.childId,
    missionId: submission.missionId,
    missionTitle: submission.missionTitle,
    localDate: submission.localDate,
    xp: submission.xp,
    submissionId: submission.id,
    approvedAt: reviewedAt,
  };
  return { ...state, submissions, rewards: [...state.rewards, reward] };
};

export const getChildMissionXp = (state: MissionRewardState, childId: string): number =>
  state.rewards.reduce((total, reward) => total + (reward.childId === childId ? reward.xp : 0), 0);

export const getMissionSubmission = (
  state: MissionRewardState,
  childId: string,
  missionId: string,
  localDate: string,
): MissionSubmission | undefined => state.submissions
  .filter((submission) => submission.childId === childId
    && submission.missionId === missionId
    && submission.localDate === localDate)
  .sort((left, right) => right.attempt - left.attempt)[0];

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isIsoDateTime = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
};

const isLocalDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const isMissionSubmission = (value: unknown): value is MissionSubmission => {
  if (!isRecord(value)
    || !isNonEmptyString(value.id)
    || !isNonEmptyString(value.childId)
    || !isNonEmptyString(value.missionId)
    || !isNonEmptyString(value.missionTitle)
    || !isLocalDate(value.localDate)
    || !Number.isSafeInteger(value.xp)
    || typeof value.xp !== 'number'
    || value.xp <= 0
    || !Number.isSafeInteger(value.attempt)
    || typeof value.attempt !== 'number'
    || value.attempt <= 0
    || (value.status !== 'pending' && value.status !== 'approved' && value.status !== 'needs_retry')
    || !isIsoDateTime(value.submittedAt)) return false;
  if (value.reviewedAt !== undefined && !isIsoDateTime(value.reviewedAt)) return false;
  if (value.reviewerId !== undefined && !isNonEmptyString(value.reviewerId)) return false;
  if (value.retryNote !== undefined && typeof value.retryNote !== 'string') return false;
  return value.status === 'pending'
    ? value.reviewedAt === undefined && value.reviewerId === undefined
    : isIsoDateTime(value.reviewedAt) && isNonEmptyString(value.reviewerId);
};

const isMissionRewardRecord = (value: unknown): value is MissionRewardRecord =>
  isRecord(value)
  && isNonEmptyString(value.id)
  && isNonEmptyString(value.childId)
  && isNonEmptyString(value.missionId)
  && isNonEmptyString(value.missionTitle)
  && isLocalDate(value.localDate)
  && Number.isSafeInteger(value.xp)
  && typeof value.xp === 'number'
  && value.xp > 0
  && isNonEmptyString(value.submissionId)
  && isIsoDateTime(value.approvedAt);

const isMissionRewardState = (value: unknown): value is MissionRewardState => {
  if (!isRecord(value)
    || value.schemaVersion !== MISSION_REWARD_STORAGE_VERSION
    || typeof value.familyTimeZone !== 'string'
    || !Array.isArray(value.submissions)
    || !Array.isArray(value.rewards)) return false;
  try {
    assertTimeZone(value.familyTimeZone);
  } catch {
    return false;
  }
  if (!value.submissions.every(isMissionSubmission) || !value.rewards.every(isMissionRewardRecord)) return false;

  const submissions = value.submissions as MissionSubmission[];
  const rewards = value.rewards as MissionRewardRecord[];
  const submissionIds = new Set(submissions.map(({ id }) => id));
  if (submissionIds.size !== submissions.length) return false;

  const rewardIds = new Set<string>();
  const dailyRewardKeys = new Set<string>();
  for (const reward of rewards) {
    const expectedId = rewardId(reward.childId, reward.missionId, reward.localDate);
    const key = missionKey(reward.childId, reward.missionId, reward.localDate);
    if (reward.id !== expectedId || rewardIds.has(reward.id) || dailyRewardKeys.has(key)) return false;
    rewardIds.add(reward.id);
    dailyRewardKeys.add(key);
    const submission = submissions.find(({ id }) => id === reward.submissionId);
    if (submission === undefined || submission.status !== 'approved'
      || submission.childId !== reward.childId
      || submission.missionId !== reward.missionId
      || submission.localDate !== reward.localDate
      || submission.xp !== reward.xp) return false;
  }
  return true;
};

/**
 * Migrates a Zustand-persist `{ state, version }` envelope. Existing `state`
 * members are copied unchanged; unknown/future formats return null so callers
 * can leave the original storage value untouched.
 */
export const migratePersistedMissionRewardStore = (
  value: unknown,
  familyTimeZone: string,
): PersistedMissionRewardStore | null => {
  assertTimeZone(familyTimeZone);
  if (!isRecord(value) || !isRecord(value.state)) return null;
  const version = value.version === undefined ? 0 : value.version;
  if (!Number.isSafeInteger(version) || typeof version !== 'number' || version < 0
    || version > MISSION_REWARD_STORAGE_VERSION) return null;

  const legacyState = value.state;
  if (legacyState.missionRewardState !== undefined
    && !isMissionRewardState(legacyState.missionRewardState)) return null;
  const existingRewardState = isMissionRewardState(legacyState.missionRewardState)
    ? legacyState.missionRewardState
    : createMissionRewardState(familyTimeZone);

  return {
    version: MISSION_REWARD_STORAGE_VERSION,
    state: {
      ...legacyState,
      missionRewardState: {
        ...existingRewardState,
        familyTimeZone,
      },
    },
  };
};

/** Loads and upgrades the household's Zustand-compatible localStorage value. */
export const loadPersistedMissionRewardStore = (
  storage: MissionStorageAdapter,
  familyTimeZone: string,
): PersistedMissionRewardStore | null => {
  const raw = storage.getItem(MISSION_REWARD_STORAGE_KEY);
  if (raw === null) {
    const fresh: PersistedMissionRewardStore = {
      version: MISSION_REWARD_STORAGE_VERSION,
      state: { missionRewardState: createMissionRewardState(familyTimeZone) },
    };
    storage.setItem(MISSION_REWARD_STORAGE_KEY, JSON.stringify(fresh));
    return fresh;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  const migrated = migratePersistedMissionRewardStore(parsed, familyTimeZone);
  if (migrated === null) return null;
  storage.setItem(MISSION_REWARD_STORAGE_KEY, JSON.stringify(migrated));
  return migrated;
};

export const savePersistedMissionRewardStore = (
  storage: MissionStorageAdapter,
  store: PersistedMissionRewardStore,
): void => {
  if (store.version !== MISSION_REWARD_STORAGE_VERSION
    || !isMissionRewardState(store.state.missionRewardState)) {
    throw new TypeError('Cannot save an invalid mission reward store.');
  }
  storage.setItem(MISSION_REWARD_STORAGE_KEY, JSON.stringify(store));
};

/** A serial localStorage adapter for the demo data flow; it is not tamper-proof. */
export class LocalMissionRewardStore {
  readonly #storage: MissionStorageAdapter;
  readonly #familyTimeZone: string;

  constructor(storage: MissionStorageAdapter, familyTimeZone: string) {
    assertTimeZone(familyTimeZone);
    this.#storage = storage;
    this.#familyTimeZone = familyTimeZone;
  }

  load(): PersistedMissionRewardStore | null {
    return loadPersistedMissionRewardStore(this.#storage, this.#familyTimeZone);
  }

  submit(input: SubmitMissionInput): PersistedMissionRewardStore | null {
    const current = this.load();
    if (current === null) return null;
    const missionRewardState = submitMissionForReview(current.state.missionRewardState, input);
    if (missionRewardState === current.state.missionRewardState) return current;
    const next: PersistedMissionRewardStore = {
      ...current,
      state: { ...current.state, missionRewardState },
    };
    savePersistedMissionRewardStore(this.#storage, next);
    return next;
  }

  review(input: DemoOnlyMissionReviewInput): PersistedMissionRewardStore | null {
    const current = this.load();
    if (current === null) return null;
    const missionRewardState = reviewMissionSubmissionDemoOnly(current.state.missionRewardState, input);
    if (missionRewardState === current.state.missionRewardState) return current;
    const next: PersistedMissionRewardStore = {
      ...current,
      state: { ...current.state, missionRewardState },
    };
    savePersistedMissionRewardStore(this.#storage, next);
    return next;
  }
}
