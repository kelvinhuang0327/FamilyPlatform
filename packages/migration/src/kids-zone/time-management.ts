export type TimeManagementPriority = 'high' | 'medium' | 'low';
export type TimeManagementStatus = 'active' | 'success' | 'game-over';
export type TimeManagementFailureReason = 'time-exhausted' | 'urgent-overdue';
export type TimeManagementFeedbackKind =
  | 'ready'
  | 'speedy'
  | 'good'
  | 'late'
  | 'combo'
  | 'skipped'
  | 'round-clear'
  | 'time-exhausted'
  | 'urgent-overdue'
  | 'success';

export interface TimeManagementTask {
  readonly id: number;
  readonly name: string;
  readonly duration: number;
  readonly priority: TimeManagementPriority;
  readonly deadline: number;
  readonly points: number;
  readonly emoji: string;
  readonly completed: boolean;
}

export interface TimeManagementReward {
  readonly text: string;
  readonly color: string;
  readonly scale?: number;
}

export interface TimeManagementFeedback {
  readonly kind: TimeManagementFeedbackKind;
  readonly text: string;
}

export interface TimeManagementState {
  readonly totalTime: number;
  readonly currentTime: number;
  readonly tasks: readonly TimeManagementTask[];
  readonly selectedTaskId: number | null;
  readonly completedTasks: readonly TimeManagementTask[];
  readonly overdueTaskIds: readonly number[];
  readonly score: number;
  readonly round: number;
  readonly maxRounds: number;
  readonly isComplete: boolean;
  readonly status: TimeManagementStatus;
  readonly gameOverReason: string;
  readonly failureReason: TimeManagementFailureReason | null;
  readonly combo: number;
  readonly heroRank: string;
  readonly feedback: TimeManagementFeedback;
  readonly reward: TimeManagementReward | null;
}

export type TimeManagementRandomSource = () => number;

export const TIME_MANAGEMENT_TOTAL_TIME = 60;
export const TIME_MANAGEMENT_MAX_ROUNDS = 3;
export const TIME_MANAGEMENT_SKIP_PENALTY = 5;

type TimeManagementKernel = {
  createSession: (random?: TimeManagementRandomSource) => TimeManagementState;
  selectTask: (state: TimeManagementState, taskId: number) => TimeManagementState;
  executeTask: (state: TimeManagementState, random?: TimeManagementRandomSource) => TimeManagementState;
  skipTask: (state: TimeManagementState) => TimeManagementState;
  restart: (random?: TimeManagementRandomSource) => TimeManagementState;
};

/*
 * Keep the gameplay kernel self-contained so the server-rendered page can use
 * the same transition implementation as the typed state module.
 */
const createTimeManagementKernel = (): TimeManagementKernel => {
  const totalTime = 60;
  const maxRounds = 3;
  const skipPenalty = 5;
  const taskTemplates = [
    { name: '拯救數學作業', emoji: '📐', baseDuration: 15, basePriority: 'high' },
    { name: '閱讀魔法書', emoji: '📚', baseDuration: 20, basePriority: 'medium' },
    { name: '清理基地', emoji: '🧹', baseDuration: 10, basePriority: 'low' },
    { name: '裝備檢查', emoji: '🎒', baseDuration: 5, basePriority: 'high' },
    { name: '手指靈活訓練', emoji: '🎹', baseDuration: 30, basePriority: 'medium' },
    { name: '撰寫英雄日誌', emoji: '✍️', baseDuration: 10, basePriority: 'low' },
    { name: '繪製秘密地圖', emoji: '🎨', baseDuration: 25, basePriority: 'high' },
    { name: '補充能量餐', emoji: '🍳', baseDuration: 15, basePriority: 'medium' },
    { name: '照顧神獸', emoji: '🐕', baseDuration: 5, basePriority: 'high' },
    { name: '體能特訓', emoji: '⚽', baseDuration: 20, basePriority: 'medium' },
  ];

  const feedback = (kind: TimeManagementFeedbackKind, text: string): TimeManagementFeedback => ({ kind, text });

  const rankForScore = (score: number): string => {
    if (score > 2000) return '傳奇英雄';
    if (score > 1500) return '超級英雄';
    if (score > 1000) return '正義使者';
    return '見習英雄';
  };

  const overdueIds = (tasks: readonly TimeManagementTask[], currentTime: number): number[] =>
    tasks.filter((task) => currentTime > task.deadline).map((task) => task.id);

  const generateTasks = (random: TimeManagementRandomSource): TimeManagementTask[] => {
    const taskCount = 5 + Math.floor(random() * 3);
    const shuffled = [...taskTemplates].sort(() => random() - 0.5).slice(0, taskCount);

    return shuffled.map((template, index) => {
      const duration = Math.max(5, template.baseDuration + (random() - 0.5) * 10);
      let deadline: number;
      if (template.basePriority === 'high') {
        deadline = 20 + random() * 15;
      } else if (template.basePriority === 'medium') {
        deadline = 30 + random() * 20;
      } else {
        deadline = 40 + random() * 20;
      }

      const points = template.basePriority === 'high'
        ? 100
        : template.basePriority === 'medium'
          ? 60
          : 30;

      return {
        id: index,
        name: template.name,
        duration: Math.floor(duration),
        priority: template.basePriority as TimeManagementPriority,
        deadline: Math.floor(deadline),
        points,
        emoji: template.emoji,
        completed: false,
      };
    });
  };

  const createSession = (random: TimeManagementRandomSource = Math.random): TimeManagementState => {
    const tasks = generateTasks(random);
    return {
      totalTime,
      currentTime: 0,
      tasks,
      selectedTaskId: null,
      completedTasks: [],
      overdueTaskIds: [],
      score: 0,
      round: 1,
      maxRounds,
      isComplete: false,
      status: 'active',
      gameOverReason: '',
      failureReason: null,
      combo: 0,
      heroRank: '見習英雄',
      feedback: feedback('ready', '請選擇一個任務開始行動！'),
      reward: null,
    };
  };

  const selectTask = (state: TimeManagementState, taskId: number): TimeManagementState => {
    if (state.status !== 'active' || !state.tasks.some((task) => task.id === taskId)) return state;
    return { ...state, selectedTaskId: taskId };
  };

  const fail = (
    state: TimeManagementState,
    reason: TimeManagementFailureReason,
    message: string,
  ): TimeManagementState => ({
    ...state,
    isComplete: true,
    status: 'game-over',
    gameOverReason: message,
    failureReason: reason,
    feedback: feedback(reason, message),
  });

  const executeTask = (
    state: TimeManagementState,
    random: TimeManagementRandomSource = Math.random,
  ): TimeManagementState => {
    if (state.status !== 'active' || state.selectedTaskId === null) return state;
    const task = state.tasks.find((candidate) => candidate.id === state.selectedTaskId);
    if (task === undefined) return state;

    if (state.currentTime + task.duration > totalTime) {
      return fail(state, 'time-exhausted', '時間耗盡！任務失敗！');
    }

    const newTime = state.currentTime + task.duration;
    let taskScore = 0;
    let combo = state.combo;
    let reward: TimeManagementReward;
    let taskFeedback: TimeManagementFeedback;

    if (newTime <= task.deadline) {
      taskScore = task.points;
      if (newTime < task.deadline - 10) {
        taskScore += 20;
        reward = { text: 'SPEEDY!', color: 'text-yellow-400', scale: 1.5 };
        taskFeedback = feedback('speedy', 'SPEEDY!');
      } else {
        reward = { text: 'GOOD!', color: 'text-green-400' };
        taskFeedback = feedback('good', 'GOOD!');
      }

      if (task.priority === 'high') {
        combo = state.combo + 1;
        if (state.combo > 0) {
          reward = {
            text: `${combo} COMBO!`,
            color: 'text-orange-500',
            scale: 1.2 + state.combo * 0.1,
          };
          taskFeedback = feedback('combo', reward.text);
        }
      }
    } else {
      const overtime = newTime - task.deadline;
      taskScore = Math.max(0, task.points - overtime * 2);
      combo = 0;
      reward = { text: 'LATE...', color: 'text-gray-500' };
      taskFeedback = feedback('late', 'LATE...');
    }

    const completedTask = { ...task, completed: true };
    const remainingTasks = state.tasks.filter((candidate) => candidate.id !== task.id);
    const nextState: TimeManagementState = {
      ...state,
      currentTime: newTime,
      tasks: remainingTasks,
      selectedTaskId: null,
      completedTasks: [...state.completedTasks, completedTask],
      overdueTaskIds: overdueIds(remainingTasks, newTime),
      score: state.score + taskScore,
      combo,
      feedback: taskFeedback,
      reward,
    };

    if (nextState.overdueTaskIds.some((taskId) =>
      remainingTasks.some((candidate) => candidate.id === taskId && candidate.priority === 'high'))
    ) {
      return fail(nextState, 'urgent-overdue', '緊急任務失敗！世界陷入危機！');
    }

    if (remainingTasks.length !== 0) return nextState;

    if (state.round < maxRounds) {
      const nextRoundTasks = generateTasks(random);
      const roundClearReward = { text: 'ROUND CLEAR!', color: 'text-purple-500', scale: 2 };
      return {
        ...nextState,
        currentTime: 0,
        tasks: nextRoundTasks,
        selectedTaskId: null,
        completedTasks: [],
        overdueTaskIds: [],
        round: state.round + 1,
        feedback: feedback('round-clear', roundClearReward.text),
        reward: roundClearReward,
      };
    }

    // The legacy page derives the final hero rank from the score captured by
    // the action closure, before the final task score is committed.
    const heroRank = rankForScore(state.score);
    return {
      ...nextState,
      isComplete: true,
      status: 'success',
      heroRank,
      feedback: feedback('success', `恭喜！你獲得了「${heroRank}」稱號！`),
      reward: null,
    };
  };

  const skipTask = (state: TimeManagementState): TimeManagementState => {
    if (state.status !== 'active' || state.selectedTaskId === null) return state;
    if (!state.tasks.some((task) => task.id === state.selectedTaskId)) return state;

    const newTime = state.currentTime + skipPenalty;
    if (newTime > totalTime) return fail(state, 'time-exhausted', '時間耗盡！');

    const reward = { text: 'SKIPPED', color: 'text-gray-400' };
    return {
      ...state,
      currentTime: newTime,
      selectedTaskId: null,
      combo: 0,
      overdueTaskIds: overdueIds(state.tasks, newTime),
      feedback: feedback('skipped', reward.text),
      reward,
    };
  };

  const restart = (random: TimeManagementRandomSource = Math.random): TimeManagementState => createSession(random);

  return { createSession, selectTask, executeTask, skipTask, restart };
};

const typedKernel = createTimeManagementKernel();

export const createInitialTimeManagementState = (
  random: TimeManagementRandomSource = Math.random,
): TimeManagementState => typedKernel.createSession(random);

export const selectTimeManagementTask = (
  state: TimeManagementState,
  taskId: number,
): TimeManagementState => typedKernel.selectTask(state, taskId);

export const executeTimeManagementTask = (
  state: TimeManagementState,
  random: TimeManagementRandomSource = Math.random,
): TimeManagementState => typedKernel.executeTask(state, random);

export const executeSelectedTimeManagementTask = executeTimeManagementTask;

export const skipTimeManagementTask = (state: TimeManagementState): TimeManagementState =>
  typedKernel.skipTask(state);

export const skipSelectedTimeManagementTask = skipTimeManagementTask;

export const restartTimeManagement = (
  random: TimeManagementRandomSource = Math.random,
): TimeManagementState => typedKernel.restart(random);

export const getTimeManagementBrowserKernelSource = (): string => createTimeManagementKernel.toString();
