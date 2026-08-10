export interface MissionSubTask {
  readonly id: string;
  readonly title: string;
  readonly completed: boolean;
}

export interface Mission {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly icon: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly type: 'daily';
  readonly completed: boolean;
  readonly subTasks: readonly MissionSubTask[];
}

export interface MissionState {
  readonly missions: readonly Mission[];
}

export type MissionEditorFields = Pick<Mission, 'startTime' | 'endTime' | 'title' | 'icon' | 'description'>;

const MISSION_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export const normalizeMissionEditorFields = (
  input: Partial<MissionEditorFields>,
): MissionEditorFields | null => {
  const startTime = input.startTime?.trim() ?? '';
  const endTime = input.endTime?.trim() ?? '';
  const title = input.title?.trim() ?? '';
  const icon = input.icon?.trim() ?? '';
  const description = input.description?.trim() ?? '';

  if (!MISSION_TIME_PATTERN.test(startTime) || !MISSION_TIME_PATTERN.test(endTime)) return null;
  if (title.length === 0 || icon.length === 0) return null;

  return { startTime, endTime, title, icon, description };
};

export const DEFAULT_MISSIONS: readonly Omit<Mission, 'completed'>[] = [
  {
    id: 'mission-1',
    startTime: '18:00',
    endTime: '18:05',
    title: '回家報到',
    description: '放下書包，洗手',
    icon: '🏠',
    type: 'daily',
    subTasks: [],
  },
  {
    id: 'mission-2',
    startTime: '18:05',
    endTime: '18:40',
    title: '吃晚餐',
    description: '專心吃飯，不挑食',
    icon: '🍽️',
    type: 'daily',
    subTasks: [],
  },
  {
    id: 'mission-3',
    startTime: '18:40',
    endTime: '18:55',
    title: '書包整理',
    description: '檢查聯絡簿，整理明天課本',
    icon: '🎒',
    type: 'daily',
    subTasks: [],
  },
  {
    id: 'mission-4',
    startTime: '18:55',
    endTime: '20:10',
    title: '作業闖關',
    description: '完成今日功課',
    icon: '📚',
    type: 'daily',
    subTasks: [
      { id: 'hw-1', title: '作業 A', completed: false },
      { id: 'hw-2', title: '作業 B', completed: false },
      { id: 'read', title: '閱讀', completed: false },
    ],
  },
  {
    id: 'mission-5',
    startTime: '20:10',
    endTime: '20:20',
    title: '運動時間',
    description: '跳繩或伸展',
    icon: '🤸‍♂️',
    type: 'daily',
    subTasks: [],
  },
  {
    id: 'mission-6',
    startTime: '20:20',
    endTime: '20:40',
    title: '收納整理',
    description: '收拾玩具和桌面',
    icon: '🧹',
    type: 'daily',
    subTasks: [],
  },
  {
    id: 'mission-7',
    startTime: '20:40',
    endTime: '21:00',
    title: '洗澡準備',
    description: '刷牙洗臉換睡衣',
    icon: '🛁',
    type: 'daily',
    subTasks: [
      { id: 'bath', title: '洗澡', completed: false },
      { id: 'clothes', title: '換衣', completed: false },
      { id: 'teeth', title: '刷牙', completed: false },
    ],
  },
  {
    id: 'mission-8',
    startTime: '21:00',
    endTime: '21:20',
    title: '今日總結',
    description: '分享今天最棒的事',
    icon: '✨',
    type: 'daily',
    subTasks: [],
  },
  {
    id: 'mission-9',
    startTime: '21:20',
    endTime: '22:00',
    title: '晚安時間',
    description: '準備上床睡覺',
    icon: '🌙',
    type: 'daily',
    subTasks: [],
  },
];

const cloneMission = (mission: Omit<Mission, 'completed'>): Mission => ({
  ...mission,
  completed: false,
  subTasks: mission.subTasks.map((subTask) => ({ ...subTask, completed: false })),
});

export const createInitialMissionState = (): MissionState => ({
  missions: DEFAULT_MISSIONS.map(cloneMission),
});

export const toggleMission = (state: MissionState, missionId: string): MissionState => ({
  missions: state.missions.map((mission) => (
    mission.id === missionId ? { ...mission, completed: !mission.completed } : mission
  )),
});

export const toggleMissionSubTask = (
  state: MissionState,
  missionId: string,
  subTaskId: string,
): MissionState => ({
  missions: state.missions.map((mission) => mission.id === missionId
    ? {
      ...mission,
      subTasks: mission.subTasks.map((subTask) => (
        subTask.id === subTaskId ? { ...subTask, completed: !subTask.completed } : subTask
      )),
    }
    : mission),
});

export const createSessionMissionId = (missions: readonly Mission[]): string => {
  const highestSessionId = missions.reduce((highest, mission) => {
    const match = /^mission-session-(\d+)$/.exec(mission.id);
    const value = match?.[1] === undefined ? 0 : Number(match[1]);
    return Number.isSafeInteger(value) ? Math.max(highest, value) : highest;
  }, 0);
  return `mission-session-${highestSessionId + 1}`;
};

export const addMission = (
  state: MissionState,
  input: Partial<MissionEditorFields>,
): MissionState => {
  const fields = normalizeMissionEditorFields(input);
  if (fields === null) return state;

  return {
    missions: [
      ...state.missions,
      {
        id: createSessionMissionId(state.missions),
        ...fields,
        type: 'daily',
        completed: false,
        subTasks: [],
      },
    ],
  };
};

export const updateMission = (
  state: MissionState,
  missionId: string,
  input: Partial<MissionEditorFields>,
): MissionState => {
  const fields = normalizeMissionEditorFields(input);
  if (fields === null || !state.missions.some((mission) => mission.id === missionId)) return state;

  return {
    missions: state.missions.map((mission) => (
      mission.id === missionId ? { ...mission, ...fields } : mission
    )),
  };
};

export const deleteMission = (state: MissionState, missionId: string): MissionState => {
  if (!state.missions.some((mission) => mission.id === missionId)) return state;
  return { missions: state.missions.filter((mission) => mission.id !== missionId) };
};

export const getCompletedMissionCount = (state: MissionState): number =>
  state.missions.filter((mission) => mission.completed).length;

export const areAllMissionsComplete = (state: MissionState): boolean =>
  state.missions.length > 0
  && state.missions.every((mission) => mission.completed);

export const getCurrentMissionId = (
  missions: readonly Mission[],
  currentTime: string,
): string | null => {
  const currentMission = missions.find((mission) => (
    currentTime >= mission.startTime && currentTime < mission.endTime
  ));
  return currentMission?.id ?? null;
};

export const resetMissionState = (): MissionState => createInitialMissionState();
