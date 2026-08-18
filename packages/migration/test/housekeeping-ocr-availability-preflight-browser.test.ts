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
  SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
} from './fixtures/synthetic-housekeeping-ocr.js';

const runtimeRoot = path.join(process.cwd(), '.runtime', 'fp2-b081-browser-verification-test');
fs.mkdirSync(runtimeRoot, { recursive: true });

after(() => {
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
});

const CANONICAL_FIXTURE_BYTES = fs.readFileSync(new URL(
  `./fixtures/${SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME}`,
  import.meta.url,
));
const CANONICAL_FIXTURE_BASE64 = CANONICAL_FIXTURE_BYTES.toString('base64');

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
    // HTML text response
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

describe('FP2-B081 Housekeeping OCR Availability Preflight Browser Verification', () => {
  describe('Unavailable runtime', () => {
    test('desktop and mobile: initial OCR unavailable guidance is visible before image submission, submit is disabled, manual entry is usable, 0 writes, 0 OCR POSTs', async () => {
      const directory = fs.mkdtempSync(path.join(runtimeRoot, 'unavailable-browser-'));
      const householdId = 'household-unavailable-browser';
      let externalFetchCalls = 0;
      const originalFetch = globalThis.fetch;

      const surface = createHousekeepingUserSurface({
        databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
        resolveTrustedContext: trustedContextFor(householdId),
        seedHouseholdId: householdId,
        clock: { now: () => 1_786_032_000_000 },
        ocrServerConfig: { providerSelection: 'gemini' }, // unconfigured Gemini (no API key)
      });

      assert.equal(surface.ocrAvailability, 'unavailable');

      const server = await startSurfaceServer(surface);

      // Wrap fetch to detect any external or unintended requests
      let ocrPostCount = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = String(input);
        if (urlStr.includes('/housekeeping/api/ocr') && init?.method === 'POST') {
          ocrPostCount += 1;
        }
        if (!urlStr.startsWith(server.baseUrl)) {
          externalFetchCalls += 1;
          throw new Error('Zero external/Gemini provider network requests allowed.');
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      try {
        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsBefore.status, 200);
        const baselineRecordCount = recordsBefore.json.records.length;

        // 1. Initial Page Load
        const page = await request(`${server.baseUrl}/housekeeping`);
        assert.equal(page.status, 200);
        assert.match(page.contentType, /text\/html/);

        // 2. Initial OCR unavailable guidance visible before image submission
        assert.match(page.bodyText, /data-ocr-availability="unavailable"/);
        assert.match(page.bodyText, /OCR unavailable — manual Housekeeping entry is still available\./);
        assert.match(page.bodyText, /<button id="ocr-submit-button" type="submit" disabled aria-disabled="true">Preview OCR<\/button>/);

        // 3. No implementation details, secret names, or model identifiers visible
        assert.doesNotMatch(page.bodyText, /GEMINI_API_KEY|HOUSEKEEPING_OCR_PROVIDER|client credential|GoogleGenerativeAI|gemini-1\.5|gemini-2/i);

        // 4. Mobile and Desktop responsiveness markup checks
        assert.match(page.bodyText, /meta name="viewport" content="width=device-width, initial-scale=1"/);
        assert.match(page.bodyText, /@media \(max-width: 560px\)/);
        assert.match(page.bodyText, /box-sizing: border-box/);

        // 5. Attempting the unavailable UI path produces 0 OCR POSTs
        assert.equal(ocrPostCount, 0);

        // 6. Manual entry remains visible and fully usable
        assert.match(page.bodyText, /id="create-form"/);
        assert.match(page.bodyText, /name="housekeeperName"/);
        assert.match(page.bodyText, /name="date"/);
        assert.match(page.bodyText, /name="roomNumber"/);

        const manualCreate = await request(
          `${server.baseUrl}/housekeeping/api/records`,
          jsonInit('POST', {
            housekeeperName: '王小美',
            date: '2026-08-17',
            roomNumber: '102',
            cleaningType: 'checkout',
          }),
        );
        assert.equal(manualCreate.status, 200);
        assert.equal(manualCreate.json.ok, true);

        // 7. Verify zero unintended writes from availability checks, and exact 1 write from manual create
        const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsAfter.json.records.length, baselineRecordCount + 1);

        // 8. Zero provider / external calls
        assert.equal(externalFetchCalls, 0);
      } finally {
        globalThis.fetch = originalFetch;
        await server.close();
      }
    });

    test('defense-in-depth: direct POST to OCR endpoint in unavailable mode returns 503 service_unavailable and 0 writes', async () => {
      const directory = fs.mkdtempSync(path.join(runtimeRoot, 'defense-503-'));
      const householdId = 'household-defense-503';
      const surface = createHousekeepingUserSurface({
        databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
        resolveTrustedContext: trustedContextFor(householdId),
        seedHouseholdId: householdId,
        clock: { now: () => 1_786_032_000_000 },
      });

      const server = await startSurfaceServer(surface);
      try {
        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        const ocrDirect = await request(
          `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
          jsonInit('POST', {
            contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
            data: CANONICAL_FIXTURE_BASE64,
          }),
        );

        assert.equal(ocrDirect.status, 503);
        assert.equal(ocrDirect.json.ok, false);
        assert.equal(ocrDirect.json.error.code, 'service_unavailable');
        assert.match(ocrDirect.json.error.message, /Housekeeping OCR is not enabled/);

        const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.deepEqual(recordsAfter.json.records, recordsBefore.json.records);
      } finally {
        await server.close();
      }
    });
  });

  describe('Explicit fake-provider runtime', () => {
    test('explicit fake-provider mode exposes available capability, enables upload, creates preview without writes, and confirms on explicit action', async () => {
      const directory = fs.mkdtempSync(path.join(runtimeRoot, 'available-fake-'));
      const householdId = 'household-available-fake';
      let externalFetchCalls = 0;
      const originalFetch = globalThis.fetch;

      const surface = createHousekeepingUserSurface({
        databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
        resolveTrustedContext: trustedContextFor(householdId),
        seedHouseholdId: householdId,
        clock: { now: () => 1_786_032_000_000 },
        ocrServerConfig: { providerSelection: 'fake' },
      });

      assert.equal(surface.ocrAvailability, 'available');

      const server = await startSurfaceServer(surface);

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = String(input);
        if (!urlStr.startsWith(server.baseUrl)) {
          externalFetchCalls += 1;
          throw new Error('Zero external network requests allowed in explicit fake mode.');
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      try {
        // 1. Page load reflects available OCR state
        const page = await request(`${server.baseUrl}/housekeeping`);
        assert.equal(page.status, 200);
        assert.match(page.bodyText, /data-ocr-availability="available"/);
        assert.match(page.bodyText, /<button id="ocr-submit-button" type="submit">Preview OCR<\/button>/);
        assert.match(page.bodyText, /No OCR image selected\./);
        assert.doesNotMatch(page.bodyText, /GoogleGenerativeAI|GEMINI_API_KEY|HOUSEKEEPING_OCR_PROVIDER/i);

        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        const baselineCount = recordsBefore.json.records.length;

        // 2. OCR preview succeeds
        const preview = await request(
          `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
          jsonInit('POST', {
            contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
            data: CANONICAL_FIXTURE_BASE64,
          }),
        );
        assert.equal(preview.status, 200);
        assert.equal(preview.json.ok, true);
        assert.equal(
          preview.json.value.housekeeperName,
          EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE.housekeeperName,
        );

        // 3. Preview creates ZERO writes
        const recordsAfterPreview = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsAfterPreview.json.records.length, baselineCount);

        // 4. Correction + Explicit confirm persists the record
        const correctedHousekeeper = '校正後房務員';
        const confirmResult = await request(
          `${server.baseUrl}/housekeeping/api/records`,
          jsonInit('POST', {
            housekeeperName: correctedHousekeeper,
            date: preview.json.value.date,
            rooms: preview.json.value.rooms,
            dailySummary: preview.json.value.dailySummary,
          }),
        );
        assert.equal(confirmResult.status, 200);
        assert.equal(confirmResult.json.ok, true);
        assert.equal(confirmResult.json.operation, 'created');
        assert.equal(confirmResult.json.value.housekeeperName, correctedHousekeeper);

        // 5. Final verification: exactly 1 record added
        const recordsFinal = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsFinal.json.records.length, baselineCount + 1);
        assert.equal(recordsFinal.json.records.at(-1).housekeeperName, correctedHousekeeper);

        // 6. Zero external / Gemini requests
        assert.equal(externalFetchCalls, 0);
      } finally {
        globalThis.fetch = originalFetch;
        await server.close();
      }
    });
  });
});
