import assert from 'node:assert/strict';
import * as http from 'node:http';
import test from 'node:test';
import {
  addMission,
  areAllMissionsComplete,
  createInitialMissionState,
  DEFAULT_MISSIONS,
  deleteMission,
  getCompletedMissionCount,
  getCurrentMissionId,
  normalizeMissionEditorFields,
  resetMissionState,
  toggleMission,
  toggleMissionSubTask,
  updateMission,
} from '../src/mission-flow/mission.js';
import { renderMissionPage } from '../src/mission-flow/mission-page.js';
import { startMissionServer } from '../src/mission-flow/mission-server.js';

const editableMissionFields = {
  startTime: '17:30',
  endTime: '17:45',
  title: '放學喝水',
  icon: '💧',
  description: '先喝一杯水',
};

const getText = async (url: string): Promise<{ statusCode: number; contentType: string; body: string }> =>
  new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        const contentTypeHeader = response.headers['content-type'];
        resolve({
          statusCode: response.statusCode ?? 0,
          contentType: Array.isArray(contentTypeHeader) ? contentTypeHeader.join(', ') : contentTypeHeader ?? '',
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    request.on('error', reject);
  });

test('Mission defaults preserve the nine authoritative legacy values and subtask groups', () => {
  assert.equal(DEFAULT_MISSIONS.length, 9);
  assert.deepEqual(DEFAULT_MISSIONS[0], {
    id: 'mission-1',
    startTime: '18:00',
    endTime: '18:05',
    title: '回家報到',
    description: '放下書包，洗手',
    icon: '🏠',
    type: 'daily',
    subTasks: [],
  });
  assert.equal(DEFAULT_MISSIONS[3]?.title, '作業闖關');
  assert.deepEqual(DEFAULT_MISSIONS[3]?.subTasks.map((task) => task.title), ['作業 A', '作業 B', '閱讀']);
  assert.equal(DEFAULT_MISSIONS[6]?.title, '洗澡準備');
  assert.deepEqual(DEFAULT_MISSIONS[6]?.subTasks.map((task) => task.title), ['洗澡', '換衣', '刷牙']);
  assert.equal(DEFAULT_MISSIONS[8]?.endTime, '22:00');
});

test('Mission state starts with nine incomplete missions and subtasks', () => {
  const state = createInitialMissionState();
  assert.equal(state.missions.length, 9);
  assert.ok(state.missions.every((mission) => !mission.completed));
  assert.ok(state.missions.every((mission) => mission.subTasks.every((task) => !task.completed)));
  assert.equal(getCompletedMissionCount(state), 0);
  assert.equal(areAllMissionsComplete(state), false);
});

test('Mission toggle changes only that mission and progress counts top-level missions', () => {
  const initial = createInitialMissionState();
  const completed = toggleMission(initial, 'mission-1');
  assert.equal(completed.missions[0]?.completed, true);
  assert.equal(completed.missions[1]?.completed, false);
  assert.equal(getCompletedMissionCount(completed), 1);
  assert.equal(toggleMission(completed, 'mission-1').missions[0]?.completed, false);
});

test('Subtask toggle is independent from the parent mission and unrelated subtasks', () => {
  const initial = createInitialMissionState();
  const updated = toggleMissionSubTask(initial, 'mission-4', 'hw-1');
  const homework = updated.missions[3];
  assert.equal(homework?.completed, false);
  assert.equal(homework?.subTasks[0]?.completed, true);
  assert.equal(homework?.subTasks[1]?.completed, false);
  assert.equal(updated.missions[6]?.subTasks[0]?.completed, false);
});

test('Mission editor validation preserves the legacy required fields and optional description', () => {
  assert.deepEqual(normalizeMissionEditorFields(editableMissionFields), editableMissionFields);
  assert.deepEqual(normalizeMissionEditorFields({
    startTime: editableMissionFields.startTime,
    endTime: editableMissionFields.endTime,
    title: editableMissionFields.title,
    icon: editableMissionFields.icon,
  }), {
    ...editableMissionFields,
    description: '',
  });
  assert.equal(normalizeMissionEditorFields({ ...editableMissionFields, title: '   ' }), null);
  assert.equal(normalizeMissionEditorFields({ ...editableMissionFields, icon: '' }), null);
  assert.equal(normalizeMissionEditorFields({ ...editableMissionFields, startTime: '9:00' }), null);
});

test('Adding a mission is session-local, incomplete, time-aware, and changes the progress denominator', () => {
  const initial = createInitialMissionState();
  const added = addMission(initial, editableMissionFields);
  const mission = added.missions[9];

  assert.equal(added.missions.length, 10);
  assert.ok(mission);
  assert.match(mission.id, /^mission-session-1$/);
  assert.equal(mission.title, editableMissionFields.title);
  assert.equal(mission.completed, false);
  assert.deepEqual(mission.subTasks, []);
  assert.equal(getCurrentMissionId(added.missions, '17:35'), mission.id);
  assert.equal(getCompletedMissionCount(added), 0);
  assert.equal(areAllMissionsComplete(added), false);
});

test('Invalid add and edit inputs are fail-closed no-ops', () => {
  const initial = createInitialMissionState();
  assert.equal(addMission(initial, { ...editableMissionFields, title: '' }), initial);
  assert.equal(addMission(initial, { ...editableMissionFields, endTime: '25:00' }), initial);

  const completed = toggleMission(initial, 'mission-4');
  assert.equal(updateMission(completed, 'mission-4', { ...editableMissionFields, icon: '   ' }), completed);
});

test('Editing preserves mission identity, completion, and existing subtasks', () => {
  let initial = createInitialMissionState();
  initial = toggleMission(initial, 'mission-4');
  initial = toggleMissionSubTask(initial, 'mission-4', 'hw-1');
  const updated = updateMission(initial, 'mission-4', {
    ...editableMissionFields,
    title: '整理作業',
    description: '完成今天的作業',
  });
  const mission = updated.missions[3];

  assert.ok(mission);
  assert.equal(mission.id, 'mission-4');
  assert.equal(mission.completed, true);
  assert.equal(mission.title, '整理作業');
  assert.equal(mission.startTime, editableMissionFields.startTime);
  assert.equal(mission.icon, editableMissionFields.icon);
  assert.equal(mission.subTasks[0]?.completed, true);
  assert.deepEqual(mission.subTasks.map((task) => task.title), ['作業 A', '作業 B', '閱讀']);
});

test('Deleting changes the current denominator and dynamic completion follows the remaining missions', () => {
  let completed = createInitialMissionState();
  for (const mission of completed.missions) completed = toggleMission(completed, mission.id);
  const withAddedMission = addMission(completed, editableMissionFields);
  const addedMissionId = withAddedMission.missions[9]?.id;

  assert.ok(addedMissionId);
  assert.equal(areAllMissionsComplete(withAddedMission), false);
  const withoutAddedMission = deleteMission(withAddedMission, addedMissionId);
  assert.equal(withoutAddedMission.missions.length, 9);
  assert.equal(getCompletedMissionCount(withoutAddedMission), 9);
  assert.equal(areAllMissionsComplete(withoutAddedMission), true);
  assert.equal(deleteMission(createInitialMissionState(), 'mission-1').missions.length, 8);
});

test('Reset restores the exact nine defaults after session configuration changes', () => {
  let configured = addMission(createInitialMissionState(), editableMissionFields);
  configured = toggleMission(configured, 'mission-1');
  configured = updateMission(configured, 'mission-2', { ...editableMissionFields, title: '更新晚餐' });
  configured = deleteMission(configured, 'mission-session-1');

  const reset = resetMissionState();
  assert.deepEqual(reset, createInitialMissionState());
  assert.equal(reset.missions.length, 9);
  assert.equal(getCompletedMissionCount(reset), 0);
  assert.ok(reset.missions.every((mission) => !mission.completed));
  assert.ok(reset.missions.every((mission) => mission.subTasks.every((task) => !task.completed)));
  assert.notDeepEqual(configured, reset);
});

test('Current mission follows the authoritative half-open time windows', () => {
  const state = createInitialMissionState();
  assert.equal(getCurrentMissionId(state.missions, '18:55'), 'mission-4');
  assert.equal(getCurrentMissionId(state.missions, '20:10'), 'mission-5');
  assert.equal(getCurrentMissionId(state.missions, '17:59'), null);
  assert.equal(getCurrentMissionId(state.missions, '22:00'), null);
});

test('Completing all nine missions activates completion and reset restores the full initial state', () => {
  let completed = createInitialMissionState();
  for (const mission of completed.missions) completed = toggleMission(completed, mission.id);
  completed = toggleMissionSubTask(completed, 'mission-4', 'hw-1');
  assert.equal(getCompletedMissionCount(completed), 9);
  assert.equal(areAllMissionsComplete(completed), true);

  const reset = resetMissionState();
  assert.equal(getCompletedMissionCount(reset), 0);
  assert.equal(areAllMissionsComplete(reset), false);
  assert.ok(reset.missions.every((mission) => !mission.completed));
  assert.ok(reset.missions.every((mission) => mission.subTasks.every((task) => !task.completed)));
});

test('Mission page separates locked parent review from explicitly enabled demo review', () => {
  const page = renderMissionPage('18:55');
  assert.match(page, /data-testid="mission-page"/);
  assert.match(page, /data-testid="mission-add"/);
  assert.match(page, /data-testid="mission-export-pdf"/);
  assert.match(page, /Export PDF/);
  assert.match(page, /\/mission\/export\.pdf/);
  assert.match(page, /data-testid="mission-editor"/);
  assert.match(page, /name="startTime"[^>]+required/);
  assert.match(page, /name="title"[^>]+required/);
  assert.match(page, /name="icon"[^>]+required/);
  assert.match(page, /missionState\.missions\.length/);
  assert.match(page, /mission-session-/);
  const initialMarkup = page.slice(0, page.indexOf('<script>'));
  assert.equal((initialMarkup.match(/<article class="mission-card/g) ?? []).length, 9);
  assert.match(page, /回家報到/);
  assert.match(page, /18:00/);
  assert.match(page, /data-active="true"/);
  assert.match(page, /作業 A/);
  assert.match(page, /洗澡/);
  assert.match(page, /data-testid="mission-adventure"/);
  assert.match(page, /data-testid="pet-progress-card"/);

  const defaultMarkup = page.slice(0, page.indexOf('<script>'));
  assert.doesNotMatch(defaultMarkup, /data-testid="mission-demo-only"/);
  assert.match(page, /data-testid="mission-local-review">本機任務｜家長驗證尚未設定，核准功能已關閉/);
  assert.match(defaultMarkup, /data-testid="parent-auth-panel" hidden/);
  assert.match(defaultMarkup, /data-testid="parent-login-error"[^>]*>這台本機伺服器沒有可信家長驗證器，無法核准任務/);
  assert.doesNotMatch(defaultMarkup, /data-testid="parent-login-form"|data-action="review-submission"/);

  const demoPage = renderMissionPage('18:55', { demoOnlyMode: true });
  const demoMarkup = demoPage.slice(0, demoPage.indexOf('<script>'));
  assert.match(demoMarkup, /data-testid="mission-demo-only">本機展示模式｜模擬家長確認（僅展示）/);
  assert.match(demoPage, /const missionDemoOnlyMode = true;/);
  assert.match(demoPage, /missionRewardsDemoApi = '\/mission\/api\/demo'/);
  assert.doesNotMatch(demoMarkup, /data-testid="mission-local-review"|data-testid="parent-login-form"/);

  const trustedPage = renderMissionPage('18:55', { parentAuthConfigured: true });
  const trustedMarkup = trustedPage.slice(0, trustedPage.indexOf('<script>'));
  assert.doesNotMatch(trustedMarkup, /data-testid="mission-demo-only"/);
  assert.match(trustedPage, /data-testid="mission-local-review">本機任務｜只有家長驗證 Session 可確認/);
  assert.match(trustedMarkup, /data-testid="parent-login-form"/);
  assert.doesNotMatch(trustedMarkup, /data-action="review-submission"/);
});

test('Mission route serves a fresh browser-visible checklist on every GET', async (t) => {
  const started = await startMissionServer({ port: 0 });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));

  const first = await getText(`${started.baseUrl}/mission`);
  const refreshed = await getText(`${started.baseUrl}/mission`);
  assert.equal(first.statusCode, 200);
  assert.equal(refreshed.statusCode, 200);
  assert.match(first.contentType, /text\/html/);
  assert.match(first.body, /data-testid="mission-progress">完成 0 \/ 9 個任務/);
  assert.match(refreshed.body, /data-testid="mission-progress">完成 0 \/ 9 個任務/);
  assert.doesNotMatch(first.body, /localStorage|sessionStorage|indexedDB/i);
});
