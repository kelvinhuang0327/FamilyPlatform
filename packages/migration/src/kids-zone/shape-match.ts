export interface ShapeMatchShape {
  readonly id: string;
  readonly name: string;
  readonly emoji: string;
  readonly color: string;
}

export type ShapeMatchResult = 'correct' | 'incorrect' | null;

export interface ShapeMatchState {
  readonly round: number;
  readonly totalRounds: number;
  readonly shapeCount: number;
  readonly score: number;
  readonly correctCount: number;
  readonly combo: number;
  readonly completed: boolean;
  readonly targetId: string;
  readonly optionIds: readonly string[];
  readonly lastResult: ShapeMatchResult;
  readonly lastSelectedId: string | null;
  readonly stars: number;
}

export const SHAPE_MATCH_TOTAL_ROUNDS = 10;
export const SHAPE_MATCH_DEFAULT_SHAPE_COUNT = 6;

export const SHAPE_MATCH_SHAPES: readonly ShapeMatchShape[] = [
  { id: 'circle', name: '圓形', emoji: '⭕', color: 'bg-red-400' },
  { id: 'square', name: '正方形', emoji: '🟦', color: 'bg-blue-400' },
  { id: 'triangle', name: '三角形', emoji: '🔺', color: 'bg-yellow-400' },
  { id: 'star', name: '星形', emoji: '⭐', color: 'bg-purple-400' },
  { id: 'heart', name: '愛心', emoji: '❤️', color: 'bg-pink-400' },
  { id: 'diamond', name: '菱形', emoji: '🔶', color: 'bg-orange-400' },
  { id: 'hexagon', name: '六邊形', emoji: '⬡', color: 'bg-teal-400' },
  { id: 'pentagon', name: '五邊形', emoji: '⬟', color: 'bg-indigo-400' },
  { id: 'octagon', name: '八邊形', emoji: '🛑', color: 'bg-rose-400' },
  { id: 'oval', name: '橢圓形', emoji: '🥚', color: 'bg-lime-400' },
  { id: 'crescent', name: '月牙形', emoji: '🌙', color: 'bg-cyan-400' },
  { id: 'lightning', name: '閃電形', emoji: '⚡', color: 'bg-amber-400' },
  { id: 'cloud', name: '雲朵形', emoji: '☁️', color: 'bg-sky-400' },
  { id: 'flower', name: '花朵形', emoji: '🌸', color: 'bg-fuchsia-400' },
];

type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty shape list.');
  return Math.min(length - 1, Math.floor(random() * length));
};

const shuffledShapes = (random: RandomSource): ShapeMatchShape[] =>
  [...SHAPE_MATCH_SHAPES].sort(() => random() - 0.5);

const getOptions = (shapeCount: number, random: RandomSource): readonly ShapeMatchShape[] => {
  if (!Number.isInteger(shapeCount) || shapeCount < 1 || shapeCount > SHAPE_MATCH_SHAPES.length) {
    throw new RangeError(`Shape count must be between 1 and ${SHAPE_MATCH_SHAPES.length}.`);
  }
  return shuffledShapes(random).slice(0, shapeCount);
};

const nextRound = (
  round: number,
  shapeCount: number,
  score: number,
  correctCount: number,
  combo: number,
  random: RandomSource,
  lastResult: ShapeMatchResult = null,
  lastSelectedId: string | null = null,
): ShapeMatchState => {
  const options = getOptions(shapeCount, random);
  const optionIds = options.map((shape) => shape.id);
  return {
    round,
    totalRounds: SHAPE_MATCH_TOTAL_ROUNDS,
    shapeCount,
    score,
    correctCount,
    combo,
    completed: false,
    targetId: optionIds[randomIndex(optionIds.length, random)]!,
    optionIds,
    lastResult,
    lastSelectedId,
    stars: 0,
  };
};

export const createInitialShapeMatchState = (
  random: RandomSource = Math.random,
  shapeCount = SHAPE_MATCH_DEFAULT_SHAPE_COUNT,
): ShapeMatchState => nextRound(1, shapeCount, 0, 0, 0, random);

export const chooseShape = (
  state: ShapeMatchState,
  selectedId: string,
  random: RandomSource = Math.random,
): ShapeMatchState => {
  if (state.completed) return state;
  if (!state.optionIds.includes(selectedId)) {
    throw new RangeError(`Shape ${selectedId} is not an available option.`);
  }

  if (selectedId !== state.targetId) {
    return {
      ...state,
      combo: 0,
      lastResult: 'incorrect',
      lastSelectedId: selectedId,
    };
  }

  const points = 100 + state.combo * 20;
  const score = state.score + points;
  const correctCount = state.correctCount + 1;
  const combo = state.combo + 1;
  if (state.round >= state.totalRounds) {
    return {
      ...state,
      score,
      correctCount,
      combo,
      completed: true,
      lastResult: 'correct',
      lastSelectedId: selectedId,
      stars: getShapeMatchStars(score),
    };
  }

  return nextRound(
    state.round + 1,
    state.shapeCount,
    score,
    correctCount,
    combo,
    random,
    'correct',
    selectedId,
  );
};

export const getShapeMatchStars = (
  score: number,
  totalRounds = SHAPE_MATCH_TOTAL_ROUNDS,
): number => {
  const maxScore = totalRounds * 100 + ((totalRounds * (totalRounds - 1)) / 2) * 20;
  const percentage = maxScore === 0 ? 0 : score / maxScore;
  if (percentage >= 0.8) return 3;
  if (percentage >= 0.5) return 2;
  return 1;
};

export const restartShapeMatch = (
  random: RandomSource = Math.random,
  shapeCount = SHAPE_MATCH_DEFAULT_SHAPE_COUNT,
): ShapeMatchState => createInitialShapeMatchState(random, shapeCount);
