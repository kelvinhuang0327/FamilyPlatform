import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialMissionState,
  deleteMission,
  updateMission,
  type MissionState,
} from '../src/mission-flow/mission.js';
import {
  generateMissionChecklistPdf,
  MISSION_EXPORT_PATH,
  parseMissionStatePayload,
  projectMissionChecklist,
} from '../src/mission-flow/mission-pdf.js';
import { startMissionServer } from '../src/mission-flow/mission-server.js';

const editedMissionFields = {
  startTime: '17:30',
  endTime: '17:45',
  title: 'Edited Mission',
  icon: 'M',
  description: 'Bring the blue notebook',
};

const pdfBytes = (state: MissionState): Buffer => generateMissionChecklistPdf(state);

test('Mission checklist projection preserves current order and printable fields without IDs', () => {
  let state = createInitialMissionState();
  state = updateMission(state, 'mission-1', editedMissionFields);

  const rows = projectMissionChecklist(state);
  assert.equal(rows.length, 9);
  assert.deepEqual(rows[0], {
    startTime: '17:30',
    endTime: '17:45',
    title: 'Edited Mission',
    description: 'Bring the blue notebook',
    subTaskTitles: [],
  });
  assert.equal(rows[1]?.title, '吃晚餐');
  assert.deepEqual(rows[3]?.subTaskTitles, ['作業 A', '作業 B', '閱讀']);
  assert.ok(!('id' in rows[0]!));
});

test('Mission PDF is valid, legacy-shaped, and has blank completion boxes', () => {
  let state = createInitialMissionState();
  state = updateMission(state, 'mission-1', editedMissionFields);
  const before = structuredClone(state);

  const bytes = pdfBytes(state);
  assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.match(bytes.toString('latin1'), /After-school Mission Checklist/);
  assert.match(bytes.toString('latin1'), /\[ \]/);
  assert.deepEqual(state, before);
});

test('Mission export accepts only the validated current state and supports an empty session', async (t) => {
  const started = await startMissionServer({ port: 0 });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));

  let configured = createInitialMissionState();
  configured = updateMission(configured, 'mission-1', editedMissionFields);
  const configuredPayload = { ...structuredClone(configured), childId: 'child-secret', parentPin: '1234' };
  const configuredBefore = structuredClone(configured);

  const response = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(configuredPayload),
  });
  const responseBytes = Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.match(response.headers.get('content-disposition') ?? '', /mission-checklist\.pdf/);
  assert.equal(responseBytes.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.deepEqual(configured, configuredBefore);
  assert.doesNotMatch(responseBytes.toString('latin1'), /child-secret|parent-pin|1234/);

  let empty = configured;
  for (const mission of [...empty.missions]) empty = deleteMission(empty, mission.id);
  const emptyResponse = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(empty),
  });
  const emptyBytes = Buffer.from(await emptyResponse.arrayBuffer());
  assert.equal(emptyResponse.status, 200);
  assert.equal(emptyBytes.subarray(0, 5).toString('ascii'), '%PDF-');

  const formResponse = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ missionState: JSON.stringify(empty) }),
  });
  const formBytes = Buffer.from(await formResponse.arrayBuffer());
  assert.equal(formResponse.status, 200);
  assert.equal(formBytes.subarray(0, 5).toString('ascii'), '%PDF-');

  const invalidResponse = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ missions: [{ title: '<html>' }] }),
  });
  assert.equal(invalidResponse.status, 400);
});

test('Mission state parser rejects malformed or oversized mission text', () => {
  const state = createInitialMissionState();
  assert.deepEqual(parseMissionStatePayload(state), state);
  assert.equal(parseMissionStatePayload({ missions: 'not-an-array' }), null);
  assert.equal(parseMissionStatePayload({ missions: [{ ...state.missions[0], completed: 'true' }] }), null);
  assert.equal(parseMissionStatePayload({
    missions: [{ ...state.missions[0], title: 'x'.repeat(501) }],
  }), null);
});
