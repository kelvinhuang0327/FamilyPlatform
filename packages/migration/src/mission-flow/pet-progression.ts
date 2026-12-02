import {
  getChildMissionXp,
  migratePersistedMissionRewardStore,
  MISSION_REWARD_STORAGE_VERSION,
  type MissionRewardState,
} from './mission-rewards.js';

export const PET_XP_PER_LEVEL = 70;

export interface PetProgress {
  readonly childId: string;
  readonly totalXp: number;
  readonly level: number;
  readonly xpInCurrentLevel: number;
  readonly xpNeededForNextLevel: number;
  readonly progressPercent: number;
}

function assertChildId(childId: unknown): asserts childId is string {
  if (typeof childId !== 'string' || childId.trim().length === 0) {
    throw new TypeError('A non-empty child id is required.');
  }
}

const validateLedger = (ledger: MissionRewardState): MissionRewardState => {
  if (typeof ledger !== 'object' || ledger === null || Array.isArray(ledger)
    || typeof ledger.familyTimeZone !== 'string') {
    throw new TypeError('Expected a valid PET-01 mission reward ledger.');
  }

  let validatedStore;
  try {
    validatedStore = migratePersistedMissionRewardStore({
      version: MISSION_REWARD_STORAGE_VERSION,
      state: { missionRewardState: ledger },
    }, ledger.familyTimeZone);
  } catch {
    throw new TypeError('Expected a valid PET-01 mission reward ledger.');
  }

  if (validatedStore === null) {
    throw new TypeError('Expected a valid PET-01 mission reward ledger.');
  }
  return validatedStore.state.missionRewardState;
};

/**
 * Calculates one child's progress from PET-01's mission reward state.
 * PET-01 remains responsible for validating rewards and aggregating child XP.
 */
export const getPetProgress = (
  childId: string,
  approvedRewards: MissionRewardState,
): PetProgress => {
  assertChildId(childId);
  const validLedger = validateLedger(approvedRewards);
  const totalXp = getChildMissionXp(validLedger, childId);
  if (!Number.isSafeInteger(totalXp) || totalXp < 0) {
    throw new RangeError('The child XP total must be a safe non-negative integer.');
  }

  const xpInCurrentLevel = totalXp % PET_XP_PER_LEVEL;
  const progressPercent = Math.min(100, Math.max(0, (xpInCurrentLevel / PET_XP_PER_LEVEL) * 100));
  return {
    childId,
    totalXp,
    level: Math.floor(totalXp / PET_XP_PER_LEVEL) + 1,
    xpInCurrentLevel,
    xpNeededForNextLevel: PET_XP_PER_LEVEL - xpInCurrentLevel,
    progressPercent,
  };
};
