import {
  areAllMissionsComplete,
  createInitialMissionState,
  getCompletedMissionCount,
  getCurrentMissionId,
  type Mission,
  type MissionState,
} from './mission.js';
import { DEFAULT_MISSION_REWARDS } from './mission-rewards.js';
import { MISSION_EXPORT_PATH } from './mission-pdf.js';

export const MISSION_REWARDS_DEMO_API_PATH = '/mission/api/demo';
export const MISSION_REWARDS_API_PATH = '/mission/api/rewards';
export const MISSION_PARENT_AUTH_API_PATH = '/mission/api/parent';

export interface MissionPageChild {
  readonly id: string;
  readonly name: string;
}

export interface MissionPageOptions {
  readonly demoOnlyMode?: boolean;
  readonly parentAuthConfigured?: boolean;
  readonly persistenceMode?: 'sqlite' | 'session-only';
  readonly children?: readonly MissionPageChild[];
}

const DEFAULT_PAGE_CHILDREN: readonly MissionPageChild[] = [
  { id: 'demo-child-a', name: '展示孩子 A' },
  { id: 'demo-child-b', name: '展示孩子 B' },
];

const rewardMissionIcons: Readonly<Record<string, string>> = {
  'shoes-home': '👟',
  'bright-teeth': '🪥',
  'toys-to-base': '🧸',
  'backpack-captain': '🎒',
  'story-time': '📖',
};

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Mission state could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

const currentTimeString = (): string => {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
};

const renderSubTasks = (mission: Mission): string => mission.subTasks.map((subTask) => `
          <button class="subtask-toggle" type="button" data-subtask-id="${escapeHtml(subTask.id)}"
            data-action="toggle-subtask" data-testid="subtask-${escapeHtml(subTask.id)}" aria-pressed="${String(subTask.completed)}">
            <span class="subtask-check" aria-hidden="true">○</span>
            <span>${escapeHtml(subTask.title)}</span>
          </button>`).join('');

const renderMission = (mission: Mission, currentMissionId: string | null): string => `
      <article class="mission-card${mission.id === currentMissionId ? ' is-active' : ''}"
        data-testid="mission-card" data-mission-id="${escapeHtml(mission.id)}"
        data-active="${String(mission.id === currentMissionId)}">
        <div class="mission-time" aria-label="任務時間">
          <strong>${escapeHtml(mission.startTime)}</strong>
          <span>至</span>
          <strong>${escapeHtml(mission.endTime)}</strong>
        </div>
        <div class="mission-main">
          <div class="mission-heading">
            <span class="mission-icon" aria-hidden="true">${escapeHtml(mission.icon)}</span>
            <div>
              <p class="active-label">目前進行中</p>
              <h2>${escapeHtml(mission.title)}</h2>
              <p class="mission-description">${escapeHtml(mission.description)}</p>
            </div>
          </div>
          <div class="mission-actions">
            <button class="mission-edit-button" type="button" data-action="edit-mission"
              data-testid="mission-edit-${escapeHtml(mission.id)}">編輯</button>
            <button class="mission-toggle" type="button" data-action="toggle-mission"
              data-testid="mission-toggle-${escapeHtml(mission.id)}" aria-pressed="${String(mission.completed)}">
              <span class="mission-status">${mission.completed ? '已完成' : '完成'}</span>
            </button>
          </div>
          ${mission.subTasks.length > 0 ? `<div class="subtasks" aria-label="${escapeHtml(mission.title)}子任務">${renderSubTasks(mission)}
          </div>` : ''}
        </div>
      </article>`;

const renderStyles = (): string => `<style>
    :root { color-scheme: light; font-family: ui-rounded, "Avenir Next", system-ui, sans-serif; color: #253247; background: #f4f8fb; }
    * { box-sizing: border-box; }
    body { margin: 0; min-width: 320px; background: linear-gradient(160deg, #f4f8fb 0%, #eaf3f7 100%); }
    button { font: inherit; }
    .reset-button, .export-pdf-button, .add-mission-button, .mission-edit-button, .mission-toggle, .subtask-toggle, .editor-cancel, .editor-submit, .editor-delete, .reward-button { min-height: 44px; }
    .adventure-field select { min-height: 44px; }
    .page { width: min(calc(100% - 2rem), 70rem); margin: 0 auto; padding: 1.25rem 0 3rem; }
    .header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; margin-bottom: 1.25rem; }
    h1, h2, p { margin-top: 0; }
    h1 { margin-bottom: .35rem; font-size: clamp(1.8rem, 5vw, 2.75rem); }
    .subtitle { margin-bottom: 0; color: #60738a; }
    .session-note { color: #60738a; font-size: .85rem; text-align: right; }
    .home-link { color: #315f76; font-weight: 800; text-decoration: none; white-space: nowrap; }
    .home-link:hover, .home-link:focus-visible { text-decoration: underline; }
    .progress-card { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; padding: 1rem 1.15rem; border: 1px solid #d6e5ed; border-radius: 1.2rem; background: rgba(255,255,255,.9); box-shadow: 0 .5rem 1.4rem rgba(41, 76, 99, .08); }
    .progress-card-summary { display: grid; gap: .25rem; }
    .progress-card p { margin: 0; font-weight: 800; }
    .mission-export-status { color: #60738a; font-size: .8rem; font-weight: 700; }
    .progress-card-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .6rem; }
    .reset-button, .export-pdf-button, .add-mission-button, .mission-edit-button, .mission-toggle, .subtask-toggle, .editor-cancel, .editor-submit, .editor-delete { cursor: pointer; }
    .reset-button { border: 1px solid #b8cfdb; border-radius: .75rem; padding: .65rem .9rem; color: #31566d; background: #fff; font-weight: 800; }
    .reset-button:hover, .reset-button:focus-visible { background: #edf7fb; }
    .export-pdf-button { border: 1px solid #315f76; border-radius: .75rem; padding: .65rem .9rem; color: #fff; background: #315f76; font-weight: 800; }
    .export-pdf-button:hover, .export-pdf-button:focus-visible { background: #244b5f; }
    .export-pdf-button:disabled { cursor: wait; opacity: .65; }
    .add-mission-button { width: 100%; margin-bottom: 1rem; border: 2px dashed #93b9c9; border-radius: 1rem; padding: .8rem 1rem; color: #315f76; background: #f7fcfe; font-weight: 900; }
    .add-mission-button:hover, .add-mission-button:focus-visible { border-color: #4c9abd; background: #edf8fc; }
    .editor-panel { margin-bottom: 1rem; padding: 1rem 1.15rem; border: 2px solid #9fc9d8; border-radius: 1.2rem; background: #fff; box-shadow: 0 .5rem 1.4rem rgba(41, 76, 99, .08); }
    .editor-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
    .editor-kicker { margin-bottom: .2rem; color: #6a8291; font-size: .75rem; font-weight: 900; letter-spacing: .04em; }
    .editor-header h2 { margin-bottom: 0; font-size: 1.2rem; }
    .editor-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .8rem; }
    .editor-field { display: grid; gap: .35rem; min-width: 0; }
    .editor-field-wide { grid-column: 1 / -1; }
    .editor-field label { color: #526a7b; font-size: .82rem; font-weight: 900; }
    .editor-field input { min-width: 0; width: 100%; border: 1px solid #c7dbe4; border-radius: .65rem; padding: .65rem .7rem; color: #253247; background: #fbfdfe; }
    .editor-field input:focus { outline: 2px solid #8cc5d8; outline-offset: 1px; }
    .editor-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .7rem; margin-top: 1rem; }
    .editor-actions-right { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .6rem; margin-left: auto; }
    .editor-cancel, .editor-submit, .editor-delete { border: 1px solid #c4d6df; border-radius: .7rem; padding: .6rem .85rem; font-weight: 900; }
    .editor-cancel { color: #526a7b; background: #f4f8fa; }
    .editor-submit { border-color: #3e8dad; color: #fff; background: #3e8dad; }
    .editor-delete { border-color: #e3a7a7; color: #a64b4b; background: #fff5f5; }
    .editor-error { margin: .8rem 0 0; color: #a64b4b; font-size: .85rem; font-weight: 800; }
    .missions { display: grid; gap: .85rem; }
    .mission-card { display: grid; grid-template-columns: 7rem 1fr; gap: 1rem; padding: 1rem; border: 2px solid #d9e6ec; border-radius: 1.3rem; background: rgba(255,255,255,.92); box-shadow: 0 .65rem 1.5rem rgba(41, 76, 99, .08); transition: border-color .2s, transform .2s, box-shadow .2s; }
    .mission-card.is-active { border-color: #f1ad43; box-shadow: 0 .7rem 1.5rem rgba(215, 143, 34, .18); transform: translateY(-1px); }
    .mission-card.is-complete { border-color: #6bb58c; background: #f7fffa; }
    .mission-time { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: .2rem; min-height: 5rem; border-right: 1px dashed #c7d8e1; color: #587087; }
    .mission-time strong:first-child { color: #2e617d; font-size: 1.15rem; }
    .mission-time span { font-size: .75rem; }
    .mission-main { min-width: 0; }
    .mission-heading { display: flex; align-items: flex-start; gap: .75rem; }
    .mission-icon { display: grid; flex: 0 0 3rem; place-items: center; width: 3rem; height: 3rem; border-radius: 1rem; background: #eef7fb; font-size: 1.8rem; }
    .mission-heading h2 { margin-bottom: .2rem; font-size: clamp(1.1rem, 3vw, 1.35rem); }
    .mission-description { margin-bottom: 0; color: #64778a; font-size: .9rem; }
    .active-label { display: none; margin-bottom: .15rem; color: #b06d08; font-size: .75rem; font-weight: 900; }
    .is-active .active-label { display: block; }
    .mission-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .45rem; margin-top: .75rem; }
    .mission-edit-button { border: 1px solid #b8cfdb; border-radius: 999px; padding: .4rem .7rem; color: #476176; background: #f7fbfc; font-size: .85rem; font-weight: 800; }
    .mission-toggle { border: 2px solid #afc4cf; border-radius: 999px; padding: .4rem .8rem; color: #476176; background: #fff; font-weight: 800; }
    .mission-edit-button:hover, .mission-edit-button:focus-visible, .mission-toggle:hover, .mission-toggle:focus-visible { border-color: #6ca9be; background: #edf7fb; }
    .mission-toggle[aria-pressed="true"] { border-color: #3e9967; color: #fff; background: #3e9967; }
    .subtasks { display: grid; gap: .45rem; margin-top: .8rem; }
    .subtask-toggle { display: flex; align-items: center; gap: .5rem; width: 100%; border: 1px solid #dbe7ed; border-radius: .7rem; padding: .5rem .65rem; color: #557084; background: #fbfdfe; text-align: left; }
    .subtask-toggle:hover, .subtask-toggle:focus-visible { border-color: #94bfd0; background: #f0f9fc; }
    .subtask-check { color: #7892a1; font-size: 1.2rem; line-height: 1; }
    .subtask-toggle[aria-pressed="true"] { border-color: #8cc5a4; color: #27734a; background: #f0fbf4; }
    .subtask-toggle[aria-pressed="true"] .subtask-check { color: #2d9860; }
    .completion { margin-top: 1rem; padding: 1.2rem; border: 2px solid #e5b44c; border-radius: 1.2rem; color: #80520b; background: #fff8df; text-align: center; }
    .completion h2 { margin-bottom: .35rem; }
    .completion p { margin-bottom: 0; }
    .adventure { margin: 1.25rem 0; padding: 1.1rem; border: 2px solid #c6b8ef; border-radius: 1.4rem; background: linear-gradient(145deg, #fff 0%, #f6f0ff 100%); box-shadow: 0 .65rem 1.5rem rgba(76, 58, 119, .1); }
    .adventure-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
    .adventure-header h2 { margin-bottom: .3rem; color: #46356d; font-size: clamp(1.4rem, 4vw, 1.85rem); }
    .adventure-intro { margin-bottom: .65rem; color: #675a81; }
    .demo-only-note, .local-review-note { display: inline-block; margin: 0 0 .9rem; border-radius: 999px; padding: .4rem .7rem; color: #694f17; background: #fff1c9; font-size: .82rem; font-weight: 900; }
    .parent-mode-button, .parent-login-submit, .parent-logout { min-height: 44px; border: 1px solid #75619d; border-radius: .7rem; padding: .55rem .8rem; color: #fff; background: #75619d; font-weight: 900; cursor: pointer; }
    .parent-auth-panel { margin: .3rem 0 .9rem; padding: .9rem; border: 1px solid #d3c6e8; border-radius: 1rem; background: #fff; }
    .parent-auth-panel h3 { margin-bottom: .5rem; color: #46356d; }
    .parent-auth-status, .parent-auth-error { margin: .4rem 0; color: #536176; font-weight: 800; }
    .parent-auth-error { color: #a64b4b; }
    .parent-login-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .7rem; margin-top: .6rem; }
    .parent-login-field { display: grid; gap: .3rem; color: #526078; font-size: .85rem; font-weight: 900; }
    .parent-login-field input { min-width: 0; min-height: 44px; border: 1px solid #c9bddf; border-radius: .65rem; padding: .6rem .7rem; }
    .parent-login-submit { grid-column: 1 / -1; }
    .adventure-controls { display: grid; grid-template-columns: minmax(12rem, .8fr) 1.2fr; align-items: end; gap: .8rem; margin-bottom: .8rem; }
    .adventure-field { display: grid; gap: .35rem; color: #526078; font-size: .85rem; font-weight: 900; }
    .adventure-field select { width: 100%; border: 1px solid #c9bddf; border-radius: .7rem; padding: .65rem .75rem; color: #382d51; background: #fff; font: inherit; }
    .child-xp-list { display: flex; flex-wrap: wrap; gap: .45rem; }
    .child-xp-chip { border: 1px solid #e1d7f3; border-radius: 999px; padding: .5rem .7rem; color: #51436e; background: #fff; font-size: .82rem; font-weight: 900; }
    .child-xp-chip.is-selected { border-color: #8067bd; color: #fff; background: #8067bd; }
    .adventure-status { min-height: 1.4rem; margin: .4rem 0 .65rem; color: #5e5273; font-size: .85rem; font-weight: 800; }
    .reward-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: .7rem; }
    .reward-card { display: grid; align-content: start; gap: .4rem; min-width: 0; border: 1px solid #e0d8ee; border-radius: 1rem; padding: .85rem; background: rgba(255,255,255,.9); }
    .reward-heading { display: flex; align-items: center; gap: .55rem; }
    .reward-icon { font-size: 2rem; line-height: 1; }
    .reward-heading h3 { margin: 0; color: #372a52; font-size: 1.05rem; }
    .reward-xp { margin: 0; color: #725ba0; font-size: .85rem; font-weight: 900; }
    .reward-state { min-height: 2.5em; margin: 0; color: #536176; font-size: .87rem; font-weight: 800; }
    .reward-actions { display: flex; flex-wrap: wrap; gap: .4rem; }
    .reward-button { border: 1px solid #9e8ac8; border-radius: .7rem; padding: .5rem .65rem; color: #4e3c75; background: #f8f4ff; font-weight: 900; cursor: pointer; }
    .reward-button.is-parent { border-color: #7e6aa7; color: #fff; background: #75619d; }
    .reward-button:hover:not(:disabled), .reward-button:focus-visible:not(:disabled) { outline: 2px solid #ae9bd7; outline-offset: 1px; }
    .reward-button:disabled { cursor: default; opacity: .55; }
    .reward-parent-label { width: 100%; margin: .3rem 0 0; color: #76658f; font-size: .75rem; font-weight: 900; }
    .pet-card { display: grid; grid-template-columns: minmax(8rem, .7fr) minmax(0, 1.3fr); align-items: center; gap: 1rem; margin: .1rem 0 .85rem; padding: .85rem; border: 2px solid #d8cbee; border-radius: 1.1rem; background: #fff; }
    .pet-visual { display: grid; justify-items: center; gap: .25rem; min-width: 0; }
    .pet-dragon { display: block; width: min(100%, 11rem); height: auto; overflow: visible; animation: dragon-bob 2.8s ease-in-out infinite; }
    .pet-stage-label { margin: 0; color: #4e3c75; font-size: .92rem; font-weight: 900; text-align: center; }
    .pet-details { min-width: 0; }
    .pet-details h3 { margin: 0 0 .3rem; color: #372a52; font-size: 1.2rem; overflow-wrap: anywhere; }
    .pet-level, .pet-total-xp, .pet-progress-copy { margin: .25rem 0; color: #51436e; font-weight: 900; }
    .pet-level { font-size: 1rem; }
    .pet-progress-track { height: .9rem; margin: .5rem 0; overflow: hidden; border: 1px solid #ac9acb; border-radius: 999px; background: #f1edf8; }
    .pet-progress-fill { height: 100%; border-radius: inherit; background: repeating-linear-gradient(135deg, #8067bd 0 9px, #a891d8 9px 18px); }
    @keyframes dragon-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-4px); } }
    [hidden] { display: none !important; }
    @media (max-width: 520px) {
      body { min-width: 0; }
      .page { width: min(calc(100% - 1rem), 70rem); padding-top: .75rem; }
      .header { flex-direction: column; }
      .session-note { text-align: left; }
      .progress-card { align-items: flex-start; flex-direction: column; }
      .mission-card { grid-template-columns: 1fr; gap: .75rem; }
      .mission-time { flex-direction: row; justify-content: flex-start; min-height: auto; border-right: 0; border-bottom: 1px dashed #c7d8e1; padding-bottom: .65rem; }
      .mission-time span { margin: 0 .15rem; }
      .mission-actions { justify-content: flex-start; }
      .editor-grid { grid-template-columns: 1fr; }
      .editor-field-wide { grid-column: auto; }
      .editor-actions-right { margin-left: 0; }
      .adventure-controls { grid-template-columns: 1fr; }
      .adventure-header { flex-direction: column; }
      .parent-login-form { grid-template-columns: 1fr; }
      .pet-card { grid-template-columns: 1fr; gap: .35rem; }
      .pet-dragon { width: min(8rem, 55vw); }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { scroll-behavior: auto !important; animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; }
    }
  </style>`;

const renderClientScript = (initialState: MissionState, options: MissionPageOptions): string => {
  const demoOnlyMode = options.demoOnlyMode === true;
  const parentAuthConfigured = options.parentAuthConfigured === true;
  const serializedState = serializeForScript(initialState);
  const serializedChildren = serializeForScript(options.children ?? DEFAULT_PAGE_CHILDREN);
  const serializedRewardDefinitions = serializeForScript(DEFAULT_MISSION_REWARDS.map((mission) => ({
    ...mission,
    icon: rewardMissionIcons[mission.id] ?? '⭐',
  })));
  return `<script>
    const initialMissionState = ${serializedState};
    const missionChildren = ${serializedChildren};
    const missionRewardDefinitions = ${serializedRewardDefinitions};
    const missionRewardsDemoApi = '${MISSION_REWARDS_DEMO_API_PATH}';
    const missionRewardsApi = '${MISSION_REWARDS_API_PATH}';
    const missionParentAuthApi = '${MISSION_PARENT_AUTH_API_PATH}';
    const missionDemoOnlyMode = ${String(demoOnlyMode)};
    const missionParentAuthConfigured = ${String(parentAuthConfigured)};
    let missionState = JSON.parse(JSON.stringify(initialMissionState));
    let editingMissionId = null;
    let demoRewardState = null;
    let demoChildren = [];
    let demoLocalDate = '';
    let selectedDemoChildId = 'demo-child-a';
    let parentCsrfToken = null;
    let parentSession = { authenticated: false, parentId: null, expiresAt: null };

    const missionList = document.querySelector('[data-testid="mission-list"]');
    const editor = document.querySelector('[data-testid="mission-editor"]');
    const editorForm = document.querySelector('[data-testid="mission-editor-form"]');
    const editorError = document.querySelector('[data-testid="mission-editor-error"]');
    const editorTitle = document.querySelector('[data-testid="mission-editor-title"]');
    const editorSubmit = document.querySelector('[data-testid="mission-editor-submit"]');
    const editorDelete = document.querySelector('[data-testid="mission-editor-delete"]');
    const exportButton = document.querySelector('[data-testid="mission-export-pdf"]');
    const exportStatus = document.querySelector('[data-testid="mission-export-status"]');
    const rewardChildSelect = document.querySelector('[data-testid="demo-child-select"]');
    const childXpList = document.querySelector('[data-testid="demo-child-xp-list"]');
    const petCard = document.querySelector('[data-testid="pet-progress-card"]');
    const rewardList = document.querySelector('[data-testid="mission-reward-list"]');
    const rewardStatus = document.querySelector('[data-testid="mission-reward-status"]');
    const parentModeButton = document.querySelector('[data-testid="parent-mode-open"]');
    const parentAuthPanel = document.querySelector('[data-testid="parent-auth-panel"]');
    const parentAuthStatus = document.querySelector('[data-testid="parent-auth-status"]');
    const parentLoginForm = document.querySelector('[data-testid="parent-login-form"]');
    const parentLoginError = document.querySelector('[data-testid="parent-login-error"]');
    const parentLogoutButton = document.querySelector('[data-testid="parent-logout"]');

    const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[character]);

    const editorField = (name) => editorForm.querySelector('[name="' + name + '"]');
    const setEditorError = (message) => {
      editorError.textContent = message;
      editorError.hidden = message.length === 0;
    };

    const readEditorFields = () => ({
      startTime: editorField('startTime').value.trim(),
      endTime: editorField('endTime').value.trim(),
      title: editorField('title').value.trim(),
      icon: editorField('icon').value.trim(),
      description: editorField('description').value.trim()
    });

    const normalizeEditorFields = (fields) => {
      const timePattern = /^(?:[01]\\d|2[0-3]):[0-5]\\d$/;
      if (!timePattern.test(fields.startTime) || !timePattern.test(fields.endTime)) {
        return { error: '請輸入有效的開始與結束時間。' };
      }
      if (fields.title.length === 0) return { error: '請填寫任務名稱。' };
      if (fields.icon.length === 0) return { error: '請填寫圖示。' };
      return { fields };
    };

    const createSessionMissionId = () => {
      const highestSessionId = missionState.missions.reduce((highest, mission) => {
        const match = /^mission-session-(\\d+)$/.exec(mission.id);
        const value = match ? Number(match[1]) : 0;
        return Number.isSafeInteger(value) ? Math.max(highest, value) : highest;
      }, 0);
      return 'mission-session-' + (highestSessionId + 1);
    };

    const currentTime = () => {
      const now = new Date();
      return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    };

    const currentMissionId = () => missionState.missions.find((mission) => (
      currentTime() >= mission.startTime && currentTime() < mission.endTime
    ))?.id ?? null;

    const renderMissionCard = (mission, activeId) => {
      const subTasks = mission.subTasks.map((subTask) => (
        '<button class="subtask-toggle" type="button" data-subtask-id="' + escapeHtml(subTask.id) + '"' +
        ' data-action="toggle-subtask" data-testid="subtask-' + escapeHtml(subTask.id) + '"' +
        ' aria-pressed="' + String(subTask.completed) + '">' +
        '<span class="subtask-check" aria-hidden="true">' + (subTask.completed ? '✓' : '○') + '</span>' +
        '<span>' + escapeHtml(subTask.title) + '</span></button>'
      )).join('');
      return '<article class="mission-card' +
        (mission.id === activeId ? ' is-active' : '') +
        (mission.completed ? ' is-complete' : '') +
        '" data-testid="mission-card" data-mission-id="' + escapeHtml(mission.id) +
        '" data-active="' + String(mission.id === activeId) + '">' +
        '<div class="mission-time" aria-label="任務時間"><strong>' + escapeHtml(mission.startTime) +
        '</strong><span>至</span><strong>' + escapeHtml(mission.endTime) + '</strong></div>' +
        '<div class="mission-main"><div class="mission-heading"><span class="mission-icon" aria-hidden="true">' +
        escapeHtml(mission.icon) + '</span><div><p class="active-label">目前進行中</p><h2>' +
        escapeHtml(mission.title) + '</h2><p class="mission-description">' + escapeHtml(mission.description) +
        '</p></div></div><div class="mission-actions">' +
        '<button class="mission-edit-button" type="button" data-action="edit-mission" data-testid="mission-edit-' +
        escapeHtml(mission.id) + '">編輯</button>' +
        '<button class="mission-toggle" type="button" data-action="toggle-mission" data-testid="mission-toggle-' +
        escapeHtml(mission.id) + '" aria-pressed="' + String(mission.completed) + '"><span class="mission-status">' +
        (mission.completed ? '已完成' : '完成') + '</span></button></div>' +
        (subTasks.length > 0 ? '<div class="subtasks" aria-label="' + escapeHtml(mission.title) + '子任務">' + subTasks + '</div>' : '') +
        '</div></article>';
    };

    const render = () => {
      const completedCount = missionState.missions.filter((mission) => mission.completed).length;
      const activeId = currentMissionId();
      const missionCount = missionState.missions.length;
      missionList.innerHTML = missionState.missions.map((mission) => renderMissionCard(mission, activeId)).join('');
      document.querySelector('[data-testid="mission-progress"]').textContent = '完成 ' + completedCount + ' / ' + missionCount + ' 個任務';
      document.querySelector('[data-testid="mission-completion"]').hidden = missionCount === 0 || completedCount !== missionCount;
    };

    const petStageForLevel = (level) => level >= 5
      ? { key: 'adventurer', label: '探險小龍' }
      : level >= 3 ? { key: 'growing', label: '成長小龍' }
        : { key: 'baby', label: '小龍寶寶' };

    const renderDragon = (stage) => {
      const wings = stage === 'baby'
        ? '<path d="M62 91 Q31 58 28 88 Q32 111 68 119Z" fill="#a8e0d4" stroke="#426f73" stroke-width="4"/><path d="M138 91 Q169 58 172 88 Q168 111 132 119Z" fill="#a8e0d4" stroke="#426f73" stroke-width="4"/>'
        : '<path d="M62 94 Q22 47 20 82 Q22 112 66 124Z" fill="#9bdbca" stroke="#426f73" stroke-width="4"/><path d="M138 94 Q178 47 180 82 Q178 112 134 124Z" fill="#9bdbca" stroke="#426f73" stroke-width="4"/><path d="M31 84 Q44 91 54 105 M169 84 Q156 91 146 105" fill="none" stroke="#6eb8a9" stroke-width="4" stroke-linecap="round"/>';
      const horns = stage === 'baby'
        ? '<path d="M75 53 Q70 37 82 43 L91 57 M109 57 L118 43 Q130 37 125 53" fill="#ffe29a" stroke="#426f73" stroke-width="4" stroke-linejoin="round"/>'
        : '<path d="M72 55 Q62 28 81 38 L94 57 M106 57 L119 38 Q138 28 128 55" fill="#ffe29a" stroke="#426f73" stroke-width="4" stroke-linejoin="round"/>';
      const explorerGear = stage === 'adventurer'
        ? '<path d="M53 104 Q39 98 39 116 L45 145 Q57 151 67 140 L64 112Z" fill="#c67b4d" stroke="#60412f" stroke-width="4"/><path d="M71 95 Q100 110 129 95 L135 106 Q101 125 65 106Z" fill="#f4bd54" stroke="#8f6226" stroke-width="3"/><path d="M66 42 Q99 21 134 42 L128 51 Q101 45 72 53Z" fill="#72a4d5" stroke="#426080" stroke-width="4"/><path d="M100 31 L100 22" stroke="#426080" stroke-width="4" stroke-linecap="round"/>'
        : '';
      return '<svg class="pet-dragon pet-dragon-' + stage + '" data-testid="pet-dragon" viewBox="0 0 200 180" role="img" aria-label="原創小龍插圖" xmlns="http://www.w3.org/2000/svg">' +
        '<ellipse cx="100" cy="163" rx="48" ry="8" fill="#d8d1e5"/>' + wings +
        '<path d="M64 94 Q63 68 79 58 Q100 47 121 58 Q137 68 136 96 L130 139 Q100 155 70 139Z" fill="#83d0c3" stroke="#426f73" stroke-width="4" stroke-linejoin="round"/>' +
        '<ellipse cx="100" cy="119" rx="22" ry="25" fill="#fff0c4" stroke="#ba9861" stroke-width="3"/>' + horns + explorerGear +
        '<ellipse cx="84" cy="82" rx="5" ry="7" fill="#263b46"/><ellipse cx="116" cy="82" rx="5" ry="7" fill="#263b46"/>' +
        '<circle cx="82" cy="80" r="1.5" fill="#fff"/><circle cx="114" cy="80" r="1.5" fill="#fff"/>' +
        '<path d="M91 96 Q100 103 109 96" fill="none" stroke="#8b5961" stroke-width="3" stroke-linecap="round"/>' +
        '<circle cx="72" cy="94" r="5" fill="#f3a59a"/><circle cx="128" cy="94" r="5" fill="#f3a59a"/>' +
        '</svg>';
    };

    const renderPetProgress = (child) => {
      const progress = child.petProgress;
      const stage = petStageForLevel(progress.level);
      const progressText = '目前 ' + progress.xpInCurrentLevel + ' XP，距離下一級還差 ' +
        progress.xpNeededForNextLevel + ' XP';
      return '<div class="pet-card" data-testid="pet-progress" data-child-id="' + escapeHtml(child.id) +
        '" data-level="' + escapeHtml(progress.level) + '" data-total-xp="' + escapeHtml(progress.totalXp) + '">' +
        '<div class="pet-visual">' + renderDragon(stage.key) + '<p class="pet-stage-label" data-testid="pet-stage">' +
        stage.label + '</p></div><div class="pet-details"><p class="pet-level" data-testid="pet-level">Lv. ' +
        escapeHtml(progress.level) + '</p><h3>' + escapeHtml(child.name) + '的小龍</h3><p class="pet-total-xp" data-testid="pet-total-xp">⭐ 累積 ' +
        escapeHtml(progress.totalXp) + ' XP</p><div class="pet-progress-track" role="progressbar" aria-label="小龍升級進度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
        escapeHtml(progress.progressPercent) + '" aria-valuetext="' + escapeHtml(progressText) + '"><div class="pet-progress-fill" style="width:' +
        escapeHtml(progress.progressPercent) + '%"></div></div><p class="pet-progress-copy" data-testid="pet-progress-copy">' +
        escapeHtml(progressText) + '</p></div></div>';
    };

    const renderMissionRewards = () => {
      if (!demoRewardState) return;
      const selectedChild = demoChildren.find((child) => child.id === selectedDemoChildId) ?? demoChildren[0];
      if (!selectedChild) return;
      selectedDemoChildId = selectedChild.id;
      petCard.innerHTML = renderPetProgress(selectedChild);
      petCard.setAttribute('aria-busy', 'false');
      rewardChildSelect.innerHTML = demoChildren.map((child) => (
        '<option value="' + escapeHtml(child.id) + '"' + (child.id === selectedDemoChildId ? ' selected' : '') + '>' +
        escapeHtml(child.name) + (missionDemoOnlyMode ? '（合成展示資料）' : '') + '</option>'
      )).join('');
      childXpList.innerHTML = demoChildren.map((child) => (
        '<span class="child-xp-chip' + (child.id === selectedDemoChildId ? ' is-selected' : '') + '"' +
        ' data-testid="child-xp-' + escapeHtml(child.id) + '" aria-current="' +
        String(child.id === selectedDemoChildId) + '">' + escapeHtml(child.name) + '：⭐ ' +
        String(child.petProgress.totalXp) + ' XP</span>'
      )).join('');

      rewardList.innerHTML = missionRewardDefinitions.map((mission) => {
        const submission = demoRewardState.submissions
          .filter((item) => item.childId === selectedDemoChildId
            && item.missionId === mission.id && item.localDate === demoLocalDate)
          .sort((left, right) => right.attempt - left.attempt)[0];
        const statusText = !submission ? '還沒開始，完成後送出給大人看。'
          : submission.status === 'pending' ? '⏳ 已送出，等待家長確認！'
            : submission.status === 'approved' ? '🌟 已核准，今天得到 ' + mission.xp + ' XP！'
              : '🔁 再挑戰一次，完成後可以重新送出！';
        const submissionButtonLabel = submission?.status === 'pending' ? '等待確認中…'
          : submission?.status === 'approved' ? '今天已領到星星'
            : submission?.status === 'needs_retry' ? '我再試一次！' : '我完成了！';
        const submissionDisabled = submission?.status === 'pending' || submission?.status === 'approved';
        const parentActions = submission?.status !== 'pending' ? '' : missionDemoOnlyMode
          ? '<p class="reward-parent-label">模擬家長確認（僅展示）</p><div class="reward-actions">' +
            '<button class="reward-button is-parent" type="button" data-action="approve-reward" data-submission-id="' +
            escapeHtml(submission.id) + '">👍 確認完成</button>' +
            '<button class="reward-button" type="button" data-action="retry-reward" data-submission-id="' +
            escapeHtml(submission.id) + '">↩ 再試一次</button></div>'
          : parentSession.authenticated
            ? '<p class="reward-parent-label">家長模式｜已驗證</p><div class="reward-actions">' +
              '<button class="reward-button is-parent" type="button" data-action="approve-reward" data-submission-id="' +
              escapeHtml(submission.id) + '">👍 確認完成</button>' +
              '<button class="reward-button" type="button" data-action="retry-reward" data-submission-id="' +
              escapeHtml(submission.id) + '">↩ 再試一次</button></div>'
            : '<p class="reward-parent-label">等待家長登入後確認</p>';
        return '<article class="reward-card" data-testid="reward-card-' + escapeHtml(mission.id) + '">' +
          '<div class="reward-heading"><span class="reward-icon" aria-hidden="true">' + escapeHtml(mission.icon) +
          '</span><h3>' + escapeHtml(mission.title) + '</h3></div><p class="reward-xp">完成可得 ' +
          String(mission.xp) + ' XP</p><p class="reward-state" data-testid="reward-state-' + escapeHtml(mission.id) + '">' +
          statusText + (submission ? '（第 ' + submission.attempt + ' 次）' : '') + '</p>' +
          '<div class="reward-actions"><button class="reward-button" type="button" data-action="submit-reward"' +
          ' data-mission-id="' + escapeHtml(mission.id) + '"' + (submissionDisabled ? ' disabled' : '') + '>' +
          submissionButtonLabel + '</button></div>' + parentActions + '</article>';
      }).join('');
    };

    const applyRewardResponse = (payload) => {
      const expectedMode = missionDemoOnlyMode ? 'demo-only' : 'local-parent-auth';
      if (payload.mode !== expectedMode || !Array.isArray(payload.children) || !payload.rewardState ||
        payload.children.some((child) => !child.petProgress)) {
        throw new Error('任務資料格式不正確。');
      }
      demoChildren = payload.children;
      demoRewardState = payload.rewardState;
      demoLocalDate = payload.localDate;
      if (!demoChildren.some((child) => child.id === selectedDemoChildId)) {
        selectedDemoChildId = demoChildren[0]?.id ?? '';
      }
      renderMissionRewards();
    };

    const applyParentSession = (payload) => {
      parentCsrfToken = typeof payload.csrfToken === 'string' ? payload.csrfToken : null;
      parentSession = {
        authenticated: payload.authenticated === true,
        parentId: typeof payload.parentId === 'string' ? payload.parentId : null,
        expiresAt: typeof payload.expiresAt === 'string' ? payload.expiresAt : null
      };
      parentAuthStatus.textContent = parentSession.authenticated
        ? '已登入家長 ' + parentSession.parentId + '；Session 到期時間 ' + parentSession.expiresAt
        : missionParentAuthConfigured ? '尚未登入。孩子仍可送出任務，核准需要家長驗證。'
          : '這台本機伺服器尚未設定可信家長驗證器，核准功能已關閉。';
      if (parentLoginForm) parentLoginForm.hidden = parentSession.authenticated || !missionParentAuthConfigured;
      parentLogoutButton.hidden = !parentSession.authenticated;
      parentModeButton.textContent = parentSession.authenticated ? '家長模式（已登入）' : '家長入口';
      renderMissionRewards();
    };

    const loadParentSession = async () => {
      try {
        const response = await fetch(missionParentAuthApi + '/session', {
          headers: { Accept: 'application/json' }, credentials: 'same-origin'
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || '家長 Session 載入失敗。');
        applyParentSession(payload);
      } catch (error) {
        parentCsrfToken = null;
        parentAuthStatus.textContent = error instanceof Error ? error.message : '家長 Session 載入失敗。';
      }
    };

    const loadRewardState = async () => {
      try {
        const apiRoot = missionDemoOnlyMode ? missionRewardsDemoApi : missionRewardsApi;
        const response = await fetch(apiRoot + '/state', { headers: { Accept: 'application/json' } });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || '任務資料載入失敗。');
        applyRewardResponse(payload);
      } catch (error) {
        rewardStatus.textContent = error instanceof Error ? error.message : '任務資料載入失敗，請重新整理。';
      }
    };

    const submitRewardAction = async (path, input, successMessage, celebrateLevelUp = false, celebrationChildId = selectedDemoChildId) => {
      const previousLevel = demoChildren.find((child) => child.id === celebrationChildId)?.petProgress.level;
      rewardList.setAttribute('aria-busy', 'true');
      try {
        if (!parentCsrfToken) throw new Error('要求驗證尚未準備好，請重新整理頁面。');
        const response = await fetch(path, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': parentCsrfToken
          },
          body: JSON.stringify(input)
        });
        const payload = await response.json();
        if (payload.csrfToken) parentCsrfToken = payload.csrfToken;
        if (payload.mode === 'demo-only' || payload.mode === 'local-parent-auth') applyRewardResponse(payload);
        if (!response.ok) {
          if (!missionDemoOnlyMode && response.status === 401) {
            await loadParentSession();
            await loadRewardState();
          }
          throw new Error(payload.error || '這次沒有更新任務。');
        }
        const updatedChild = demoChildren.find((child) => child.id === celebrationChildId);
        if (celebrateLevelUp && previousLevel !== undefined && updatedChild && updatedChild.petProgress.level > previousLevel) {
          rewardStatus.textContent = '🎉 太棒了！' + updatedChild.name + '的小龍升到 Lv. ' + updatedChild.petProgress.level + '！';
        } else {
          rewardStatus.textContent = successMessage;
        }
      } catch (error) {
        rewardStatus.textContent = error instanceof Error ? error.message : '展示任務暫時無法更新。';
      } finally {
        rewardList.removeAttribute('aria-busy');
      }
    };

    parentModeButton.addEventListener('click', () => {
      parentAuthPanel.hidden = !parentAuthPanel.hidden;
    });

    if (parentLoginForm) parentLoginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!parentCsrfToken) {
        parentLoginError.textContent = '要求驗證尚未準備好，請重新整理頁面。';
        return;
      }
      const username = parentLoginForm.elements.namedItem('username').value;
      const passwordField = parentLoginForm.elements.namedItem('password');
      const password = passwordField.value;
      passwordField.value = '';
      parentLoginError.textContent = '';
      try {
        const response = await fetch(missionParentAuthApi + '/login', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': parentCsrfToken },
          body: JSON.stringify({ credentials: { username, password } })
        });
        const payload = await response.json();
        if (payload.csrfToken) parentCsrfToken = payload.csrfToken;
        if (!response.ok) throw new Error(payload.error || '無法登入家長模式。');
        parentLoginError.textContent = '';
        applyParentSession(payload);
        await loadRewardState();
        rewardStatus.textContent = '家長已登入，可以確認待審核任務。';
      } catch (error) {
        parentLoginError.textContent = error instanceof Error ? error.message : '無法登入家長模式。';
      }
    });

    parentLogoutButton.addEventListener('click', async () => {
      if (!parentCsrfToken) return;
      try {
        const response = await fetch(missionParentAuthApi + '/logout', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': parentCsrfToken },
          body: '{}'
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || '無法登出家長模式。');
        applyParentSession(payload);
        await loadRewardState();
        rewardStatus.textContent = '家長已登出；待審核任務仍會等待家長確認。';
      } catch (error) {
        parentAuthStatus.textContent = error instanceof Error ? error.message : '無法登出家長模式。';
      }
    });

    rewardChildSelect.addEventListener('change', () => {
      selectedDemoChildId = rewardChildSelect.value;
      renderMissionRewards();
    });

    rewardList.addEventListener('click', (event) => {
      if (!(event.target instanceof Element)) return;
      const actionTarget = event.target.closest('[data-action]');
      if (!actionTarget || !demoRewardState) return;
      if (actionTarget.dataset.action === 'submit-reward') {
        const apiRoot = missionDemoOnlyMode ? missionRewardsDemoApi : missionRewardsApi;
        void submitRewardAction(apiRoot + '/submit', {
          childId: selectedDemoChildId,
          missionId: actionTarget.dataset.missionId
        }, '已送出！等待家長確認後才會增加 XP。');
      } else if (actionTarget.dataset.action === 'approve-reward' || actionTarget.dataset.action === 'retry-reward') {
        const approved = actionTarget.dataset.action === 'approve-reward';
        const submission = demoRewardState.submissions.find((item) => item.id === actionTarget.dataset.submissionId);
        const reviewPath = missionDemoOnlyMode
          ? missionRewardsDemoApi + '/review'
          : missionParentAuthApi + '/review';
        void submitRewardAction(reviewPath, {
          submissionId: actionTarget.dataset.submissionId,
          decision: approved ? 'approved' : 'needs_retry'
        }, approved ? (missionDemoOnlyMode ? '展示確認完成，星星已加入累積 XP。' : '已確認完成，星星已加入累積 XP。')
          : '已退回，孩子可以再試一次。', approved, submission?.childId ?? selectedDemoChildId);
      }
    });

    const closeEditor = () => {
      editingMissionId = null;
      editor.hidden = true;
      setEditorError('');
    };

    const openEditor = (missionId = null) => {
      const mission = missionId === null ? null : missionState.missions.find((item) => item.id === missionId);
      if (missionId !== null && !mission) return;
      editingMissionId = mission?.id ?? null;
      const fields = mission ?? { startTime: '18:00', endTime: '18:30', title: '', icon: '📝', description: '' };
      editorField('startTime').value = fields.startTime;
      editorField('endTime').value = fields.endTime;
      editorField('title').value = fields.title;
      editorField('icon').value = fields.icon;
      editorField('description').value = fields.description;
      editorTitle.textContent = mission ? '編輯任務' : '新增任務';
      editorSubmit.textContent = mission ? '儲存變更' : '新增任務';
      editorDelete.hidden = !mission;
      setEditorError('');
      editor.hidden = false;
      editorField('title').focus();
    };

    missionList.addEventListener('click', (event) => {
      if (!(event.target instanceof Element)) return;
      const actionTarget = event.target.closest('[data-action]');
      const card = actionTarget?.closest('[data-testid="mission-card"]');
      const missionId = card?.dataset.missionId;
      if (!actionTarget || missionId === undefined) return;
      if (actionTarget.dataset.action === 'toggle-mission') {
        missionState = {
          missions: missionState.missions.map((mission) => (
            mission.id === missionId ? { ...mission, completed: !mission.completed } : mission
          )),
        };
        render();
      } else if (actionTarget.dataset.action === 'toggle-subtask') {
        const subtaskId = actionTarget.dataset.subtaskId;
        missionState = {
          missions: missionState.missions.map((mission) => mission.id !== missionId
            ? mission
            : {
              ...mission,
              subTasks: mission.subTasks.map((subTask) => (
                subTask.id === subtaskId ? { ...subTask, completed: !subTask.completed } : subTask
              )),
            }),
        };
        render();
      } else if (actionTarget.dataset.action === 'edit-mission') {
        openEditor(missionId);
      }
    });

    document.querySelector('[data-testid="mission-add"]').addEventListener('click', () => openEditor());
    document.querySelectorAll('[data-action="cancel-editor"]').forEach((button) => {
      button.addEventListener('click', closeEditor);
    });

    editorForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const result = normalizeEditorFields(readEditorFields());
      if (result.error) {
        setEditorError(result.error);
        return;
      }
      if (editingMissionId === null) {
        missionState = {
          missions: [
            ...missionState.missions,
            {
              id: createSessionMissionId(),
              ...result.fields,
              type: 'daily',
              completed: false,
              subTasks: [],
            },
          ],
        };
      } else if (missionState.missions.some((mission) => mission.id === editingMissionId)) {
        missionState = {
          missions: missionState.missions.map((mission) => (
            mission.id === editingMissionId ? { ...mission, ...result.fields } : mission
          )),
        };
      }
      closeEditor();
      render();
    });

    editorDelete.addEventListener('click', () => {
      if (editingMissionId === null || !window.confirm('確定要刪除這個任務嗎？')) return;
      missionState = { missions: missionState.missions.filter((mission) => mission.id !== editingMissionId) };
      closeEditor();
      render();
    });

    document.querySelector('[data-testid="mission-reset"]').addEventListener('click', () => {
      missionState = JSON.parse(JSON.stringify(initialMissionState));
      closeEditor();
      render();
    });

    const setExportStatus = (message) => {
      exportStatus.textContent = message;
      exportStatus.hidden = message.length === 0;
    };

    const downloadMissionPdf = async () => {
      exportButton.disabled = true;
      setExportStatus('Exporting PDF…');
      try {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = '${MISSION_EXPORT_PATH}';
        form.enctype = 'application/x-www-form-urlencoded';
        form.hidden = true;
        const stateInput = document.createElement('input');
        stateInput.type = 'hidden';
        stateInput.name = 'missionState';
        stateInput.value = JSON.stringify(missionState);
        form.append(stateInput);
        document.body.append(form);
        form.submit();
        form.remove();
        setExportStatus('PDF requested.');
      } catch {
        setExportStatus('Unable to export PDF.');
      } finally {
        exportButton.disabled = false;
      }
    };

    exportButton.addEventListener('click', () => void downloadMissionPdf());

    render();
    void loadParentSession().then(loadRewardState);
    window.setInterval(render, 10000);
  </script>`;
};

export const renderMissionPage = (
  currentTime = currentTimeString(),
  options: MissionPageOptions = {},
): string => {
  const demoOnlyMode = options.demoOnlyMode === true;
  const parentAuthConfigured = options.parentAuthConfigured === true;
  const persistenceMode = options.persistenceMode ?? 'session-only';
  const children = options.children ?? DEFAULT_PAGE_CHILDREN;
  const initialState = createInitialMissionState();
  const currentMissionId = getCurrentMissionId(initialState.missions, currentTime);
  const completedCount = getCompletedMissionCount(initialState);
  const allComplete = areAllMissionsComplete(initialState);
  return `<!doctype html>
<html lang="zh-Hant">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>下課後闖關任務</title>
    ${renderStyles()}
  </head>
  <body>
    <main class="page" data-testid="mission-page">
      <header class="header">
        <div>
          <h1>🧭 下課後闖關任務</h1>
          <p class="subtitle">按照時間，一步一步完成今天的放學後清單。</p>
        </div>
        <div>
          <a class="home-link" href="/">← Family Platform Home</a>
          <p class="session-note">原任務清單只保留在本頁；星星資料${persistenceMode === 'sqlite' ? '存放在本機伺服器 SQLite' : '留在本機伺服器記憶體'}</p>
        </div>
      </header>
      <section class="progress-card" aria-live="polite">
        <div class="progress-card-summary">
          <p data-testid="mission-progress">完成 ${completedCount} / ${initialState.missions.length} 個任務</p>
          <p class="mission-export-status" data-testid="mission-export-status" hidden></p>
        </div>
        <div class="progress-card-actions">
          <button class="export-pdf-button" type="button" data-testid="mission-export-pdf">Export PDF</button>
          <button class="reset-button" type="button" data-testid="mission-reset">重新開始</button>
        </div>
      </section>
      <button class="add-mission-button" type="button" data-testid="mission-add">＋ 新增任務</button>
      <section class="editor-panel" data-testid="mission-editor" hidden>
        <div class="editor-header">
          <div>
            <p class="editor-kicker">目前頁面設定</p>
            <h2 data-testid="mission-editor-title">新增任務</h2>
          </div>
          <button class="editor-cancel" type="button" data-action="cancel-editor">取消</button>
        </div>
        <form data-testid="mission-editor-form" novalidate>
          <div class="editor-grid">
            <div class="editor-field">
              <label for="mission-start-time">開始時間</label>
              <input id="mission-start-time" name="startTime" type="time" value="18:00" data-testid="mission-editor-start-time" required>
            </div>
            <div class="editor-field">
              <label for="mission-end-time">結束時間</label>
              <input id="mission-end-time" name="endTime" type="time" value="18:30" data-testid="mission-editor-end-time" required>
            </div>
            <div class="editor-field editor-field-wide">
              <label for="mission-title">任務名稱</label>
              <input id="mission-title" name="title" type="text" value="" data-testid="mission-editor-title-input" required>
            </div>
            <div class="editor-field">
              <label for="mission-icon">圖示</label>
              <input id="mission-icon" name="icon" type="text" value="📝" data-testid="mission-editor-icon" required>
            </div>
            <div class="editor-field">
              <label for="mission-description">描述（選填）</label>
              <input id="mission-description" name="description" type="text" value="" data-testid="mission-editor-description">
            </div>
          </div>
          <p class="editor-error" data-testid="mission-editor-error" role="alert" hidden></p>
          <div class="editor-actions">
            <button class="editor-delete" type="button" data-testid="mission-editor-delete" hidden>刪除</button>
            <div class="editor-actions-right">
              <button class="editor-cancel" type="button" data-action="cancel-editor">取消</button>
              <button class="editor-submit" type="submit" data-testid="mission-editor-submit">新增任務</button>
            </div>
          </div>
        </form>
      </section>
      <section class="adventure" data-testid="mission-adventure" aria-labelledby="mission-adventure-title">
        <div class="adventure-header">
          <div>
            <h2 id="mission-adventure-title">🧭 小小冒險家</h2>
            <p class="adventure-intro">六歲生活任務：完成一件小事，就能收集星星！</p>
          </div>
          <button class="parent-mode-button" type="button" data-testid="parent-mode-open"${demoOnlyMode ? ' hidden' : ''}>家長入口</button>
        </div>
        ${demoOnlyMode
    ? '<p class="demo-only-note" data-testid="mission-demo-only">本機展示模式｜模擬家長確認（僅展示）</p>'
    : `<p class="local-review-note" data-testid="mission-local-review">本機任務｜${parentAuthConfigured ? '只有家長驗證 Session 可確認' : '家長驗證尚未設定，核准功能已關閉'}</p>`}
        <section class="parent-auth-panel" data-testid="parent-auth-panel" hidden>
          <h3>家長模式</h3>
          <p class="parent-auth-status" data-testid="parent-auth-status" role="status" aria-live="polite">正在確認家長 Session…</p>
          ${parentAuthConfigured ? `<form class="parent-login-form" data-testid="parent-login-form" method="post" action="/mission" autocomplete="on">
            <label class="parent-login-field">家長帳號
              <input name="username" type="text" autocomplete="username" required>
            </label>
            <label class="parent-login-field">家長密碼
              <input name="password" type="password" autocomplete="current-password" required>
            </label>
            <p class="parent-auth-error" data-testid="parent-login-error" role="alert"></p>
            <button class="parent-login-submit" type="submit">登入家長模式</button>
          </form>` : '<p class="parent-auth-error" data-testid="parent-login-error" role="alert">這台本機伺服器沒有可信家長驗證器，無法核准任務。</p>'}
          <button class="parent-logout" type="button" data-testid="parent-logout" hidden>登出家長模式</button>
        </section>
        <div class="adventure-controls">
          <label class="adventure-field" for="demo-child-select">選擇孩子${demoOnlyMode ? '（合成展示資料）' : '（本機家庭）'}
            <select id="demo-child-select" data-testid="demo-child-select" aria-label="選擇合成展示孩子">
              ${children.map((child) => `<option value="${escapeHtml(child.id)}">${escapeHtml(child.name)}${demoOnlyMode ? '（合成展示資料）' : ''}</option>`).join('')}
            </select>
          </label>
        <div class="child-xp-list" data-testid="demo-child-xp-list" aria-label="每位展示孩子的累積 XP"></div>
        </div>
      <div class="pet-progress-host" data-testid="pet-progress-card" aria-live="polite" aria-busy="true">
        <p>正在讀取小龍進度…</p>
      </div>
        <p class="adventure-status" data-testid="mission-reward-status" role="status" aria-live="polite"></p>
        <div class="reward-grid" data-testid="mission-reward-list" aria-live="polite" aria-busy="true"></div>
      </section>
      <section class="missions" data-testid="mission-list" aria-label="每日任務">
${initialState.missions.map((mission) => renderMission(mission, currentMissionId)).join('')}
      </section>
      <section class="completion" data-testid="mission-completion" aria-live="assertive"${allComplete ? '' : ' hidden'}>
        <h2>🎉 今天的任務都完成了！</h2>
        <p>做得很好，準備享受接下來的晚安時間吧。</p>
      </section>
    </main>
    ${renderClientScript(initialState, options)}
  </body>
</html>`;
};
