import {
  areAllMissionsComplete,
  createInitialMissionState,
  getCompletedMissionCount,
  getCurrentMissionId,
  type Mission,
  type MissionState,
} from './mission.js';
import { MISSION_EXPORT_PATH } from './mission-pdf.js';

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
    [hidden] { display: none !important; }
    @media (max-width: 520px) {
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
    }
  </style>`;

const renderClientScript = (initialState: MissionState): string => {
  const serializedState = serializeForScript(initialState);
  return `<script>
    const initialMissionState = ${serializedState};
    let missionState = JSON.parse(JSON.stringify(initialMissionState));
    let editingMissionId = null;

    const missionList = document.querySelector('[data-testid="mission-list"]');
    const editor = document.querySelector('[data-testid="mission-editor"]');
    const editorForm = document.querySelector('[data-testid="mission-editor-form"]');
    const editorError = document.querySelector('[data-testid="mission-editor-error"]');
    const editorTitle = document.querySelector('[data-testid="mission-editor-title"]');
    const editorSubmit = document.querySelector('[data-testid="mission-editor-submit"]');
    const editorDelete = document.querySelector('[data-testid="mission-editor-delete"]');
    const exportButton = document.querySelector('[data-testid="mission-export-pdf"]');
    const exportStatus = document.querySelector('[data-testid="mission-export-status"]');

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
        <div>
          <a class="home-link" href="/">← Family Platform Home</a>
          <p class="session-note">本頁狀態只保留在目前頁面</p>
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
      <section class="missions" data-testid="mission-list" aria-label="每日任務">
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
