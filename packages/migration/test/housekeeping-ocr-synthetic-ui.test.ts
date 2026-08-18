import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {
  createAccountingTrustedSessionResolver,
  createDeterministicFakeHousekeepingOcrProvider,
  createHousekeepingUserSurface,
  HOUSEKEEPING_OCR_API_PATH,
} from '../src/index.js';
import {
  EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE,
  SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME,
} from './fixtures/synthetic-housekeeping-ocr.js';

const runtimeRoot = path.join(process.cwd(), '.runtime', 'fp2-b081-housekeeping-ocr-synthetic-ui-test');
fs.mkdirSync(runtimeRoot, { recursive: true });

after(() => {
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
});

const CANONICAL_FIXTURE_BYTES = fs.readFileSync(new URL(
  `./fixtures/${SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME}`,
  import.meta.url,
));
const CANONICAL_FIXTURE_BASE64 = CANONICAL_FIXTURE_BYTES.toString('base64');
const PLACEHOLDER_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

interface HttpResult {
  readonly status: number;
  readonly contentType: string;
  readonly bodyText: string;
  readonly json: any;
}

async function request(url: string, init?: RequestInit): Promise<HttpResult> {
  const response = await fetch(url, init);
  const bodyText = await response.text();
  let json: any = undefined;
  try {
    json = JSON.parse(bodyText);
  } catch {
    // HTML responses are intentionally returned as text.
  }
  return {
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    bodyText,
    json,
  };
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const trustedContextFor = (householdId: string) => createAccountingTrustedSessionResolver({
  resolveVerifiedSession: () => ({
    subjectId: `subject-${householdId}`,
    actor: {
      subjectId: `subject-${householdId}`,
      householdId,
    },
    authorizedHouseholdId: householdId,
    authorizationEpoch: `epoch-${householdId}`,
    active: true,
    revoked: false,
  }),
});

const startSurfaceServer = async (
  surface: ReturnType<typeof createHousekeepingUserSurface>,
) => {
  const server = http.createServer((req, res) => {
    void surface.handleRequest(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP server address.');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
      surface.close();
    },
  };
};

const createSurface = (name: string) => {
  const directory = fs.mkdtempSync(path.join(runtimeRoot, name + '-'));
  const householdId = 'household-ocr-synthetic-ui';
  return {
    directory,
    householdId,
    surface: createHousekeepingUserSurface({
      databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      resolveTrustedContext: trustedContextFor(householdId),
      seedHouseholdId: householdId,
      clock: { now: () => 1_786_032_000_000 },
      ocrProvider: createDeterministicFakeHousekeepingOcrProvider(),
    }),
  };
};

const assertPageDoesNotMasqueradePlaceholder = (bodyText: string) => {
  assert.match(bodyText, /data-testid="housekeeping-ocr"/);
  assert.match(bodyText, /id="ocr-file"/);
  assert.match(bodyText, /accept="image\/jpeg,image\/png"/);
  assert.match(bodyText, /Preview OCR/);
  assert.match(bodyText, /Confirm and save record/);
  assert.match(bodyText, /Cancel preview/);
  assert.equal(bodyText.includes('Use synthetic image'), false);
  assert.equal(bodyText.includes('ocr-synthetic-button'), false);
  assert.equal(bodyText.includes('syntheticFile'), false);
  assert.equal(bodyText.includes('SYNTHETIC_PNG_BASE64'), false);
  assert.equal(bodyText.includes(PLACEHOLDER_1X1_BASE64), false);
  assert.match(bodyText, /Choose a local JPEG or PNG/);
  assert.doesNotMatch(bodyText, /synthetic image/i);
};

describe('Housekeeping OCR synthetic UI alignment', () => {
  test('the old 1x1 placeholder is not the canonical B074 fixture and cannot masquerade as it in the shipped page', async () => {
    assert.notEqual(CANONICAL_FIXTURE_BYTES.byteLength, 68);
    assert.notEqual(CANONICAL_FIXTURE_BASE64, PLACEHOLDER_1X1_BASE64);
    assert.equal(Buffer.from(PLACEHOLDER_1X1_BASE64, 'base64').byteLength, 68);

    const { surface } = createSurface('page');
    const server = await startSurfaceServer(surface);
    try {
      const first = await request(`${server.baseUrl}/housekeeping`);
      const second = await request(`${server.baseUrl}/housekeeping`);
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      assertPageDoesNotMasqueradePlaceholder(first.bodyText);
      assertPageDoesNotMasqueradePlaceholder(second.bodyText);
    } finally {
      await server.close();
    }
  });

  test('explicit JPEG/PNG upload still reaches preview and stays zero-write until confirm', async () => {
    const { surface } = createSurface('upload');
    const server = await startSurfaceServer(surface);
    try {
      const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
      const preview = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', {
          contentType: 'image/png',
          data: CANONICAL_FIXTURE_BASE64,
        }),
      );
      const recordsAfterPreview = await request(`${server.baseUrl}/housekeeping/api/records`);

      assert.equal(preview.status, 200);
      assert.equal(preview.json.ok, true);
      assert.equal(
        preview.json.value.housekeeperName,
        EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE.housekeeperName,
      );
      assert.equal(preview.json.value.date, EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE.date);
      assert.deepEqual(recordsAfterPreview.json.records, recordsBefore.json.records);
    } finally {
      await server.close();
    }
  });

  test('provider-unavailable mode exposes unavailable capability, renders initial guidance, disables submit, and prevents unnecessary OCR requests', async () => {
    const directory = fs.mkdtempSync(path.join(runtimeRoot, 'unavailable-mode-'));
    const householdId = 'household-unavailable-synthetic';
    const surface = createHousekeepingUserSurface({
      databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      resolveTrustedContext: trustedContextFor(householdId),
      seedHouseholdId: householdId,
      clock: { now: () => 1_786_032_000_000 },
      ocrServerConfig: { providerSelection: 'gemini' }, // unconfigured gemini (no key)
    });

    assert.equal(surface.ocrAvailability, 'unavailable');

    const server = await startSurfaceServer(surface);
    try {
      const before = await request(`${server.baseUrl}/housekeeping/api/records`);
      const initialRecordCount = before.json.records.length;

      // 1. Initial page load exposes preflight state immediately
      const page = await request(`${server.baseUrl}/housekeeping`);
      assert.equal(page.status, 200);
      assert.match(page.bodyText, /data-ocr-availability="unavailable"/);
      assert.match(page.bodyText, /<button id="ocr-submit-button" type="submit" disabled/);
      assert.match(page.bodyText, /OCR unavailable — manual Housekeeping entry is still available\./);
      assert.doesNotMatch(page.bodyText, /GEMINI_API_KEY|HOUSEKEEPING_OCR_PROVIDER|client credential|GoogleGenerativeAI|gemini-1\.5/i);

      // 2. Manual entry form remains fully usable
      assert.match(page.bodyText, /id="create-form"/);
      const manualCreate = await request(
        `${server.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: '林小姐',
          date: '2026-08-16',
          roomNumber: '201',
          cleaningType: 'checkout',
        }),
      );
      assert.equal(manualCreate.status, 200);
      assert.equal(manualCreate.json.ok, true);

      // 3. Defense-in-depth: direct OCR request returns 503 service_unavailable
      const ocrAttempt = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', {
          contentType: 'image/png',
          data: CANONICAL_FIXTURE_BASE64,
        }),
      );
      assert.equal(ocrAttempt.status, 503);
      assert.equal(ocrAttempt.json.ok, false);
      assert.equal(ocrAttempt.json.error.code, 'service_unavailable');

      const after = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.equal(after.json.records.length, initialRecordCount + 1);
    } finally {
      await server.close();
    }
  });

  test('available fake-provider mode exposes available capability and preserves preview->confirm workflow', async () => {
    const directory = fs.mkdtempSync(path.join(runtimeRoot, 'available-mode-'));
    const householdId = 'household-available-synthetic';
    const surface = createHousekeepingUserSurface({
      databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      resolveTrustedContext: trustedContextFor(householdId),
      seedHouseholdId: householdId,
      clock: { now: () => 1_786_032_000_000 },
      ocrServerConfig: { providerSelection: 'fake' },
    });

    assert.equal(surface.ocrAvailability, 'available');

    const server = await startSurfaceServer(surface);
    try {
      const page = await request(`${server.baseUrl}/housekeeping`);
      assert.equal(page.status, 200);
      assert.match(page.bodyText, /data-ocr-availability="available"/);
      assert.doesNotMatch(page.bodyText, /<button id="ocr-submit-button" type="submit" disabled/);
      assert.match(page.bodyText, /No OCR image selected\./);
      assert.doesNotMatch(page.bodyText, /GEMINI_API_KEY|HOUSEKEEPING_OCR_PROVIDER|client credential|GoogleGenerativeAI/i);

      const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
      const initialCount = recordsBefore.json.records.length;

      // Preview is zero-write
      const preview = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', {
          contentType: 'image/png',
          data: CANONICAL_FIXTURE_BASE64,
        }),
      );
      assert.equal(preview.status, 200);
      assert.equal(preview.json.ok, true);

      const recordsAfterPreview = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.equal(recordsAfterPreview.json.records.length, initialCount);

      // Confirm writes the record
      const confirmResult = await request(
        `${server.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: preview.json.value.housekeeperName,
          date: preview.json.value.date,
          rooms: preview.json.value.rooms,
          dailySummary: preview.json.value.dailySummary,
        }),
      );
      assert.equal(confirmResult.status, 200);
      assert.equal(confirmResult.json.ok, true);

      const recordsFinal = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.equal(recordsFinal.json.records.length, initialCount + 1);
    } finally {
      await server.close();
    }
  });
});
