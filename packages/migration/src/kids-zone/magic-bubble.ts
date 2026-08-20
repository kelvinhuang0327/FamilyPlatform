export type MagicBubbleAgeGroup = '4-6' | '7-13';

export type MagicBubbleType = 'normal' | 'bomb' | 'clock' | 'rainbow';

export interface MagicBubbleColor {
  readonly color: string;
  readonly name: string;
}

export interface MagicBubble {
  readonly id: number;
  readonly color: string;
  readonly colorName: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly speed: number;
  readonly isPopped: boolean;
  readonly type: MagicBubbleType;
}

export interface MagicBubbleReward {
  readonly text: string;
  readonly color: string;
}

export interface MagicBubbleState {
  readonly ageGroup: MagicBubbleAgeGroup;
  readonly gameDuration: number;
  readonly spawnIntervalMs: number;
  readonly bubbles: readonly MagicBubble[];
  readonly targetColor: MagicBubbleColor | null;
  readonly score: number;
  readonly timeLeft: number;
  readonly isPlaying: boolean;
  readonly isComplete: boolean;
  readonly correctPops: number;
  readonly wrongPops: number;
  readonly combo: number;
  readonly stars: number;
  readonly nextBubbleId: number;
  readonly reward: MagicBubbleReward | null;
  readonly feedback: string | null;
}

export type RandomSource = () => number;

export const MAGIC_BUBBLE_COLORS: readonly MagicBubbleColor[] = [
  { color: '#FF6B6B', name: '紅色' },
  { color: '#4ECDC4', name: '青色' },
  { color: '#FFE66D', name: '黃色' },
  { color: '#95E1D3', name: '綠色' },
  { color: '#FFB6C1', name: '粉紅' },
  { color: '#DDA0DD', name: '紫色' },
  { color: '#FFD700', name: '金色' },
  { color: '#FF8C00', name: '橙色' },
];

export const MAGIC_BUBBLE_GAME_DURATIONS: Readonly<Record<MagicBubbleAgeGroup, number>> = {
  '4-6': 30,
  '7-13': 60,
};

export const MAGIC_BUBBLE_SPAWN_INTERVALS: Readonly<Record<MagicBubbleAgeGroup, number>> = {
  '4-6': 1200,
  '7-13': 800,
};

const COMBO_PRAISES = ['連擊！', '太強了！', '停不下來！', '神手速！'] as const;
const SPECIAL_REWARDS: readonly MagicBubbleReward[] = [
  { text: '時間增加！', color: 'text-blue-500' },
  { text: '彩虹爆發！', color: 'text-purple-500' },
];

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty list.');
  const value = random();
  if (!Number.isFinite(value)) throw new RangeError('Random source must return a finite number.');
  return Math.max(0, Math.min(length - 1, Math.floor(value * length)));
};

const selectTargetColor = (random: RandomSource): MagicBubbleColor =>
  MAGIC_BUBBLE_COLORS[randomIndex(MAGIC_BUBBLE_COLORS.length, random)]!;

const getReward = (
  type: 'combo' | 'special',
  value: number | undefined,
  random: RandomSource,
): MagicBubbleReward => {
  if (type === 'combo') {
    const praise = COMBO_PRAISES[randomIndex(COMBO_PRAISES.length, random)];
    return { text: `${value} ${praise}`, color: 'text-yellow-500' };
  }
  return SPECIAL_REWARDS[randomIndex(SPECIAL_REWARDS.length, random)]!;
};

export const getMagicBubbleStars = (score: number, gameDuration: number): number => {
  const minimumScore = gameDuration * 5;
  if (score >= minimumScore * 3) return 3;
  if (score >= minimumScore * 1.5) return 2;
  return 1;
};

export const createInitialMagicBubbleState = (
  ageGroup: MagicBubbleAgeGroup = '7-13',
): MagicBubbleState => ({
  ageGroup,
  gameDuration: MAGIC_BUBBLE_GAME_DURATIONS[ageGroup],
  spawnIntervalMs: MAGIC_BUBBLE_SPAWN_INTERVALS[ageGroup],
  bubbles: [],
  targetColor: null,
  score: 0,
  timeLeft: MAGIC_BUBBLE_GAME_DURATIONS[ageGroup],
  isPlaying: false,
  isComplete: false,
  correctPops: 0,
  wrongPops: 0,
  combo: 0,
  stars: 0,
  nextBubbleId: 0,
  reward: null,
  feedback: null,
});

export const startMagicBubble = (
  state: MagicBubbleState,
  random: RandomSource = Math.random,
): MagicBubbleState => ({
  ...state,
  bubbles: [],
  targetColor: selectTargetColor(random),
  score: 0,
  timeLeft: state.gameDuration,
  isPlaying: true,
  isComplete: false,
  correctPops: 0,
  wrongPops: 0,
  combo: 0,
  stars: 0,
  nextBubbleId: 0,
  reward: null,
  feedback: null,
});

export const spawnMagicBubble = (
  state: MagicBubbleState,
  random: RandomSource = Math.random,
): MagicBubbleState => {
  if (!state.isPlaying || state.isComplete) return state;

  const specialRoll = random();
  const colorData = MAGIC_BUBBLE_COLORS[randomIndex(MAGIC_BUBBLE_COLORS.length, random)]!;
  let type: MagicBubbleType = 'normal';
  let bubbleColor = colorData.color;
  let bubbleColorName = colorData.name;

  if (specialRoll > 0.9) {
    const specialRollType = random();
    if (specialRollType < 0.4) {
      type = 'bomb';
      bubbleColor = '#333333';
      bubbleColorName = '炸彈';
    } else if (specialRollType < 0.7) {
      type = 'clock';
      bubbleColor = '#3B82F6';
      bubbleColorName = '時間';
    } else {
      type = 'rainbow';
      bubbleColor = 'linear-gradient(45deg, #ff0000, #00ff00, #0000ff)';
      bubbleColorName = '彩虹';
    }
  }

  const bubble: MagicBubble = {
    id: state.nextBubbleId,
    color: bubbleColor,
    colorName: bubbleColorName,
    x: random() * 80 + 5,
    y: 110,
    size: random() * 30 + 50,
    speed: random() * 0.5 + 1,
    isPopped: false,
    type,
  };

  return {
    ...state,
    bubbles: [...state.bubbles, bubble],
    nextBubbleId: state.nextBubbleId + 1,
  };
};

export const moveMagicBubbles = (state: MagicBubbleState): MagicBubbleState => {
  if (!state.isPlaying || state.isComplete) return state;
  return {
    ...state,
    bubbles: state.bubbles
      .map((bubble) => ({ ...bubble, y: bubble.y - bubble.speed }))
      .filter((bubble) => bubble.y > -20 && !bubble.isPopped),
  };
};

export const popMagicBubble = (
  state: MagicBubbleState,
  bubbleId: number,
  random: RandomSource = Math.random,
): MagicBubbleState => {
  if (!state.isPlaying || state.isComplete || state.targetColor === null) return state;

  const bubble = state.bubbles.find((candidate) => candidate.id === bubbleId);
  if (bubble === undefined || bubble.isPopped) return state;

  const bubbles = state.bubbles.map((candidate) =>
    candidate.id === bubbleId ? { ...candidate, isPopped: true } : candidate,
  );

  if (bubble.type === 'bomb') {
    return {
      ...state,
      bubbles,
      score: Math.max(0, state.score - 20),
      combo: 0,
      wrongPops: state.wrongPops + 1,
      reward: null,
      feedback: '💣 小心炸彈！分數 -20',
    };
  }

  if (bubble.type === 'clock') {
    return {
      ...state,
      bubbles,
      score: state.score + 5,
      timeLeft: state.timeLeft + 5,
      reward: getReward('special', undefined, random),
      feedback: '⏰ 時間增加！分數 +5',
    };
  }

  const isCorrect = bubble.type === 'rainbow' || bubble.color === state.targetColor.color;
  if (!isCorrect) {
    return {
      ...state,
      bubbles,
      score: Math.max(0, state.score - 5),
      combo: 0,
      wrongPops: state.wrongPops + 1,
      reward: null,
      feedback: '❌ 顏色不對！分數 -5',
    };
  }

  const correctPops = state.correctPops + 1;
  const combo = state.combo + 1;
  const points = 10 + state.combo * 5;
  let reward: MagicBubbleReward | null = null;
  if (bubble.type === 'rainbow') {
    reward = getReward('special', undefined, random);
  } else if (combo % 5 === 0) {
    reward = getReward('combo', combo, random);
  }

  return {
    ...state,
    bubbles,
    targetColor: correctPops % 5 === 0 ? selectTargetColor(random) : state.targetColor,
    score: state.score + points,
    correctPops,
    combo,
    reward,
    feedback: `✅ ${bubble.type === 'rainbow' ? '彩虹泡泡' : bubble.colorName}！分數 +${points}`,
  };
};

export const clearMagicBubbleReward = (state: MagicBubbleState): MagicBubbleState => ({
  ...state,
  reward: null,
});

export const finishMagicBubble = (state: MagicBubbleState): MagicBubbleState => {
  if (state.isComplete) return state;
  return {
    ...state,
    timeLeft: 0,
    isPlaying: false,
    isComplete: true,
    stars: getMagicBubbleStars(state.score, state.gameDuration),
    reward: null,
  };
};

export const tickMagicBubble = (state: MagicBubbleState): MagicBubbleState => {
  if (!state.isPlaying || state.isComplete) return state;
  if (state.timeLeft <= 1) return finishMagicBubble(state);
  return { ...state, timeLeft: state.timeLeft - 1 };
};

export const restartMagicBubble = (
  ageGroup: MagicBubbleAgeGroup = '7-13',
): MagicBubbleState => createInitialMagicBubbleState(ageGroup);
