export interface MemoryCard {
  readonly id: number;
  readonly emoji: string;
  readonly isFlipped: boolean;
  readonly isMatched: boolean;
}

export type MemoryCardResult = 'correct' | 'incorrect' | null;

export interface MemoryCardState {
  readonly pairCount: number;
  readonly cards: readonly MemoryCard[];
  readonly flippedCardIds: readonly number[];
  readonly moves: number;
  readonly matches: number;
  readonly score: number;
  readonly combo: number;
  readonly completed: boolean;
  readonly pendingResolution: boolean;
  readonly lastResult: MemoryCardResult;
  readonly stars: number;
}

export const MEMORY_CARD_DEFAULT_PAIR_COUNT = 8;

export const MEMORY_CARD_EMOJIS: readonly string[] = [
  '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁',
  '🐮', '🐷', '🐸', '🐵', '🦉', '🦆', '🐙', '🦋', '🐝', '🦖', '🐢',
];

type RandomSource = () => number;

const validatePairCount = (pairCount: number): void => {
  if (!Number.isInteger(pairCount) || pairCount < 1 || pairCount > MEMORY_CARD_EMOJIS.length) {
    throw new RangeError(`Pair count must be between 1 and ${MEMORY_CARD_EMOJIS.length}.`);
  }
};

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty card list.');
  return Math.min(length - 1, Math.floor(random() * length));
};

const shuffled = <T>(items: readonly T[], random: RandomSource): T[] => {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = randomIndex(index + 1, random);
    [result[index], result[swapIndex]] = [result[swapIndex]!, result[index]!];
  }
  return result;
};

export const getMemoryCardStars = (
  moves: number,
  pairCount: number = MEMORY_CARD_DEFAULT_PAIR_COUNT,
): number => {
  validatePairCount(pairCount);
  if (moves <= pairCount * 1.5) return 3;
  if (moves <= pairCount * 2.5) return 2;
  return 1;
};

export const createInitialMemoryCardState = (
  random: RandomSource = Math.random,
  pairCount: number = MEMORY_CARD_DEFAULT_PAIR_COUNT,
): MemoryCardState => {
  validatePairCount(pairCount);
  const emojis = shuffled(
    [...MEMORY_CARD_EMOJIS.slice(0, pairCount), ...MEMORY_CARD_EMOJIS.slice(0, pairCount)],
    random,
  );
  return {
    pairCount,
    cards: emojis.map((emoji, id) => ({
      id,
      emoji,
      isFlipped: false,
      isMatched: false,
    })),
    flippedCardIds: [],
    moves: 0,
    matches: 0,
    score: 0,
    combo: 0,
    completed: false,
    pendingResolution: false,
    lastResult: null,
    stars: 0,
  };
};

export const flipMemoryCard = (state: MemoryCardState, cardId: number): MemoryCardState => {
  const card = state.cards.find((candidate) => candidate.id === cardId);
  if (card === undefined) {
    throw new RangeError(`Memory card ${cardId} does not exist.`);
  }
  if (state.completed || state.pendingResolution || card.isFlipped || card.isMatched) return state;

  const cards = state.cards.map((candidate) =>
    candidate.id === cardId ? { ...candidate, isFlipped: true } : candidate,
  );
  const flippedCardIds = [...state.flippedCardIds, cardId];
  return flippedCardIds.length === 2
    ? {
      ...state,
      cards,
      flippedCardIds,
      moves: state.moves + 1,
      pendingResolution: true,
      lastResult: null,
    }
    : {
      ...state,
      cards,
      flippedCardIds,
      lastResult: null,
    };
};

export const resolveMemoryCardTurn = (state: MemoryCardState): MemoryCardState => {
  if (!state.pendingResolution || state.flippedCardIds.length !== 2) return state;

  const [firstId, secondId] = state.flippedCardIds;
  const first = state.cards.find((card) => card.id === firstId);
  const second = state.cards.find((card) => card.id === secondId);
  if (first === undefined || second === undefined) {
    throw new RangeError('Memory card turn referenced a missing card.');
  }

  if (first.emoji !== second.emoji) {
    return {
      ...state,
      cards: state.cards.map((card) =>
        card.id === firstId || card.id === secondId ? { ...card, isFlipped: false } : card,
      ),
      flippedCardIds: [],
      combo: 0,
      pendingResolution: false,
      lastResult: 'incorrect',
    };
  }

  const matches = state.matches + 1;
  const score = state.score + 100 + state.combo * 50;
  const combo = state.combo + 1;
  const completed = matches >= state.pairCount;
  return {
    ...state,
    cards: state.cards.map((card) =>
      card.id === firstId || card.id === secondId
        ? { ...card, isFlipped: true, isMatched: true }
        : card,
    ),
    flippedCardIds: [],
    matches,
    score,
    combo,
    completed,
    pendingResolution: false,
    lastResult: 'correct',
    stars: completed ? getMemoryCardStars(state.moves, state.pairCount) : 0,
  };
};

export const restartMemoryCard = (
  random: RandomSource = Math.random,
  pairCount: number = MEMORY_CARD_DEFAULT_PAIR_COUNT,
): MemoryCardState => createInitialMemoryCardState(random, pairCount);
