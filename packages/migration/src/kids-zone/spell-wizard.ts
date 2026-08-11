export interface SpellWizardWord {
  readonly word: string;
  readonly hint: string;
  readonly category: string;
}

export type SpellWizardResult = 'correct' | 'incorrect' | null;

export interface SpellWizardState {
  readonly words: readonly SpellWizardWord[];
  readonly monsters: readonly string[];
  readonly currentIndex: number;
  readonly totalWords: number;
  readonly currentMonster: string;
  readonly monsterHealth: number;
  readonly score: number;
  readonly combo: number;
  readonly maxCombo: number;
  readonly correctCount: number;
  readonly completed: boolean;
  readonly pendingAdvance: boolean;
  readonly showHint: boolean;
  readonly feedback: string | null;
  readonly lastResult: SpellWizardResult;
  readonly stars: number;
}

export const SPELL_WIZARD_TOTAL_WORDS = 10;
export const SPELL_WIZARD_MONSTER_HEALTH = 100;
export const SPELL_WIZARD_MONSTERS: readonly string[] = ['👾', '👹', '👻', '🐉', '🦖', '🐙'];

export const SPELL_WIZARD_WORDS: readonly SpellWizardWord[] = [
  { word: 'CAT', hint: '喵喵叫的動物', category: '動物' },
  { word: 'DOG', hint: '汪汪叫的動物', category: '動物' },
  { word: 'FISH', hint: '在水裡游的動物', category: '動物' },
  { word: 'BIRD', hint: '會飛的動物', category: '動物' },
  { word: 'APPLE', hint: '紅色的水果', category: '水果' },
  { word: 'BANANA', hint: '黃色彎彎的水果', category: '水果' },
  { word: 'ORANGE', hint: '橙色的水果', category: '水果' },
  { word: 'BOOK', hint: '用來閱讀的東西', category: '物品' },
  { word: 'PEN', hint: '用來寫字的工具', category: '物品' },
  { word: 'BALL', hint: '圓圓的玩具', category: '玩具' },
  { word: 'SUN', hint: '白天照亮天空的', category: '自然' },
  { word: 'MOON', hint: '晚上出現在天空', category: '自然' },
  { word: 'STAR', hint: '晚上天空中閃閃發光', category: '自然' },
  { word: 'TREE', hint: '有樹葉和樹枝的植物', category: '植物' },
  { word: 'FLOWER', hint: '美麗又香的植物', category: '植物' },
  { word: 'LION', hint: '叢林之王', category: '動物' },
  { word: 'TIGER', hint: '有條紋的大貓', category: '動物' },
  { word: 'BEAR', hint: '喜歡吃蜂蜜的動物', category: '動物' },
  { word: 'RABBIT', hint: '有長耳朵會跳的動物', category: '動物' },
  { word: 'ELEPHANT', hint: '有長鼻子的大動物', category: '動物' },
];

type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty spelling list.');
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

export const getSpellWizardStars = (score: number): number => {
  if (score >= 250) return 3;
  if (score >= 150) return 2;
  return 1;
};

export const createInitialSpellWizardState = (
  random: RandomSource = Math.random,
): SpellWizardState => ({
  words: shuffled(SPELL_WIZARD_WORDS, random).slice(0, SPELL_WIZARD_TOTAL_WORDS),
  monsters: SPELL_WIZARD_MONSTERS,
  currentIndex: 0,
  totalWords: SPELL_WIZARD_TOTAL_WORDS,
  currentMonster: SPELL_WIZARD_MONSTERS[randomIndex(SPELL_WIZARD_MONSTERS.length, random)]!,
  monsterHealth: SPELL_WIZARD_MONSTER_HEALTH,
  score: 0,
  combo: 0,
  maxCombo: 0,
  correctCount: 0,
  completed: false,
  pendingAdvance: false,
  showHint: false,
  feedback: null,
  lastResult: null,
  stars: 0,
});

export const showSpellWizardHint = (state: SpellWizardState): SpellWizardState => {
  if (state.completed || state.pendingAdvance) return state;
  return { ...state, showHint: true };
};

export const submitSpellWizardAnswer = (
  state: SpellWizardState,
  input: string,
): SpellWizardState => {
  if (state.completed || state.pendingAdvance) return state;
  const word = state.words[state.currentIndex];
  if (word === undefined || input.trim() === '') return state;

  const isCorrect = input.trim().toUpperCase() === word.word;
  if (!isCorrect) {
    return {
      ...state,
      combo: 0,
      pendingAdvance: true,
      feedback: `❌ 沒打中... 答案是: ${word.word}`,
      lastResult: 'incorrect',
    };
  }

  const damage = state.showHint ? 15 : 25;
  const points = (state.showHint ? 10 : 20) + state.combo * 5;
  const score = state.score + points;
  const combo = state.combo + 1;
  const monsterHealth = Math.max(0, state.monsterHealth - damage);
  const correctCount = state.correctCount + 1;
  const completed = state.currentIndex + 1 >= state.totalWords || monsterHealth === 0;
  return {
    ...state,
    monsterHealth,
    score,
    combo,
    maxCombo: Math.max(state.maxCombo, combo),
    correctCount,
    completed,
    pendingAdvance: !completed,
    feedback: '✅ 攻擊成功！',
    lastResult: 'correct',
    stars: completed ? getSpellWizardStars(score) : 0,
  };
};

export const advanceSpellWizard = (state: SpellWizardState): SpellWizardState => {
  if (state.completed || !state.pendingAdvance) return state;
  if (state.currentIndex + 1 >= state.totalWords || state.monsterHealth === 0) {
    return { ...state, completed: true, pendingAdvance: false, stars: getSpellWizardStars(state.score) };
  }
  return {
    ...state,
    currentIndex: state.currentIndex + 1,
    pendingAdvance: false,
    showHint: false,
    feedback: null,
    lastResult: null,
  };
};

export const restartSpellWizard = (
  random: RandomSource = Math.random,
): SpellWizardState => createInitialSpellWizardState(random);
