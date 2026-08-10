export interface ColorMatchColor {
  readonly id: number;
  readonly name: string;
  readonly hex: string;
  readonly emoji: string;
}

export type ColorMatchResult = 'correct' | 'incorrect' | null;

export interface ColorMatchState {
  readonly round: number;
  readonly totalRounds: number;
  readonly score: number;
  readonly correctCount: number;
  readonly combo: number;
  readonly completed: boolean;
  readonly targetId: number;
  readonly optionIds: readonly number[];
  readonly lastResult: ColorMatchResult;
  readonly lastSelectedId: number | null;
}

export const COLOR_MATCH_COLORS: readonly ColorMatchColor[] = [
  { id: 1, name: '紅色', hex: '#ff6b6b', emoji: '🍎' },
  { id: 2, name: '青色', hex: '#4ecdc4', emoji: '💧' },
  { id: 3, name: '黃色', hex: '#ffe66d', emoji: '🌟' },
  { id: 4, name: '綠色', hex: '#95e1d3', emoji: '🌿' },
  { id: 5, name: '粉紅', hex: '#ffb6c1', emoji: '🌸' },
  { id: 6, name: '紫色', hex: '#dda0dd', emoji: '🍇' },
];

export const COLOR_MATCH_TOTAL_ROUNDS = 10;

type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty color list.');
  return Math.min(length - 1, Math.floor(random() * length));
};

const shuffledIds = (random: RandomSource): number[] => {
  const ids = COLOR_MATCH_COLORS.map((color) => color.id);
  for (let index = ids.length - 1; index > 0; index -= 1) {
    const swapIndex = randomIndex(index + 1, random);
    [ids[index], ids[swapIndex]] = [ids[swapIndex]!, ids[index]!];
  }
  return ids;
};

const nextRound = (
  round: number,
  score: number,
  correctCount: number,
  combo: number,
  random: RandomSource,
  lastResult: ColorMatchResult = null,
  lastSelectedId: number | null = null,
): ColorMatchState => {
  const optionIds = shuffledIds(random);
  return {
    round,
    totalRounds: COLOR_MATCH_TOTAL_ROUNDS,
    score,
    correctCount,
    combo,
    completed: false,
    targetId: optionIds[randomIndex(optionIds.length, random)]!,
    optionIds,
    lastResult,
    lastSelectedId,
  };
};

export const createInitialColorMatchState = (random: RandomSource = Math.random): ColorMatchState =>
  nextRound(1, 0, 0, 0, random);

export const chooseColor = (
  state: ColorMatchState,
  selectedId: number,
  random: RandomSource = Math.random,
): ColorMatchState => {
  if (state.completed) return state;
  if (!state.optionIds.includes(selectedId)) {
    throw new RangeError(`Color ${selectedId} is not an available option.`);
  }

  if (selectedId !== state.targetId) {
    return {
      ...state,
      combo: 0,
      lastResult: 'incorrect',
      lastSelectedId: selectedId,
    };
  }

  const combo = state.combo + 1;
  const score = state.score + 100 + state.combo * 50;
  const correctCount = state.correctCount + 1;
  if (state.round >= state.totalRounds) {
    return {
      ...state,
      score,
      correctCount,
      combo,
      completed: true,
      lastResult: 'correct',
      lastSelectedId: selectedId,
    };
  }

  return nextRound(
    state.round + 1,
    score,
    correctCount,
    combo,
    random,
    'correct',
    selectedId,
  );
};

export const restartColorMatch = (random: RandomSource = Math.random): ColorMatchState =>
  createInitialColorMatchState(random);

export const getColorMatchStars = (score: number, totalRounds = COLOR_MATCH_TOTAL_ROUNDS): number => {
  const maxScore = totalRounds * 100 + ((totalRounds * (totalRounds - 1)) / 2) * 50;
  const percentage = maxScore === 0 ? 0 : score / maxScore;
  if (percentage > 0.8) return 3;
  if (percentage > 0.5) return 2;
  return 1;
};
