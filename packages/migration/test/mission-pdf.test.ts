import assert from 'node:assert/strict';
import * as http from 'node:http';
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

const pdfBoundaryHeaders = (started: { readonly baseUrl: string }, contentType: string) => ({
  'content-type': contentType,
  origin: started.baseUrl,
  host: new URL(started.baseUrl).host,
});

const postPdfWithHttp = (
  started: { readonly baseUrl: string },
  headers: Readonly<Record<string, string>>,
  state: unknown,
): Promise<number> => new Promise((resolve, reject) => {
  const request = http.request(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
  }, (response) => {
    response.resume();
    response.on('end', () => resolve(response.statusCode ?? 0));
  });
  request.on('error', reject);
  request.end(JSON.stringify(state));
});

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
  const configuredPayload = {
    ...structuredClone(configured),
    childId: 'private-child-id-marker',
    childName: 'private-child-name-marker',
    parentId: 'private-parent-id-marker',
    householdId: 'private-household-id-marker',
    parentPin: 'private-parent-pin-marker',
  };
  const configuredBefore = structuredClone(configured);

  const response = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    // PDF export renders caller-provided session state; its route requires the
    // loopback Host and exact Origin, but does not require parent Session/CSRF.
    headers: pdfBoundaryHeaders(started, 'application/json'),
    body: JSON.stringify(configuredPayload),
  });
  const responseBytes = Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.match(response.headers.get('content-disposition') ?? '', /mission-checklist\.pdf/);
  assert.equal(responseBytes.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.deepEqual(configured, configuredBefore);
  assert.doesNotMatch(responseBytes.toString('latin1'), /private-child-id-marker|private-child-name-marker|private-parent-id-marker|private-household-id-marker|private-parent-pin-marker/);

  const missingOriginResponse = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: new URL(started.baseUrl).host },
    body: JSON.stringify(configured),
  });
  assert.equal(missingOriginResponse.status, 403);

  const wrongOriginResponse = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: { ...pdfBoundaryHeaders(started, 'application/json'), origin: 'http://127.0.0.1:1' },
    body: JSON.stringify(configured),
  });
  assert.equal(wrongOriginResponse.status, 403);

  const wrongHostStatus = await postPdfWithHttp(started, {
    ...pdfBoundaryHeaders(started, 'application/json'),
    host: 'wrong.example',
  }, configured);
  assert.equal(wrongHostStatus, 403);

  let empty = configured;
  for (const mission of [...empty.missions]) empty = deleteMission(empty, mission.id);
  const emptyResponse = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: pdfBoundaryHeaders(started, 'application/json'),
    body: JSON.stringify(empty),
  });
  const emptyBytes = Buffer.from(await emptyResponse.arrayBuffer());
  assert.equal(emptyResponse.status, 200);
  assert.equal(emptyResponse.headers.get('content-type'), 'application/pdf');
  assert.match(emptyResponse.headers.get('content-disposition') ?? '', /mission-checklist\.pdf/);
  assert.equal(emptyBytes.subarray(0, 5).toString('ascii'), '%PDF-');

  const formResponse = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: pdfBoundaryHeaders(started, 'application/x-www-form-urlencoded'),
    body: new URLSearchParams({ missionState: JSON.stringify(empty) }),
  });
  const formBytes = Buffer.from(await formResponse.arrayBuffer());
  assert.equal(formResponse.status, 200);
  assert.equal(formResponse.headers.get('content-type'), 'application/pdf');
  assert.match(formResponse.headers.get('content-disposition') ?? '', /mission-checklist\.pdf/);
  assert.equal(formBytes.subarray(0, 5).toString('ascii'), '%PDF-');

  const invalidResponse = await fetch(`${started.baseUrl}${MISSION_EXPORT_PATH}`, {
    method: 'POST',
    headers: pdfBoundaryHeaders(started, 'application/json'),
    body: JSON.stringify({ missions: [{ title: '<html>' }] }),
  });
  assert.equal(invalidResponse.status, 400);
  assert.notEqual(Buffer.from(await invalidResponse.arrayBuffer()).subarray(0, 5).toString('ascii'), '%PDF-');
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
