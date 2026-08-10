export type StoryMood = 'happy' | 'mysterious' | 'danger' | 'calm';
export type StoryEndingType = 'good' | 'bad' | 'neutral';

export interface StoryChoice {
  readonly text: string;
  readonly nextId: number;
  readonly points: number;
}

export interface StoryNode {
  readonly id: number;
  readonly text: string;
  readonly emoji: string;
  readonly mood: StoryMood;
  readonly choices?: readonly StoryChoice[];
  readonly isEnding?: boolean;
  readonly endingType?: StoryEndingType;
  readonly achievement?: string;
}

export interface StoryState {
  readonly currentNodeId: number;
  readonly totalPoints: number;
  readonly history: readonly number[];
  readonly completed: boolean;
  readonly stars: number;
}

export const STORY_NODES: Readonly<Record<number, StoryNode>> = {
  1: {
    id: 1,
    text: '你在森林裡散步，突然看到一隻小兔子在哭泣。',
    emoji: '🌳',
    mood: 'calm',
    choices: [
      { text: '過去詢問兔子為什麼哭', nextId: 2, points: 10 },
      { text: '繼續往前走', nextId: 3, points: 0 },
    ],
  },
  2: {
    id: 2,
    text: '兔子說：「我的胡蘿蔔掉進洞裡了！」',
    emoji: '🐰',
    mood: 'calm',
    choices: [
      { text: '幫助兔子拿出胡蘿蔔', nextId: 4, points: 20 },
      { text: '給兔子一個安慰的擁抱', nextId: 5, points: 15 },
    ],
  },
  3: {
    id: 3,
    text: '你繼續走，遇到了一隻友善的狐狸。',
    emoji: '🦊',
    mood: 'mysterious',
    choices: [
      { text: '和狐狸一起玩', nextId: 6, points: 10 },
      { text: '向狐狸問路', nextId: 7, points: 5 },
      { text: '邀請狐狸一起探險', nextId: 12, points: 15 },
    ],
  },
  4: {
    id: 4,
    text: '你幫兔子拿出了胡蘿蔔！兔子非常感激，送你一個魔法種子。',
    emoji: '🥕',
    mood: 'happy',
    choices: [
      { text: '種下魔法種子', nextId: 8, points: 30 },
      { text: '把種子收起來', nextId: 9, points: 10 },
    ],
  },
  5: {
    id: 5,
    text: '兔子感到安慰，帶你去看美麗的花園。',
    emoji: '🌸',
    mood: 'happy',
    choices: [
      { text: '在花園裡休息', nextId: 10, points: 15 },
      { text: '幫忙照顧花園', nextId: 11, points: 25 },
    ],
  },
  6: {
    id: 6,
    text: '你和狐狸成為了好朋友！狐狸教你森林的秘密。',
    emoji: '🎯',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
    achievement: '森林之友',
  },
  7: {
    id: 7,
    text: '狐狸告訴你回家的路，你安全地回到了家。',
    emoji: '🏠',
    mood: 'calm',
    isEnding: true,
    endingType: 'neutral',
  },
  8: {
    id: 8,
    text: '種子長成了一棵發光的大樹！你獲得了森林守護者的稱號！',
    emoji: '✨',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
    achievement: '森林守護者',
  },
  9: {
    id: 9,
    text: '你保留了種子作為紀念，繼續你的冒險。',
    emoji: '🌟',
    mood: 'calm',
    isEnding: true,
    endingType: 'neutral',
  },
  10: {
    id: 10,
    text: '你在美麗的花園裡度過了愉快的時光。',
    emoji: '😌',
    mood: 'calm',
    isEnding: true,
    endingType: 'neutral',
  },
  11: {
    id: 11,
    text: '因為你的幫助，花園變得更加美麗！你獲得了「花園小幫手」獎章！',
    emoji: '🏆',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
    achievement: '花園小幫手',
  },
  12: {
    id: 12,
    text: '走著走著，你發現一座古老的石橋，橋下有閃閃發光的東西。',
    emoji: '🌉',
    mood: 'mysterious',
    choices: [
      { text: '下去看看是什麼', nextId: 13, points: 15 },
      { text: '小心過橋繼續前進', nextId: 14, points: 10 },
    ],
  },
  13: {
    id: 13,
    text: '你發現了一個寶箱！裡面有許多閃亮的寶石。',
    emoji: '💎',
    mood: 'mysterious',
    choices: [
      { text: '只拿一顆作紀念', nextId: 15, points: 20 },
      { text: '全部拿走', nextId: 16, points: -10 },
      { text: '不拿，留給需要的人', nextId: 17, points: 30 },
    ],
  },
  14: {
    id: 14,
    text: '過橋後，你遇到一隻受傷的小鳥。',
    emoji: '🐦',
    mood: 'danger',
    choices: [
      { text: '小心地照顧小鳥', nextId: 18, points: 25 },
      { text: '找森林醫生幫忙', nextId: 19, points: 30 },
    ],
  },
  15: {
    id: 15,
    text: '你帶著一顆寶石作為紀念，繼續你的旅程。這是智慧的選擇！',
    emoji: '⭐',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
    achievement: '智慧探險家',
  },
  16: {
    id: 16,
    text: '你太貪心了！寶箱突然變重，你只好放棄繼續前進。',
    emoji: '😔',
    mood: 'danger',
    isEnding: true,
    endingType: 'bad',
  },
  17: {
    id: 17,
    text: '你的善良感動了森林精靈！他們送給你「無私之心」的榮譽！',
    emoji: '👑',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
    achievement: '無私之心',
  },
  18: {
    id: 18,
    text: '小鳥康復了，帶你飛到一個秘密樹屋！',
    emoji: '🏡',
    mood: 'happy',
    choices: [
      { text: '在樹屋休息', nextId: 20, points: 10 },
      { text: '探索樹屋', nextId: 21, points: 15 },
    ],
  },
  19: {
    id: 19,
    text: '森林醫生治好了小鳥，你獲得了「愛心救援隊」徽章！',
    emoji: '🎖️',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
    achievement: '愛心救援隊',
  },
  20: {
    id: 20,
    text: '你在舒適的樹屋裡休息，小鳥陪伴著你。這是美好的一天。',
    emoji: '☺️',
    mood: 'calm',
    isEnding: true,
    endingType: 'neutral',
  },
  21: {
    id: 21,
    text: '你在樹屋裡發現了古老的森林地圖和神秘的魔法書！',
    emoji: '📖',
    mood: 'mysterious',
    choices: [
      { text: '學習魔法書', nextId: 22, points: 35 },
      { text: '研究森林地圖', nextId: 23, points: 25 },
    ],
  },
  22: {
    id: 22,
    text: '你學會了與動物對話的魔法！成為了傳說中的「森林魔法師」！',
    emoji: '🧙',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
    achievement: '森林魔法師',
  },
  23: {
    id: 23,
    text: '地圖帶你找到了森林的中心，那裡有最美麗的彩虹瀑布！',
    emoji: '🌈',
    mood: 'happy',
    choices: [
      { text: '在瀑布旁玩水', nextId: 24, points: 15 },
      { text: '爬上瀑布頂端', nextId: 25, points: 20 },
    ],
  },
  24: {
    id: 24,
    text: '你在彩虹瀑布度過了快樂的時光，結識了許多水中的朋友。',
    emoji: '🐠',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
  },
  25: {
    id: 25,
    text: '你爬到瀑布頂端，看到了整個森林的美景！獲得了「勇敢探險家」稱號！',
    emoji: '🏔️',
    mood: 'happy',
    isEnding: true,
    endingType: 'good',
    achievement: '勇敢探險家',
  },
};

export const getStoryStars = (score: number): number => {
  if (score >= 80) return 3;
  if (score >= 50) return 2;
  return 1;
};

export const createInitialStoryState = (): StoryState => ({
  currentNodeId: 1,
  totalPoints: 0,
  history: [1],
  completed: false,
  stars: 0,
});

export const chooseStory = (state: StoryState, nextId: number): StoryState => {
  if (state.completed) return state;

  const currentNode = STORY_NODES[state.currentNodeId];
  const choice = currentNode?.choices?.find((candidate) => candidate.nextId === nextId);
  if (choice === undefined) {
    throw new RangeError(`Story choice ${nextId} is not available from node ${state.currentNodeId}.`);
  }

  const nextNode = STORY_NODES[nextId];
  if (nextNode === undefined) {
    throw new RangeError(`Story node ${nextId} does not exist.`);
  }

  const totalPoints = state.totalPoints + choice.points;
  const completed = nextNode.isEnding === true;
  return {
    currentNodeId: nextId,
    totalPoints,
    history: [...state.history, nextId],
    completed,
    stars: completed ? getStoryStars(totalPoints) : 0,
  };
};

export const goBackStory = (state: StoryState): StoryState => {
  if (state.completed || state.history.length <= 1) return state;

  const history = state.history.slice(0, -1);
  const previousNodeId = history[history.length - 1];
  if (previousNodeId === undefined) return state;

  return {
    ...state,
    currentNodeId: previousNodeId,
    history,
  };
};

export const resetStory = (): StoryState => createInitialStoryState();
