export interface ZooExplorerHabitat {
  readonly id: string;
  readonly name: string;
  readonly emoji: string;
  readonly description: string;
  readonly color: string;
}

export interface ZooExplorerAnimal {
  readonly id: string;
  readonly name: string;
  readonly emoji: string;
  readonly habitat: string;
  readonly fact: string;
}

export type ZooExplorerResult = 'correct' | 'incorrect' | null;

export interface ZooExplorerState {
  readonly round: number;
  readonly totalRounds: number;
  readonly currentAnimalId: string;
  readonly optionIds: readonly string[];
  readonly collectedAnimalIds: readonly string[];
  readonly score: number;
  readonly correctCount: number;
  readonly completed: boolean;
  readonly pendingAdvance: boolean;
  readonly selectedHabitatId: string | null;
  readonly feedback: string | null;
  readonly fact: string | null;
  readonly lastResult: ZooExplorerResult;
  readonly stars: number;
}

export const ZOO_EXPLORER_TOTAL_ROUNDS = 12;

export const ZOO_EXPLORER_HABITATS: readonly ZooExplorerHabitat[] = [
  { id: 'forest', name: '森林', emoji: '🌲', description: '樹木茂密的地方', color: '#2f855a' },
  { id: 'ocean', name: '海洋', emoji: '🌊', description: '廣闊的大海', color: '#3182ce' },
  { id: 'savanna', name: '草原', emoji: '🌾', description: '一望無際的草地', color: '#b7791f' },
  { id: 'arctic', name: '北極', emoji: '🧊', description: '冰天雪地的寒冷地方', color: '#0bc5ea' },
  { id: 'desert', name: '沙漠', emoji: '🏜️', description: '炎熱乾燥的地方', color: '#ed8936' },
  { id: 'rainforest', name: '雨林', emoji: '🌴', description: '潮濕多雨的熱帶森林', color: '#047857' },
];

export const ZOO_EXPLORER_ANIMALS: readonly ZooExplorerAnimal[] = [
  { id: 'bear', name: '棕熊', emoji: '🐻', habitat: 'forest', fact: '棕熊喜歡吃魚和蜂蜜' },
  { id: 'fox', name: '狐狸', emoji: '🦊', habitat: 'forest', fact: '狐狸很聰明，會藏食物' },
  { id: 'owl', name: '貓頭鷹', emoji: '🦉', habitat: 'forest', fact: '貓頭鷹在夜晚活動' },
  { id: 'dolphin', name: '海豚', emoji: '🐬', habitat: 'ocean', fact: '海豚很聰明，會跳躍' },
  { id: 'whale', name: '鯨魚', emoji: '🐋', habitat: 'ocean', fact: '鯨魚是海洋中最大的動物' },
  { id: 'fish', name: '魚', emoji: '🐟', habitat: 'ocean', fact: '魚用鰓在水中呼吸' },
  { id: 'lion', name: '獅子', emoji: '🦁', habitat: 'savanna', fact: '獅子是草原之王' },
  { id: 'elephant', name: '大象', emoji: '🐘', habitat: 'savanna', fact: '大象有長長的鼻子' },
  { id: 'giraffe', name: '長頸鹿', emoji: '🦒', habitat: 'savanna', fact: '長頸鹿有長長的脖子' },
  { id: 'zebra', name: '斑馬', emoji: '🦓', habitat: 'savanna', fact: '每隻斑馬的條紋都不一樣' },
  { id: 'polar-bear', name: '北極熊', emoji: '🐻‍❄️', habitat: 'arctic', fact: '北極熊有厚厚的毛皮保暖' },
  { id: 'penguin', name: '企鵝', emoji: '🐧', habitat: 'arctic', fact: '企鵝不會飛但很會游泳' },
  { id: 'seal', name: '海豹', emoji: '🦭', habitat: 'arctic', fact: '海豹在冰上休息' },
  { id: 'camel', name: '駱駝', emoji: '🐪', habitat: 'desert', fact: '駱駝可以很久不喝水' },
  { id: 'snake', name: '蛇', emoji: '🐍', habitat: 'desert', fact: '蛇用身體感受溫度' },
  { id: 'parrot', name: '鸚鵡', emoji: '🦜', habitat: 'rainforest', fact: '鸚鵡會模仿人說話' },
  { id: 'monkey', name: '猴子', emoji: '🐒', habitat: 'rainforest', fact: '猴子喜歡在樹上跳來跳去' },
  { id: 'tiger', name: '老虎', emoji: '🐯', habitat: 'rainforest', fact: '老虎是叢林的霸主' },
];

type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty zoo list.');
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

const getAnimal = (id: string): ZooExplorerAnimal => {
  const animal = ZOO_EXPLORER_ANIMALS.find((candidate) => candidate.id === id);
  if (animal === undefined) throw new RangeError(`Unknown zoo animal: ${id}.`);
  return animal;
};

const getOptions = (animal: ZooExplorerAnimal, random: RandomSource): readonly string[] => {
  const wrongHabitats = shuffled(
    ZOO_EXPLORER_HABITATS.filter((habitat) => habitat.id !== animal.habitat),
    random,
  ).slice(0, 3).map((habitat) => habitat.id);
  return shuffled([animal.habitat, ...wrongHabitats], random);
};

const nextRound = (
  collectedAnimalIds: readonly string[],
  random: RandomSource,
): Pick<ZooExplorerState, 'currentAnimalId' | 'optionIds'> => {
  const uncollected = ZOO_EXPLORER_ANIMALS.filter((animal) => !collectedAnimalIds.includes(animal.id));
  const pool = uncollected.length > 0 ? uncollected : ZOO_EXPLORER_ANIMALS;
  const animal = pool[randomIndex(pool.length, random)]!;
  return { currentAnimalId: animal.id, optionIds: getOptions(animal, random) };
};

export const getZooExplorerStars = (correctCount: number, totalRounds = ZOO_EXPLORER_TOTAL_ROUNDS): number => {
  const accuracy = totalRounds === 0 ? 0 : correctCount / totalRounds;
  if (accuracy >= 0.9) return 3;
  if (accuracy >= 0.6) return 2;
  return 1;
};

export const createInitialZooExplorerState = (
  random: RandomSource = Math.random,
): ZooExplorerState => {
  const round = nextRound([], random);
  return {
    round: 1,
    totalRounds: ZOO_EXPLORER_TOTAL_ROUNDS,
    ...round,
    collectedAnimalIds: [],
    score: 0,
    correctCount: 0,
    completed: false,
    pendingAdvance: false,
    selectedHabitatId: null,
    feedback: null,
    fact: null,
    lastResult: null,
    stars: 0,
  };
};

export const answerZooExplorer = (
  state: ZooExplorerState,
  habitatId: string,
): ZooExplorerState => {
  if (state.completed || state.pendingAdvance) return state;
  if (!state.optionIds.includes(habitatId)) {
    throw new RangeError(`Habitat ${habitatId} is not an available option.`);
  }
  const animal = getAnimal(state.currentAnimalId);
  if (habitatId !== animal.habitat) {
    return {
      ...state,
      selectedHabitatId: habitatId,
      feedback: '❌ 這裡不是牠的家哦！',
      fact: null,
      lastResult: 'incorrect',
    };
  }

  return {
    ...state,
    score: state.score + 100,
    correctCount: state.correctCount + 1,
    collectedAnimalIds: [...state.collectedAnimalIds, animal.id],
    pendingAdvance: true,
    selectedHabitatId: habitatId,
    feedback: '📸 捕捉成功！',
    fact: animal.fact,
    lastResult: 'correct',
  };
};

export const advanceZooExplorer = (
  state: ZooExplorerState,
  random: RandomSource = Math.random,
): ZooExplorerState => {
  if (state.completed || !state.pendingAdvance) return state;
  if (state.round >= state.totalRounds) {
    return {
      ...state,
      completed: true,
      pendingAdvance: false,
      stars: getZooExplorerStars(state.correctCount, state.totalRounds),
    };
  }

  return {
    ...state,
    round: state.round + 1,
    ...nextRound(state.collectedAnimalIds, random),
    pendingAdvance: false,
    selectedHabitatId: null,
    feedback: null,
    fact: null,
    lastResult: null,
  };
};

export const restartZooExplorer = (
  random: RandomSource = Math.random,
): ZooExplorerState => createInitialZooExplorerState(random);
