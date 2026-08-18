export interface WeatherDressUpWeather {
  readonly id: string;
  readonly name: string;
  readonly emoji: string;
  readonly description: string;
  readonly temperature: string;
  readonly bgGradient?: string;
}

export interface WeatherDressUpItem {
  readonly id: string;
  readonly name: string;
  readonly emoji: string;
  readonly suitableWeather: readonly string[];
  readonly type: 'top' | 'bottom' | 'accessory' | 'shoes';
}

export type WeatherDressUpResult = 'perfect' | 'partial' | 'incorrect' | null;

export interface WeatherDressUpState {
  readonly round: number;
  readonly totalRounds: number;
  readonly currentWeatherId: string;
  readonly selectedItemIds: readonly string[];
  readonly score: number;
  readonly correctCount: number;
  readonly completed: boolean;
  readonly pendingAdvance: boolean;
  readonly feedback: string | null;
  readonly lastResult: WeatherDressUpResult;
  readonly stars: number;
}

export const WEATHER_DRESS_UP_TOTAL_ROUNDS = 5;

export const WEATHER_DRESS_UP_WEATHERS: readonly WeatherDressUpWeather[] = [
  { id: 'sunny', name: '晴天', emoji: '☀️', description: '陽光普照，天氣很熱', temperature: '28°C', bgGradient: 'linear-gradient(135deg, #fef3c7, #fed7aa)' },
  { id: 'rainy', name: '雨天', emoji: '🌧️', description: '下著大雨，記得帶傘', temperature: '18°C', bgGradient: 'linear-gradient(135deg, #bfdbfe, #cbd5e1)' },
  { id: 'winter', name: '冬天', emoji: '❄️', description: '天氣很冷，要保暖', temperature: '5°C', bgGradient: 'linear-gradient(135deg, #dbeafe, #c7d2fe)' },
  { id: 'hot', name: '炎熱', emoji: '🔥', description: '非常炎熱的夏天', temperature: '35°C', bgGradient: 'linear-gradient(135deg, #fdba74, #fca5a5)' },
];

export const WEATHER_DRESS_UP_ITEMS: readonly WeatherDressUpItem[] = [
  { id: 'tshirt', name: '短袖上衣', emoji: '👕', suitableWeather: ['sunny', 'hot'], type: 'top' },
  { id: 'shorts', name: '短褲', emoji: '🩳', suitableWeather: ['sunny', 'hot'], type: 'bottom' },
  { id: 'hat', name: '帽子', emoji: '🧢', suitableWeather: ['sunny', 'hot'], type: 'accessory' },
  { id: 'sunglasses', name: '太陽眼鏡', emoji: '🕶️', suitableWeather: ['sunny', 'hot'], type: 'accessory' },
  { id: 'raincoat', name: '雨衣', emoji: '🧥', suitableWeather: ['rainy'], type: 'top' },
  { id: 'umbrella', name: '雨傘', emoji: '☂️', suitableWeather: ['rainy'], type: 'accessory' },
  { id: 'boots', name: '雨靴', emoji: '🥾', suitableWeather: ['rainy', 'winter'], type: 'shoes' },
  { id: 'jacket', name: '外套', emoji: '🧥', suitableWeather: ['winter'], type: 'top' },
  { id: 'sweater', name: '毛衣', emoji: '🧶', suitableWeather: ['winter'], type: 'top' },
  { id: 'scarf', name: '圍巾', emoji: '🧣', suitableWeather: ['winter'], type: 'accessory' },
  { id: 'gloves', name: '手套', emoji: '🧤', suitableWeather: ['winter'], type: 'accessory' },
  { id: 'swimsuit', name: '泳衣', emoji: '🩱', suitableWeather: ['hot'], type: 'top' },
];

export type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty list.');
  return Math.min(length - 1, Math.floor(random() * length));
};

export const getWeatherDressUpWeather = (id: string): WeatherDressUpWeather => {
  const weather = WEATHER_DRESS_UP_WEATHERS.find((candidate) => candidate.id === id);
  if (weather === undefined) throw new RangeError(`Unknown weather: ${id}.`);
  return weather;
};

export const getWeatherDressUpItem = (id: string): WeatherDressUpItem => {
  const item = WEATHER_DRESS_UP_ITEMS.find((candidate) => candidate.id === id);
  if (item === undefined) throw new RangeError(`Unknown weather dress-up item: ${id}.`);
  return item;
};

export const getWeatherDressUpStars = (
  correctCount: number,
  totalRounds = WEATHER_DRESS_UP_TOTAL_ROUNDS,
): number => {
  const accuracy = totalRounds === 0 ? 0 : correctCount / totalRounds;
  if (accuracy >= 0.8) return 3;
  if (accuracy >= 0.5) return 2;
  return 1;
};

export const createInitialWeatherDressUpState = (
  random: RandomSource = Math.random,
): WeatherDressUpState => {
  const initialWeather = WEATHER_DRESS_UP_WEATHERS[randomIndex(WEATHER_DRESS_UP_WEATHERS.length, random)]!;
  return {
    round: 1,
    totalRounds: WEATHER_DRESS_UP_TOTAL_ROUNDS,
    currentWeatherId: initialWeather.id,
    selectedItemIds: [],
    score: 0,
    correctCount: 0,
    completed: false,
    pendingAdvance: false,
    feedback: null,
    lastResult: null,
    stars: 0,
  };
};

export const toggleWeatherDressUpItem = (
  state: WeatherDressUpState,
  itemId: string,
): WeatherDressUpState => {
  if (state.completed || state.pendingAdvance) return state;
  getWeatherDressUpItem(itemId); // validate item exists

  const isSelected = state.selectedItemIds.includes(itemId);
  const selectedItemIds = isSelected
    ? state.selectedItemIds.filter((id) => id !== itemId)
    : [...state.selectedItemIds, itemId];

  return {
    ...state,
    selectedItemIds,
    feedback: null,
  };
};

export const checkWeatherDressUpAnswer = (
  state: WeatherDressUpState,
): WeatherDressUpState => {
  if (state.completed || state.pendingAdvance) return state;

  if (state.selectedItemIds.length === 0) {
    return {
      ...state,
      feedback: '❌ 請至少選擇一件衣物！',
      lastResult: null,
      pendingAdvance: false,
    };
  }

  const currentWeather = getWeatherDressUpWeather(state.currentWeatherId);
  const allCorrect = state.selectedItemIds.every((itemId) => {
    const item = getWeatherDressUpItem(itemId);
    return item.suitableWeather.includes(currentWeather.id);
  });

  const hasCorrectItem = state.selectedItemIds.some((itemId) => {
    const item = getWeatherDressUpItem(itemId);
    return item.suitableWeather.includes(currentWeather.id);
  });

  if (allCorrect && hasCorrectItem) {
    return {
      ...state,
      score: state.score + 100,
      correctCount: state.correctCount + 1,
      feedback: '✅ 太棒了！時尚達人！',
      lastResult: 'perfect',
      pendingAdvance: true,
    };
  }

  if (hasCorrectItem) {
    return {
      ...state,
      score: state.score + 50,
      feedback: '⚠️ 還不錯！但有些衣服不太適合哦！',
      lastResult: 'partial',
      pendingAdvance: true,
    };
  }

  return {
    ...state,
    feedback: '❌ 這樣會感冒或中暑的！',
    lastResult: 'incorrect',
    pendingAdvance: true,
  };
};

export const advanceWeatherDressUp = (
  state: WeatherDressUpState,
  random: RandomSource = Math.random,
): WeatherDressUpState => {
  if (state.completed || !state.pendingAdvance) return state;

  if (state.round >= state.totalRounds) {
    return {
      ...state,
      completed: true,
      pendingAdvance: false,
      stars: getWeatherDressUpStars(state.correctCount, state.totalRounds),
    };
  }

  const nextWeather = WEATHER_DRESS_UP_WEATHERS[randomIndex(WEATHER_DRESS_UP_WEATHERS.length, random)]!;
  return {
    ...state,
    round: state.round + 1,
    currentWeatherId: nextWeather.id,
    selectedItemIds: [],
    feedback: null,
    pendingAdvance: false,
    lastResult: null,
  };
};

export const restartWeatherDressUp = (
  random: RandomSource = Math.random,
): WeatherDressUpState => createInitialWeatherDressUpState(random);
