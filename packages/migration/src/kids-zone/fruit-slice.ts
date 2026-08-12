export type FruitSliceAgeGroup = '4-6' | '7-13';
export type FruitSliceFruitType = 'normal' | 'bomb' | 'freeze' | 'frenzy';
export type FruitSliceEvent = 'normal' | 'bomb' | 'freeze' | 'frenzy' | null;

export interface FruitSliceFruit {
  readonly id: number;
  readonly emoji: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly rotation: number;
  readonly rotationSpeed: number;
  readonly isSliced: boolean;
  readonly type: FruitSliceFruitType;
  readonly scale: number;
}

export interface FruitSlicePoint {
  readonly x: number;
  readonly y: number;
}

export interface FruitSliceState {
  readonly ageGroup: FruitSliceAgeGroup;
  readonly gameDuration: number;
  readonly score: number;
  readonly timeLeft: number;
  readonly isPlaying: boolean;
  readonly completed: boolean;
  readonly fruits: readonly FruitSliceFruit[];
  readonly combo: number;
  readonly maxCombo: number;
  readonly isFrozen: boolean;
  readonly freezeRemainingMs: number;
  readonly spawnElapsedMs: number;
  readonly nextFruitId: number;
  readonly stars: number;
  readonly lastEvent: FruitSliceEvent;
}

export const FRUIT_SLICE_EMOJIS: readonly string[] = [
  '🍎', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🥝',
  '🍑', '🍒', '🍍', '🥭', '🥥', '🍐', '🫐', '🍈',
];
export const FRUIT_SLICE_TODDLER_DURATION = 45;
export const FRUIT_SLICE_DEFAULT_DURATION = 60;
export const FRUIT_SLICE_AREA_HEIGHT = 600;
export const FRUIT_SLICE_COLLISION_RADIUS = 40;
export const FRUIT_SLICE_FREEZE_DURATION_MS = 5000;
export const FRUIT_SLICE_NORMAL_SPAWN_INTERVAL_MS = 800;
export const FRUIT_SLICE_TODDLER_SPAWN_INTERVAL_MS = 1200;
export const FRUIT_SLICE_FROZEN_SPAWN_INTERVAL_MS = 2000;

// Keep the legacy name available for callers that recovered the original module directly.
export const FRUIT_EMOJIS = FRUIT_SLICE_EMOJIS;

type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty fruit list.');
  return Math.min(length - 1, Math.max(0, Math.floor(random() * length)));
};

const resolveAgeGroupAndRandom = (
  ageGroupOrRandom: FruitSliceAgeGroup | null | RandomSource | undefined,
  maybeRandom: RandomSource | undefined,
): { ageGroup: FruitSliceAgeGroup; random: RandomSource } => {
  if (typeof ageGroupOrRandom === 'function') {
    return { ageGroup: '7-13', random: ageGroupOrRandom };
  }
  return { ageGroup: ageGroupOrRandom ?? '7-13', random: maybeRandom ?? Math.random };
};

export const getFruitSliceGameDuration = (ageGroup: FruitSliceAgeGroup | null | undefined): number =>
  ageGroup === '4-6' ? FRUIT_SLICE_TODDLER_DURATION : FRUIT_SLICE_DEFAULT_DURATION;

export const getFruitSliceSpawnInterval = (
  ageGroup: FruitSliceAgeGroup,
  isFrozen: boolean,
): number => {
  if (isFrozen) return FRUIT_SLICE_FROZEN_SPAWN_INTERVAL_MS;
  return ageGroup === '4-6'
    ? FRUIT_SLICE_TODDLER_SPAWN_INTERVAL_MS
    : FRUIT_SLICE_NORMAL_SPAWN_INTERVAL_MS;
};

export const getFruitSliceStars = (
  score: number,
  gameDuration = FRUIT_SLICE_DEFAULT_DURATION,
): number => {
  const targetScore = gameDuration * 10;
  if (score >= targetScore * 2) return 3;
  if (score >= targetScore) return 2;
  return 1;
};

export const createFruitSliceFruit = (
  width: number,
  random: RandomSource = Math.random,
  id = 1,
): FruitSliceFruit => {
  if (!Number.isFinite(width) || width < 100) {
    throw new RangeError('Fruit Slice width must be at least 100 pixels.');
  }

  const typeRoll = random();
  let type: FruitSliceFruitType = 'normal';
  let emoji = FRUIT_SLICE_EMOJIS[randomIndex(FRUIT_SLICE_EMOJIS.length, random)]!;
  if (typeRoll > 0.9) type = 'bomb';
  else if (typeRoll > 0.85) type = 'freeze';
  else if (typeRoll > 0.8) type = 'frenzy';

  if (type === 'bomb') emoji = '💣';
  if (type === 'freeze') emoji = '❄️';
  if (type === 'frenzy') emoji = '🌟';

  const x = random() * (width - 100) + 50;
  return {
    id,
    emoji,
    x,
    y: FRUIT_SLICE_AREA_HEIGHT,
    vx: (width / 2 - x) * 0.01 + (random() - 0.5) * 2,
    vy: -(random() * 5 + 10),
    rotation: 0,
    rotationSpeed: (random() - 0.5) * 10,
    isSliced: false,
    type,
    scale: 1,
  };
};

export function createInitialFruitSliceState(random?: RandomSource): FruitSliceState;
export function createInitialFruitSliceState(
  ageGroup?: FruitSliceAgeGroup | null,
  random?: RandomSource,
): FruitSliceState;
export function createInitialFruitSliceState(
  ageGroupOrRandom: FruitSliceAgeGroup | null | RandomSource = '7-13',
  maybeRandom?: RandomSource,
): FruitSliceState {
  const { ageGroup } = resolveAgeGroupAndRandom(ageGroupOrRandom, maybeRandom);
  const gameDuration = getFruitSliceGameDuration(ageGroup);
  return {
    ageGroup,
    gameDuration,
    score: 0,
    timeLeft: gameDuration,
    isPlaying: false,
    completed: false,
    fruits: [],
    combo: 0,
    maxCombo: 0,
    isFrozen: false,
    freezeRemainingMs: 0,
    spawnElapsedMs: 0,
    nextFruitId: 1,
    stars: 0,
    lastEvent: null,
  };
}

export const startFruitSlice = (state: FruitSliceState): FruitSliceState => ({
  ...state,
  score: 0,
  timeLeft: state.gameDuration,
  isPlaying: true,
  completed: false,
  fruits: [],
  combo: 0,
  maxCombo: 0,
  isFrozen: false,
  freezeRemainingMs: 0,
  spawnElapsedMs: 0,
  nextFruitId: 1,
  stars: 0,
  lastEvent: null,
});

export const spawnFruit = (
  state: FruitSliceState,
  width: number,
  random: RandomSource = Math.random,
): FruitSliceState => {
  if (!state.isPlaying || state.completed) return state;
  const fruit = createFruitSliceFruit(width, random, state.nextFruitId);
  return { ...state, fruits: [...state.fruits, fruit], nextFruitId: state.nextFruitId + 1 };
};

export function pointLineDistance(
  point: FruitSlicePoint,
  start: FruitSlicePoint,
  end: FruitSlicePoint,
): number;
export function pointLineDistance(
  pointX: number,
  pointY: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): number;
export function pointLineDistance(
  pointOrX: FruitSlicePoint | number,
  startOrY: FruitSlicePoint | number,
  endOrX: FruitSlicePoint | number,
  endOrY?: number,
  endX?: number,
  endY?: number,
): number {
  const point = typeof pointOrX === 'number'
    ? { x: pointOrX, y: startOrY as number }
    : pointOrX;
  const start = typeof startOrY === 'number'
    ? { x: endOrX as number, y: endOrY as number }
    : startOrY;
  const end = typeof endOrX === 'number'
    ? { x: endX as number, y: endY as number }
    : endOrX;
  const A = point.x - start.x;
  const B = point.y - start.y;
  const C = end.x - start.x;
  const D = end.y - start.y;
  const dot = A * C + B * D;
  const lengthSquared = C * C + D * D;
  const parameter = lengthSquared === 0 ? -1 : dot / lengthSquared;
  let closestX: number;
  let closestY: number;
  if (parameter < 0) {
    closestX = start.x;
    closestY = start.y;
  } else if (parameter > 1) {
    closestX = end.x;
    closestY = end.y;
  } else {
    closestX = start.x + parameter * C;
    closestY = start.y + parameter * D;
  }
  return Math.hypot(point.x - closestX, point.y - closestY);
}

const applySlice = (state: FruitSliceState, fruit: FruitSliceFruit): FruitSliceState => {
  if (fruit.type === 'bomb') {
    return {
      ...state,
      score: Math.max(0, state.score - 50),
      combo: 0,
      lastEvent: 'bomb',
    };
  }

  const combo = state.combo + 1;
  const specialBonus = fruit.type === 'frenzy' ? 50 : 0;
  const freezeRemainingMs = fruit.type === 'freeze'
    ? FRUIT_SLICE_FREEZE_DURATION_MS
    : state.freezeRemainingMs;
  return {
    ...state,
    score: state.score + specialBonus + 10 + combo * 5,
    combo,
    maxCombo: Math.max(state.maxCombo, combo),
    isFrozen: fruit.type === 'freeze' || state.freezeRemainingMs > 0,
    freezeRemainingMs,
    lastEvent: fruit.type,
  };
};

export const sliceFruit = (state: FruitSliceState, fruitId: number): FruitSliceState => {
  if (!state.isPlaying || state.completed) return state;
  const fruit = state.fruits.find((candidate) => candidate.id === fruitId);
  if (fruit === undefined || fruit.isSliced) return state;
  const fruits = state.fruits.map((candidate) =>
    candidate.id === fruitId ? { ...candidate, isSliced: true } : candidate,
  );
  return applySlice({ ...state, fruits }, fruit);
};

export const sliceAlongPath = (
  state: FruitSliceState,
  start: FruitSlicePoint,
  end: FruitSlicePoint,
): FruitSliceState => {
  if (!state.isPlaying || state.completed) return state;
  let next = state;
  for (const fruit of state.fruits) {
    if (!fruit.isSliced && pointLineDistance(fruit, start, end) < FRUIT_SLICE_COLLISION_RADIUS) {
      next = sliceFruit(next, fruit.id);
    }
  }
  return next;
};

export const endFruitSlice = (state: FruitSliceState): FruitSliceState => {
  if (state.completed) return state;
  return {
    ...state,
    timeLeft: 0,
    isPlaying: false,
    completed: true,
    isFrozen: false,
    freezeRemainingMs: 0,
    stars: getFruitSliceStars(state.score, state.gameDuration),
  };
};

export const tickFruitSlice = (
  state: FruitSliceState,
  deltaSeconds: number,
  width: number,
  random: RandomSource = Math.random,
): FruitSliceState => {
  if (!state.isPlaying || state.completed) return state;
  if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
    throw new RangeError('Fruit Slice time delta must be a non-negative number.');
  }

  const elapsedMs = deltaSeconds * 1000;
  const frames = deltaSeconds * 60;
  const freezeRemainingMs = Math.max(0, state.freezeRemainingMs - elapsedMs);
  const isFrozen = freezeRemainingMs > 0;
  const gravity = isFrozen ? 0.1 : 0.2;
  const rotationFactor = isFrozen ? 0.2 : 1;
  const fruits = state.fruits
    .map((fruit) => ({
      ...fruit,
      x: fruit.x + fruit.vx * frames,
      y: fruit.y + fruit.vy * frames,
      vy: fruit.vy + gravity * frames,
      rotation: fruit.rotation + fruit.rotationSpeed * rotationFactor * frames,
    }))
    .filter((fruit) => fruit.y < 800);

  let next: FruitSliceState = {
    ...state,
    fruits,
    isFrozen,
    freezeRemainingMs,
    spawnElapsedMs: state.spawnElapsedMs + elapsedMs,
  };

  const spawnInterval = getFruitSliceSpawnInterval(state.ageGroup, isFrozen);
  if (next.spawnElapsedMs >= spawnInterval) {
    next = spawnFruit(next, width, random);
    next = { ...next, spawnElapsedMs: 0 };
  }

  if (!isFrozen) {
    next = { ...next, timeLeft: Math.max(0, state.timeLeft - deltaSeconds) };
  }
  return next.timeLeft <= 0 ? endFruitSlice(next) : next;
};

export const restartFruitSlice = (
  ageGroupOrRandom: FruitSliceAgeGroup | null | RandomSource = '7-13',
  maybeRandom?: RandomSource,
): FruitSliceState => typeof ageGroupOrRandom === 'function'
  ? createInitialFruitSliceState(ageGroupOrRandom)
  : createInitialFruitSliceState(ageGroupOrRandom, maybeRandom);

export const updateFruitSlice = tickFruitSlice;
