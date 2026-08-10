import {
  areAllMissionsComplete,
  createInitialMissionState,
  getCompletedMissionCount,
  getCurrentMissionId,
  type Mission,
  type MissionState,
} from './mission.js';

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
            data-testid="subtask-${escapeHtml(subTask.id)}" aria-pressed="false">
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
          <button class="mission-toggle" type="button" data-testid="mission-toggle-${escapeHtml(mission.id)}"
            aria-pressed="false">
            <span class="mission-status">完成</span>
          </button>
          ${mission.subTasks.length > 0 ? `<div class="subtasks" aria-label="${escapeHtml(mission.title)}子任務">${renderSubTasks(mission)}
          </div>` : ''}
        </div>
      </article>`;

const renderStyles = (): string => `<style>
    :root { color-scheme: light; font-family: ui-rounded, "Avenir Next", system-ui, sans-serif; color: #253247; background: #f4f8fb; }
    * { box-sizing: border-box; }
    body { margin: 0; min-width: 320px; background: linear-gradient(160deg, #f4f8fb 0%, #eaf3f7 100%); }
    button { font: inherit; }
    .page { width: min(calc(100% - 2rem), 70rem); margin: 0 auto; padding: 1.25rem 0 3rem; }
    .header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; margin-bottom: 1.25rem; }
    h1, h2, p { margin-top: 0; }
    h1 { margin-bottom: .35rem; font-size: clamp(1.8rem, 5vw, 2.75rem); }
    .subtitle { margin-bottom: 0; color: #60738a; }
    .session-note { color: #60738a; font-size: .85rem; text-align: right; }
    .progress-card { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; padding: 1rem 1.15rem; border: 1px solid #d6e5ed; border-radius: 1.2rem; background: rgba(255,255,255,.9); box-shadow: 0 .5rem 1.4rem rgba(41, 76, 99, .08); }
    .progress-card p { margin: 0; font-weight: 800; }
    .reset-button, .mission-toggle, .subtask-toggle { cursor: pointer; }
    .reset-button { border: 1px solid #b8cfdb; border-radius: .75rem; padding: .65rem .9rem; color: #31566d; background: #fff; font-weight: 800; }
    .reset-button:hover, .reset-button:focus-visible { background: #edf7fb; }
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
    .mission-toggle { float: right; margin-top: -2.75rem; border: 2px solid #afc4cf; border-radius: 999px; padding: .45rem .8rem; color: #476176; background: #fff; font-weight: 800; }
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
    [hidden] { display: none !important; }
    @media (max-width: 520px) {
      .page { width: min(calc(100% - 1rem), 70rem); padding-top: .75rem; }
      .header { flex-direction: column; }
      .session-note { text-align: left; }
      .progress-card { align-items: flex-start; flex-direction: column; }
      .mission-card { grid-template-columns: 1fr; gap: .75rem; }
      .mission-time { flex-direction: row; justify-content: flex-start; min-height: auto; border-right: 0; border-bottom: 1px dashed #c7d8e1; padding-bottom: .65rem; }
      .mission-time span { margin: 0 .15rem; }
      .mission-toggle { margin-top: .75rem; float: none; }
    }
  </style>`;

const renderClientScript = (initialState: MissionState): string => {
  const serializedState = serializeForScript(initialState);
  return `<script>
    const initialMissionState = ${serializedState};
    let missionState = JSON.parse(JSON.stringify(initialMissionState));
    const missionCount = 9;

    const currentTime = () => {
      const now = new Date();
      return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    };

    const currentMissionId = () => missionState.missions.find((mission) => (
      currentTime() >= mission.startTime && currentTime() < mission.endTime
    ))?.id ?? null;

    const render = () => {
      const completedCount = missionState.missions.filter((mission) => mission.completed).length;
      const activeId = currentMissionId();
      document.querySelector('[data-testid="mission-progress"]').textContent = '完成 ' + completedCount + ' / ' + missionCount + ' 個任務';
      document.querySelector('[data-testid="mission-completion"]').hidden = completedCount !== missionCount;

      document.querySelectorAll('[data-testid="mission-card"]').forEach((card) => {
        const missionId = card.dataset.missionId;
        const mission = missionState.missions.find((item) => item.id === missionId);
        if (!mission) return;
        card.dataset.active = String(mission.id === activeId);
        card.classList.toggle('is-active', mission.id === activeId);
        card.classList.toggle('is-complete', mission.completed);
        const toggle = card.querySelector('.mission-toggle');
        toggle.setAttribute('aria-pressed', String(mission.completed));
        toggle.querySelector('.mission-status').textContent = mission.completed ? '已完成' : '完成';
        card.querySelectorAll('.subtask-toggle').forEach((subtaskToggle) => {
          const subtask = mission.subTasks.find((item) => item.id === subtaskToggle.dataset.subtaskId);
          if (!subtask) return;
          subtaskToggle.setAttribute('aria-pressed', String(subtask.completed));
          subtaskToggle.querySelector('.subtask-check').textContent = subtask.completed ? '✓' : '○';
        });
      });
    };

    document.querySelectorAll('[data-testid^="mission-toggle-"]').forEach((button) => {
      button.addEventListener('click', () => {
        const card = button.closest('[data-testid="mission-card"]');
        const mission = missionState.missions.find((item) => item.id === card.dataset.missionId);
        if (mission) mission.completed = !mission.completed;
        render();
      });
    });

    document.querySelectorAll('.subtask-toggle').forEach((button) => {
      button.addEventListener('click', () => {
        const card = button.closest('[data-testid="mission-card"]');
        const mission = missionState.missions.find((item) => item.id === card.dataset.missionId);
        const subtask = mission?.subTasks.find((item) => item.id === button.dataset.subtaskId);
        if (subtask) subtask.completed = !subtask.completed;
        render();
      });
    });

    document.querySelector('[data-testid="mission-reset"]').addEventListener('click', () => {
      missionState = JSON.parse(JSON.stringify(initialMissionState));
      render();
    });

    render();
    window.setInterval(render, 10000);
  </script>`;
};

export const renderMissionPage = (currentTime = currentTimeString()): string => {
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
        <p class="session-note">本頁狀態只保留在目前頁面</p>
      </header>
      <section class="progress-card" aria-live="polite">
        <p data-testid="mission-progress">完成 ${completedCount} / 9 個任務</p>
        <button class="reset-button" type="button" data-testid="mission-reset">重新開始</button>
      </section>
      <section class="missions" aria-label="每日任務">
${initialState.missions.map((mission) => renderMission(mission, currentMissionId)).join('')}
      </section>
      <section class="completion" data-testid="mission-completion" aria-live="assertive"${allComplete ? '' : ' hidden'}>
        <h2>🎉 今天的任務都完成了！</h2>
        <p>做得很好，準備享受接下來的晚安時間吧。</p>
      </section>
    </main>
    ${renderClientScript(initialState)}
  </body>
</html>`;
};
