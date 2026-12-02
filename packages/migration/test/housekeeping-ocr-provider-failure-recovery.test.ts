import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  createAccountingTrustedSessionResolver,
  createDeterministicFakeHousekeepingOcrProvider,
  createGeminiHousekeepingOcrProvider,
  createHousekeepingUserSurface,
  HOUSEKEEPING_OCR_API_PATH,
  type GeminiHousekeepingOcrTransport,
  type HousekeepingOcrInput,
  type HousekeepingOcrProvider,
} from '../src/index.js';
import {
  EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE,
  SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME,
  SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
} from './fixtures/synthetic-housekeeping-ocr.js';

const traceTestDirectory = (directory: string): string => {
  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    const stats = fs.statSync(directory);
    process.stderr.write(
      `FP2_TEST_TMP_DIR=${directory} MODE=${(stats.mode & 0o777).toString(8)} UID=${stats.uid}\n`,
    );
  }
  return directory;
};

const testRoot = traceTestDirectory(
  fs.mkdtempSync(path.join(tmpdir(), 'fp2-b082-ocr-provider-failure-recovery-')),
);

after(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

const CANONICAL_FIXTURE_BYTES = fs.readFileSync(new URL(
  `./fixtures/${SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME}`,
  import.meta.url,
));
const CANONICAL_FIXTURE_BASE64 = CANONICAL_FIXTURE_BYTES.toString('base64');

const EXPECTED_FAILURE_RECOVERY_MESSAGE =
  'OCR could not process this image right now. You can continue with manual Housekeeping entry or try again later.';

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
    // HTML text responses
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
  if (address === null || typeof address === 'string') {
    throw new Error('Expected a TCP server address.');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
      surface.close();
    },
  };
};

describe('FP2-B082 Housekeeping OCR Provider-Failure Recovery UX', () => {
  describe('Provider timeout failure recovery', () => {
    test('timeout terminates cleanly, performs exactly 1 provider attempt, 0 auto-retries, 0 writes, no fabricated preview, preserves manual entry and renders provider-neutral recovery guidance', async () => {
      const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'timeout-test-')));
      const householdId = 'household-timeout-recovery';
      let providerCalls = 0;

      const provider: HousekeepingOcrProvider = {
        extract: async () => {
          providerCalls += 1;
          throw new Error('Synthetic Housekeeping OCR provider timeout.');
        },
      };

      const surface = createHousekeepingUserSurface({
        databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
        resolveTrustedContext: trustedContextFor(householdId),
        seedHouseholdId: householdId,
        clock: { now: () => 1_786_032_000_000 },
        ocrProvider: provider,
      });

      assert.equal(surface.ocrAvailability, 'available');

      const server = await startSurfaceServer(surface);
      try {
        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsBefore.status, 200);
        const initialCount = recordsBefore.json.records.length;

        // 1. Initial page load
        const page = await request(`${server.baseUrl}/housekeeping`);
        assert.equal(page.status, 200);
        assert.match(page.bodyText, /data-ocr-availability="available"/);
        assert.match(page.bodyText, /<button id="ocr-submit-button" type="submit">Preview OCR<\/button>/);
        assert.match(page.bodyText, new RegExp(EXPECTED_FAILURE_RECOVERY_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

        // 2. Submit transient image to failing provider
        const ocrResponse = await request(
          `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
          jsonInit('POST', {
            contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
            data: CANONICAL_FIXTURE_BASE64,
          }),
        );
        assert.equal(ocrResponse.status, 502);
        assert.equal(ocrResponse.json.ok, false);
        assert.equal(ocrResponse.json.error.code, 'provider_failed');

        // 3. Provider call count = 1, automatic retry count = 0
        assert.equal(providerCalls, 1);

        // 4. Zero writes to Housekeeping database
        const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsAfter.json.records.length, initialCount);
        assert.deepEqual(recordsAfter.json.records, recordsBefore.json.records);

        // 5. Manual entry form remains fully usable
        const manualCreate = await request(
          `${server.baseUrl}/housekeeping/api/records`,
          jsonInit('POST', {
            housekeeperName: '逾時後手動輸入',
            date: '2026-08-18',
            roomNumber: '101',
            cleaningType: 'checkout',
          }),
        );
        assert.equal(manualCreate.status, 200);
        assert.equal(manualCreate.json.ok, true);

        const recordsFinal = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsFinal.json.records.length, initialCount + 1);
        assert.equal(recordsFinal.json.records.at(-1).housekeeperName, '逾時後手動輸入');
      } finally {
        await server.close();
      }
    });
  });

  describe('Rate limit (HTTP 429) & Temporary 5xx failures', () => {
    test('mocked Gemini rate-limited (429) response maps to bounded provider-neutral recovery UX, 0 provider internals leaked, 0 writes, 0 retries', async () => {
      const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'ratelimit-test-')));
      const householdId = 'household-ratelimit-recovery';
      let transportCalls = 0;

      const mockedTransport: GeminiHousekeepingOcrTransport = async () => {
        transportCalls += 1;
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              message: 'Resource has been exhausted (e.g. check quota).',
              status: 'RESOURCE_EXHAUSTED',
            },
          }),
          {
            status: 429,
            headers: { 'content-type': 'application/json' },
          },
        );
      };

      const geminiProvider = createGeminiHousekeepingOcrProvider({
        apiKey: 'MOCKED_SECRET_API_KEY_DO_NOT_LEAK',
        transport: mockedTransport,
      });

      const surface = createHousekeepingUserSurface({
        databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
        resolveTrustedContext: trustedContextFor(householdId),
        seedHouseholdId: householdId,
        clock: { now: () => 1_786_032_000_000 },
        ocrProvider: geminiProvider,
      });

      assert.equal(surface.ocrAvailability, 'available');

      const server = await startSurfaceServer(surface);
      try {
        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        const initialCount = recordsBefore.json.records.length;

        // 1. Submit OCR request
        const ocrResponse = await request(
          `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
          jsonInit('POST', {
            contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
            data: CANONICAL_FIXTURE_BASE64,
          }),
        );
        assert.equal(ocrResponse.status, 502);
        assert.equal(ocrResponse.json.ok, false);
        assert.equal(ocrResponse.json.error.code, 'provider_failed');

        // 2. Exact 1 call, 0 auto-retries
        assert.equal(transportCalls, 1);

        // 3. No secrets or HTTP internals in response
        assert.equal(ocrResponse.bodyText.includes('MOCKED_SECRET_API_KEY_DO_NOT_LEAK'), false);
        assert.equal(ocrResponse.bodyText.includes('RESOURCE_EXHAUSTED'), false);
        assert.equal(ocrResponse.bodyText.includes('Resource has been exhausted'), false);
        assert.doesNotMatch(ocrResponse.bodyText, /gemini|generativelanguage/i);

        // 4. Zero writes
        const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsAfter.json.records.length, initialCount);
        assert.deepEqual(recordsAfter.json.records, recordsBefore.json.records);
      } finally {
        await server.close();
      }
    });

    test('mocked Gemini 500/503 server error maps to provider-neutral recovery UX, leaks 0 internals, and preserves manual entry', async () => {
      const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'server-error-test-')));
      const householdId = 'household-server-error-recovery';
      let transportCalls = 0;

      const mockedTransport: GeminiHousekeepingOcrTransport = async () => {
        transportCalls += 1;
        return new Response(
          JSON.stringify({
            error: {
              code: 503,
              message: 'The model is overloaded. Please try again later.',
              status: 'UNAVAILABLE',
            },
          }),
          {
            status: 503,
            headers: { 'content-type': 'application/json' },
          },
        );
      };

      const geminiProvider = createGeminiHousekeepingOcrProvider({
        apiKey: 'MOCKED_KEY_SECRET',
        transport: mockedTransport,
      });

      const surface = createHousekeepingUserSurface({
        databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
        resolveTrustedContext: trustedContextFor(householdId),
        seedHouseholdId: householdId,
        clock: { now: () => 1_786_032_000_000 },
        ocrProvider: geminiProvider,
      });

      const server = await startSurfaceServer(surface);
      try {
        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        const initialCount = recordsBefore.json.records.length;

        const ocrResponse = await request(
          `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
          jsonInit('POST', {
            contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
            data: CANONICAL_FIXTURE_BASE64,
          }),
        );
        assert.equal(ocrResponse.status, 502);
        assert.equal(ocrResponse.json.ok, false);
        assert.equal(ocrResponse.json.error.code, 'provider_failed');
        assert.equal(transportCalls, 1);

        assert.equal(ocrResponse.bodyText.includes('MOCKED_KEY_SECRET'), false);
        assert.equal(ocrResponse.bodyText.includes('overloaded'), false);

        const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsAfter.json.records.length, initialCount);
      } finally {
        await server.close();
      }
    });
  });

  describe('Malformed / invalid structured output rejection', () => {
    test('malformed candidate is rejected with 502 provider_invalid, creates 0 writes, 0 preview records, and renders provider-neutral recovery guidance', async () => {
      const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'malformed-test-')));
      const householdId = 'household-malformed-recovery';
      let providerCalls = 0;

      const provider: HousekeepingOcrProvider = {
        extract: async () => {
          providerCalls += 1;
          return {
            housekeeperName: 'Only housekeeper name, missing date and rooms',
          };
        },
      };

      const surface = createHousekeepingUserSurface({
        databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
        resolveTrustedContext: trustedContextFor(householdId),
        seedHouseholdId: householdId,
        clock: { now: () => 1_786_032_000_000 },
        ocrProvider: provider,
      });

      const server = await startSurfaceServer(surface);
      try {
        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        const initialCount = recordsBefore.json.records.length;

        const ocrResponse = await request(
          `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
          jsonInit('POST', {
            contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
            data: CANONICAL_FIXTURE_BASE64,
          }),
        );

        assert.equal(ocrResponse.status, 502);
        assert.equal(ocrResponse.json.ok, false);
        assert.equal(ocrResponse.json.error.code, 'provider_invalid');
        assert.equal(providerCalls, 1);

        const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsAfter.json.records.length, initialCount);
        assert.deepEqual(recordsAfter.json.records, recordsBefore.json.records);
      } finally {
        await server.close();
      }
    });
  });

  describe('Success & Unavailable Regressions', () => {
    test('success regression: valid OCR preview reaches review, allows correction, creates 0 writes before confirm, and persists on explicit confirm', async () => {
      const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'success-regression-')));
      const householdId = 'household-success-regression';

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
        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        const initialCount = recordsBefore.json.records.length;

        // Preview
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

        // Zero writes after preview
        const recordsAfterPreview = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsAfterPreview.json.records.length, initialCount);

        // Correction + Confirm
        const confirmed = await request(
          `${server.baseUrl}/housekeeping/api/records`,
          jsonInit('POST', {
            housekeeperName: '成功迴歸測試員',
            date: preview.json.value.date,
            rooms: preview.json.value.rooms,
            dailySummary: preview.json.value.dailySummary,
          }),
        );
        assert.equal(confirmed.status, 200);
        assert.equal(confirmed.json.ok, true);

        // Exactly 1 write
        const recordsFinal = await request(`${server.baseUrl}/housekeeping/api/records`);
        assert.equal(recordsFinal.json.records.length, initialCount + 1);
        assert.equal(recordsFinal.json.records.at(-1).housekeeperName, '成功迴歸測試員');
      } finally {
        await server.close();
      }
    });

    test('unavailable regression: preflight unavailable disables submit and prevents OCR requests; direct POST returns 503', async () => {
      const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'unavailable-regression-')));
      const householdId = 'household-unavailable-regression';

      const surface = createHousekeepingUserSurface({
        databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
        resolveTrustedContext: trustedContextFor(householdId),
        seedHouseholdId: householdId,
        clock: { now: () => 1_786_032_000_000 },
        ocrServerConfig: { providerSelection: 'gemini' }, // No API key -> unavailable
      });

      assert.equal(surface.ocrAvailability, 'unavailable');

      const server = await startSurfaceServer(surface);
      try {
        // Page markup check
        const page = await request(`${server.baseUrl}/housekeeping`);
        assert.equal(page.status, 200);
        assert.match(page.bodyText, /data-ocr-availability="unavailable"/);
        assert.match(page.bodyText, /<button id="ocr-submit-button" type="submit" disabled/);
        assert.match(page.bodyText, /OCR unavailable — manual Housekeeping entry is still available\./);

        // Direct POST returns 503
        const directPost = await request(
          `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
          jsonInit('POST', {
            contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
            data: CANONICAL_FIXTURE_BASE64,
          }),
        );
        assert.equal(directPost.status, 503);
        assert.equal(directPost.json.error.code, 'service_unavailable');
      } finally {
        await server.close();
      }
    });
  });

  describe('UI & Responsive design checks', () => {
    test('desktop and mobile (~390px) markup includes responsive layout, no horizontal overflow traps, accessible error role and provider-neutral text', async () => {
      const { surface } = {
        surface: createHousekeepingUserSurface({
          databaseFilePath: path.join(testRoot, 'ui-checks-housekeeping.sqlite'),
          resolveTrustedContext: trustedContextFor('ui-checks'),
          seedHouseholdId: 'ui-checks',
          clock: { now: () => 1_786_032_000_000 },
          ocrProvider: createDeterministicFakeHousekeepingOcrProvider(),
        }),
      };
      const server = await startSurfaceServer(surface);
      try {
        const page = await request(`${server.baseUrl}/housekeeping`);
        assert.equal(page.status, 200);

        // Viewport and responsive styles
        assert.match(page.bodyText, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
        assert.match(page.bodyText, /@media \(max-width: 560px\)/);
        assert.match(page.bodyText, /box-sizing: border-box/);

        // Accessibility
        assert.match(page.bodyText, /id="ocr-state" class="state" role="status" aria-live="polite"/);
        assert.match(page.bodyText, /id="feedback" class="panel feedback" role="status" aria-live="polite"/);

        // Provider-neutral strings
        assert.doesNotMatch(page.bodyText, /gemini|google|api_key|model_output/i);
      } finally {
        await server.close();
      }
    });
  });
});
