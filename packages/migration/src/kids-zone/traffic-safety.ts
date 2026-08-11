export interface TrafficSafetyOption {
  readonly text: string;
  readonly emoji: string;
  readonly isCorrect: boolean;
  readonly explanation: string;
}

export interface TrafficSafetyQuestion {
  readonly id: number;
  readonly situation: string;
  readonly emoji: string;
  readonly question: string;
  readonly options: readonly TrafficSafetyOption[];
}

export type TrafficSafetyResult = 'correct' | 'incorrect' | null;

export interface TrafficSafetyState {
  readonly questions: readonly TrafficSafetyQuestion[];
  readonly questionIndex: number;
  readonly totalQuestions: number;
  readonly score: number;
  readonly correctCount: number;
  readonly carPosition: number;
  readonly completed: boolean;
  readonly pendingAdvance: boolean;
  readonly selectedOptionIndex: number | null;
  readonly feedback: string | null;
  readonly lastResult: TrafficSafetyResult;
  readonly stars: number;
}

export const TRAFFIC_SAFETY_TOTAL_QUESTIONS = 8;

export const TRAFFIC_SAFETY_QUESTIONS: readonly TrafficSafetyQuestion[] = [
  {
    id: 1,
    situation: '紅綠燈',
    emoji: '🚦',
    question: '看到紅燈時，應該怎麼做？',
    options: [
      { text: '停下來等待', emoji: '🛑', isCorrect: true, explanation: '正確！紅燈停，這樣才安全！' },
      { text: '快速跑過去', emoji: '🏃', isCorrect: false, explanation: '不對哦！紅燈時要停下來等待。' },
      { text: '繼續慢慢走', emoji: '🚶', isCorrect: false, explanation: '不對哦！看到紅燈就要停下來。' },
    ],
  },
  {
    id: 2,
    situation: '過馬路',
    emoji: '🚸',
    question: '過馬路前，應該先做什麼？',
    options: [
      { text: '左看右看確認安全', emoji: '👀', isCorrect: true, explanation: '太棒了！過馬路要先左右看！' },
      { text: '直接衝過去', emoji: '🏃‍♂️', isCorrect: false, explanation: '危險！要先左右看確認安全。' },
      { text: '只看一邊', emoji: '👁️', isCorrect: false, explanation: '不夠安全！要左看右看兩邊都看。' },
    ],
  },
  {
    id: 3,
    situation: '人行道',
    emoji: '👣',
    question: '走在人行道上時，應該怎麼走？',
    options: [
      { text: '靠右邊走', emoji: '➡️', isCorrect: true, explanation: '正確！靠右邊走最安全！' },
      { text: '走在中間', emoji: '↔️', isCorrect: false, explanation: '不對哦！要靠右邊走才安全。' },
      { text: '隨便走', emoji: '↗️', isCorrect: false, explanation: '不對哦！要靠右邊走。' },
    ],
  },
  {
    id: 4,
    situation: '交通工具',
    emoji: '🚗',
    question: '坐車時，應該做什麼？',
    options: [
      { text: '繫好安全帶', emoji: '🔒', isCorrect: true, explanation: '很好！安全帶能保護我們！' },
      { text: '站著玩', emoji: '🤸', isCorrect: false, explanation: '危險！坐車要繫安全帶。' },
      { text: '把頭伸出窗外', emoji: '😵', isCorrect: false, explanation: '很危險！絕對不可以！' },
    ],
  },
  {
    id: 5,
    situation: '綠燈',
    emoji: '🟢',
    question: '看到綠燈時，可以怎麼做？',
    options: [
      { text: '確認安全後通過', emoji: '✅', isCorrect: true, explanation: '正確！綠燈也要小心確認！' },
      { text: '閉著眼睛跑', emoji: '😵‍💫', isCorrect: false, explanation: '危險！要張開眼睛看路。' },
      { text: '不用看就跑', emoji: '🏃', isCorrect: false, explanation: '不對！綠燈也要確認安全。' },
    ],
  },
  {
    id: 6,
    situation: '騎腳踏車',
    emoji: '🚲',
    question: '騎腳踏車時，應該戴什麼？',
    options: [
      { text: '戴安全帽', emoji: '⛑️', isCorrect: true, explanation: '太棒了！安全帽很重要！' },
      { text: '什麼都不戴', emoji: '🚫', isCorrect: false, explanation: '不對！要戴安全帽保護頭部。' },
      { text: '只戴帽子', emoji: '🧢', isCorrect: false, explanation: '不夠安全！要戴安全帽。' },
    ],
  },
  {
    id: 7,
    situation: '斑馬線',
    emoji: '🦓',
    question: '看到斑馬線時，應該怎麼做？',
    options: [
      { text: '走斑馬線過馬路', emoji: '🚶', isCorrect: true, explanation: '正確！斑馬線是安全通道！' },
      { text: '隨便找地方過', emoji: '❌', isCorrect: false, explanation: '危險！要走斑馬線。' },
      { text: '不過馬路', emoji: '🛑', isCorrect: false, explanation: '斑馬線就是讓我們安全過馬路的！' },
    ],
  },
  {
    id: 8,
    situation: '停車場',
    emoji: '🅿️',
    question: '在停車場時，應該注意什麼？',
    options: [
      { text: '小心來往車輛', emoji: '👀', isCorrect: true, explanation: '很好！停車場有很多車要小心！' },
      { text: '隨便亂跑', emoji: '🏃‍♀️', isCorrect: false, explanation: '危險！停車場有車要小心。' },
      { text: '不用注意', emoji: '😴', isCorrect: false, explanation: '不對！要隨時注意車輛。' },
    ],
  },
  {
    id: 9,
    situation: '公車',
    emoji: '🚌',
    question: '等公車時，應該站在哪裡？',
    options: [
      { text: '站在月台後方', emoji: '🚏', isCorrect: true, explanation: '正確！站在後方才安全！' },
      { text: '站在馬路上', emoji: '⚠️', isCorrect: false, explanation: '危險！要站在月台或人行道。' },
      { text: '站在車道邊緣', emoji: '😨', isCorrect: false, explanation: '太危險了！要站遠一點。' },
    ],
  },
  {
    id: 10,
    situation: '雨天',
    emoji: '☔',
    question: '下雨天過馬路時，要注意什麼？',
    options: [
      { text: '車子煞車距離變長', emoji: '🚗', isCorrect: true, explanation: '很聰明！雨天要更小心！' },
      { text: '跑得更快', emoji: '🏃', isCorrect: false, explanation: '不對！雨天地滑要更小心。' },
      { text: '不用特別注意', emoji: '🤷', isCorrect: false, explanation: '錯了！雨天要更加小心。' },
    ],
  },
  {
    id: 11,
    situation: '學校門口',
    emoji: '🏫',
    question: '在學校門口上下車時，應該從哪邊下車？',
    options: [
      { text: '靠人行道那邊', emoji: '🚶', isCorrect: true, explanation: '正確！這樣最安全！' },
      { text: '靠馬路那邊', emoji: '🚗', isCorrect: false, explanation: '危險！要從靠人行道的那邊。' },
      { text: '隨便哪邊都可以', emoji: '🤔', isCorrect: false, explanation: '不對！要從安全的那邊下車。' },
    ],
  },
  {
    id: 12,
    situation: '夜晚',
    emoji: '🌙',
    question: '晚上外出時，應該穿什麼顏色的衣服？',
    options: [
      { text: '淺色或反光衣服', emoji: '👕', isCorrect: true, explanation: '太棒了！這樣容易被看見！' },
      { text: '黑色衣服', emoji: '🖤', isCorrect: false, explanation: '不好！黑色在夜晚不容易被看見。' },
      { text: '顏色不重要', emoji: '🤷‍♂️', isCorrect: false, explanation: '很重要！要穿容易被看見的顏色。' },
    ],
  },
  {
    id: 13,
    situation: '電動滑板車',
    emoji: '🛴',
    question: '騎電動滑板車時，應該在哪裡騎？',
    options: [
      { text: '專用道或公園', emoji: '🌳', isCorrect: true, explanation: '正確！要在安全的地方騎！' },
      { text: '馬路上', emoji: '🚗', isCorrect: false, explanation: '危險！不可以在馬路上騎。' },
      { text: '人行道快速騎', emoji: '💨', isCorrect: false, explanation: '不對！會撞到行人。' },
    ],
  },
  {
    id: 14,
    situation: '救護車',
    emoji: '🚑',
    question: '聽到救護車的聲音時，應該怎麼做？',
    options: [
      { text: '讓路給救護車', emoji: '➡️', isCorrect: true, explanation: '很好！救護車在救人要讓路！' },
      { text: '繼續走自己的路', emoji: '🚶', isCorrect: false, explanation: '不對！要讓路給救護車。' },
      { text: '跟著救護車跑', emoji: '🏃', isCorrect: false, explanation: '危險！要靠邊讓路。' },
    ],
  },
  {
    id: 15,
    situation: '地下道',
    emoji: '🚇',
    question: '走地下道或天橋時，要注意什麼？',
    options: [
      { text: '不要奔跑推擠', emoji: '🚶‍♀️', isCorrect: true, explanation: '正確！慢慢走才安全！' },
      { text: '可以跑跳', emoji: '🤸‍♀️', isCorrect: false, explanation: '危險！容易跌倒或撞到人。' },
      { text: '不用扶扶手', emoji: '🙅', isCorrect: false, explanation: '不對！要扶好扶手。' },
    ],
  },
];

type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty traffic question list.');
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

export const getTrafficSafetyStars = (correctCount: number, totalQuestions = TRAFFIC_SAFETY_TOTAL_QUESTIONS): number => {
  const accuracy = totalQuestions === 0 ? 0 : correctCount / totalQuestions;
  if (accuracy >= 0.9) return 3;
  if (accuracy >= 0.6) return 2;
  return 1;
};

export const createInitialTrafficSafetyState = (
  random: RandomSource = Math.random,
): TrafficSafetyState => ({
  questions: shuffled(TRAFFIC_SAFETY_QUESTIONS, random).slice(0, TRAFFIC_SAFETY_TOTAL_QUESTIONS),
  questionIndex: 0,
  totalQuestions: TRAFFIC_SAFETY_TOTAL_QUESTIONS,
  score: 0,
  correctCount: 0,
  carPosition: 0,
  completed: false,
  pendingAdvance: false,
  selectedOptionIndex: null,
  feedback: null,
  lastResult: null,
  stars: 0,
});

export const answerTrafficSafety = (
  state: TrafficSafetyState,
  optionIndex: number,
): TrafficSafetyState => {
  if (state.completed || state.pendingAdvance) return state;
  const question = state.questions[state.questionIndex];
  if (question === undefined || question.options[optionIndex] === undefined) {
    throw new RangeError(`Traffic option ${optionIndex} is not available.`);
  }

  const option = question.options[optionIndex]!;
  if (!option.isCorrect) {
    return {
      ...state,
      pendingAdvance: true,
      selectedOptionIndex: optionIndex,
      feedback: option.explanation,
      lastResult: 'incorrect',
    };
  }

  const score = state.score + 100;
  const correctCount = state.correctCount + 1;
  return {
    ...state,
    score,
    correctCount,
    carPosition: Math.min(100, state.carPosition + (100 / state.totalQuestions)),
    pendingAdvance: true,
    selectedOptionIndex: optionIndex,
    feedback: option.explanation,
    lastResult: 'correct',
  };
};

export const advanceTrafficSafety = (state: TrafficSafetyState): TrafficSafetyState => {
  if (state.completed || !state.pendingAdvance) return state;
  if (state.questionIndex + 1 >= state.totalQuestions) {
    return {
      ...state,
      completed: true,
      pendingAdvance: false,
      stars: getTrafficSafetyStars(state.correctCount, state.totalQuestions),
    };
  }

  return {
    ...state,
    questionIndex: state.questionIndex + 1,
    pendingAdvance: false,
    selectedOptionIndex: null,
    feedback: null,
    lastResult: null,
  };
};

export const restartTrafficSafety = (
  random: RandomSource = Math.random,
): TrafficSafetyState => createInitialTrafficSafetyState(random);
