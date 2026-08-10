import assert from 'node:assert/strict';
import * as http from 'node:http';
import test from 'node:test';
import {
  areAllMissionsComplete,
  createInitialMissionState,
  DEFAULT_MISSIONS,
  getCompletedMissionCount,
  getCurrentMissionId,
  resetMissionState,
  toggleMission,
  toggleMissionSubTask,
} from '../src/mission-flow/mission.js';
import { renderMissionPage } from '../src/mission-flow/mission-page.js';
import { startMissionServer } from '../src/mission-flow/mission-server.js';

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

test('Mission page is browser-visible, session-only, and excludes sensitive features', () => {
  const page = renderMissionPage('18:55');
  assert.match(page, /data-testid="mission-page"/);
  assert.equal((page.match(/<article class="mission-card/g) ?? []).length, 9);
  assert.match(page, /回家報到/);
  assert.match(page, /18:00/);
  assert.match(page, /data-active="true"/);
  assert.match(page, /作業 A/);
  assert.match(page, /洗澡/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|childId|childName|reward|stars|streak|jspdf|pdf/i);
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
