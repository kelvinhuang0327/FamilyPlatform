import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  createAccountingTrustedSessionResolver,
  createDeterministicFakeHousekeepingOcrProvider,
  createHousekeepingUserSurface,
  HOUSEKEEPING_OCR_API_PATH,
  HOUSEKEEPING_OCR_MAX_INPUT_BYTES,
  type HousekeepingOcrInput,
  type HousekeepingOcrProvider,
} from '../src/index.js';
import {
  EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE,
  SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME,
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
  fs.mkdtempSync(path.join(tmpdir(), 'fp2-b071-housekeeping-ocr-')),
);

after(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

const SYNTHETIC_PNG_BASE64 = fs.readFileSync(new URL(
  `./fixtures/${SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME}`,
  import.meta.url,
)).toString('base64');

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

const ocrBody = (data = SYNTHETIC_PNG_BASE64, contentType = 'image/png') => ({
  contentType,
  data,
});

const createSurface = (
  name: string,
  ocrProvider: HousekeepingOcrProvider,
) => {
  const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, name + '-')));
  const householdId = 'household-ocr';
  return {
    directory,
    householdId,
    surface: createHousekeepingUserSurface({
      databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      resolveTrustedContext: trustedContextFor(householdId),
      seedHouseholdId: householdId,
      clock: { now: () => 1_786_032_000_000 },
      ocrProvider,
    }),
  };
};

describe('Housekeeping OCR server boundary', () => {
  test('valid image reaches the provider, normalizes output, is deterministic, and creates no preview writes', async () => {
    const calls: HousekeepingOcrInput[] = [];
    const provider: HousekeepingOcrProvider = {
      extract: async input => {
        calls.push({ contentType: input.contentType, bytes: new Uint8Array(input.bytes) });
        return {
          housekeeperName: '  OCR 房務員  ',
          date: '2026/8/12',
          rooms: [{ roomNumber: '501', cleaningType: 'checkout' }],
          dailySummary: { checkout: 1 },
        };
      },
    };
    const { surface, directory } = createSurface('valid', provider);
    const server = await startSurfaceServer(surface);

    try {
      const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
      const first = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody()),
      );
      const second = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody()),
      );
      const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);

      assert.equal(first.status, 200);
      assert.equal(first.json.ok, true);
      assert.equal(first.json.value.housekeeperName, 'OCR 房務員');
      assert.equal(first.json.value.date, '2026-08-12');
      assert.equal(first.json.value.rooms[0].roomNumber, '501');
      assert.equal(first.json.value.rooms[0].audited, false);
      assert.equal(first.json.value.rooms[0].pillowcase, 0);
      assert.deepEqual(first.json.value.dailySummary, {
        checkout: 1,
        stay: 0,
        simple_stay: 0,
        maintenance: 0,
      });
      assert.deepEqual(second.json.value, first.json.value);
      assert.equal(calls.length, 2);
      assert.equal(calls[0]?.contentType, 'image/png');
      assert.equal(calls[0]?.bytes.byteLength, Buffer.from(SYNTHETIC_PNG_BASE64, 'base64').byteLength);
      assert.deepEqual(recordsAfter.json.records, recordsBefore.json.records);
      const persistedImages = fs.readdirSync(directory)
        .filter(name => /\.(?:png|jpe?g|webp)$/i.test(name));
      assert.deepEqual(persistedImages, []);
    } finally {
      await server.close();
    }
  });

  test('unsupported media, oversize input, and empty input are rejected before provider invocation', async () => {
    let providerCalls = 0;
    const provider: HousekeepingOcrProvider = {
      extract: async () => {
        providerCalls += 1;
        return {};
      },
    };
    const { surface } = createSurface('validation', provider);
    const server = await startSurfaceServer(surface);

    try {
      const unsupported = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody(SYNTHETIC_PNG_BASE64, 'image/gif')),
      );
      const oversizedBytes = Buffer.alloc(HOUSEKEEPING_OCR_MAX_INPUT_BYTES + 1);
      oversizedBytes.set(Buffer.from(SYNTHETIC_PNG_BASE64, 'base64').subarray(0, 8));
      const oversized = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody(oversizedBytes.toString('base64'))),
      );
      const empty = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody('')),
      );

      assert.equal(unsupported.status, 415);
      assert.equal(unsupported.json.error.code, 'unsupported_media');
      assert.equal(oversized.status, 413);
      assert.equal(oversized.json.error.code, 'payload_too_large');
      assert.equal(empty.status, 400);
      assert.equal(empty.json.error.code, 'invalid_request');
      assert.equal(providerCalls, 0);
    } finally {
      await server.close();
    }
  });

  test('malformed provider output and provider failure preserve zero Housekeeping writes', async () => {
    for (const [name, provider] of [
      ['malformed', createDeterministicFakeHousekeepingOcrProvider({ mode: 'malformed' })],
      ['failure', createDeterministicFakeHousekeepingOcrProvider({ mode: 'failure' })],
      ['timeout', createDeterministicFakeHousekeepingOcrProvider({ mode: 'timeout' })],
    ] as const) {
      const { surface } = createSurface(name, provider);
      const server = await startSurfaceServer(surface);
      try {
        const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
        const result = await request(
          `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
          jsonInit('POST', ocrBody()),
        );
        const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);

        assert.equal(result.status, 502);
        assert.equal(result.json.ok, false);
        assert.equal(result.json.error.code, name === 'malformed' ? 'provider_invalid' : 'provider_failed');
        assert.deepEqual(recordsAfter.json.records, recordsBefore.json.records);
      } finally {
        await server.close();
      }
    }
  });

  test('correction plus explicit confirm reuses the canonical Housekeeping write path', async () => {
    const { surface } = createSurface('confirm', createDeterministicFakeHousekeepingOcrProvider());
    const server = await startSurfaceServer(surface);

    try {
      const before = await request(`${server.baseUrl}/housekeeping/api/records`);
      const preview = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody()),
      );
      assert.equal(preview.status, 200);
      assert.equal((await request(`${server.baseUrl}/housekeeping/api/records`)).json.records.length, before.json.records.length);

      const corrected = structuredClone(preview.json.value);
      corrected.housekeeperName = '人工修正房務員';
      corrected.rooms[0].roomNumber = '901';
      const confirmed = await request(
        `${server.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', corrected),
      );
      assert.equal(confirmed.status, 200);
      assert.equal(confirmed.json.ok, true);
      assert.equal(confirmed.json.operation, 'created');
      assert.equal(confirmed.json.value.housekeeperName, '人工修正房務員');
      assert.equal(confirmed.json.value.rooms[0].roomNumber, '901');
      assert.deepEqual(confirmed.json.value.dailySummary, corrected.dailySummary);

      const after = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.equal(after.json.records.length, before.json.records.length + 1);
      assert.equal(after.json.records.at(-1).housekeeperName, '人工修正房務員');
    } finally {
      await server.close();
    }
  });

  test('the deterministic fake performs zero network access and does not leak diagnostic payloads', async () => {
    const provider = createDeterministicFakeHousekeepingOcrProvider();
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('network access was attempted');
    }) as typeof fetch;
    try {
      const result = await provider.extract({
        contentType: 'image/png',
        bytes: Buffer.from(SYNTHETIC_PNG_BASE64, 'base64'),
      });
      assert.equal(fetchCalls, 0);
      assert.equal(
        (result as { housekeeperName: string }).housekeeperName,
        EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE.housekeeperName,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    const diagnostics: string[] = [];
    const originalLog = console.log;
    const originalWarn = console.warn;
    const originalError = console.error;
    console.log = (...args: unknown[]) => diagnostics.push(args.join(' '));
    console.warn = (...args: unknown[]) => diagnostics.push(args.join(' '));
    console.error = (...args: unknown[]) => diagnostics.push(args.join(' '));
    const { surface } = createSurface('diagnostics', createDeterministicFakeHousekeepingOcrProvider({ mode: 'failure' }));
    const server = await startSurfaceServer(surface);
    try {
      await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody()),
      );
    } finally {
      await server.close();
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
    }
    assert.deepEqual(diagnostics, []);
  });

  test('a Housekeeping surface without an explicit provider does not enable a fake implicitly', async () => {
    const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'provider-required-')));
    const householdId = 'household-provider-required';
    const surface = createHousekeepingUserSurface({
      databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      resolveTrustedContext: trustedContextFor(householdId),
      seedHouseholdId: householdId,
      clock: { now: () => 1_786_032_000_000 },
    });
    const server = await startSurfaceServer(surface);
    try {
      const result = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody()),
      );
      assert.equal(result.status, 503);
      assert.equal(result.json.error.code, 'service_unavailable');
    } finally {
      await server.close();
    }
  });

  test('Housekeeping page exposes transient preview/cancel/confirm controls without provider secrets', async () => {
    const { surface } = createSurface('page', createDeterministicFakeHousekeepingOcrProvider());
    const server = await startSurfaceServer(surface);
    try {
      const page = await request(`${server.baseUrl}/housekeeping`);
      assert.equal(page.status, 200);
      assert.match(page.bodyText, /data-testid="housekeeping-ocr"/);
      assert.match(page.bodyText, /id="ocr-file"/);
      assert.match(page.bodyText, /accept="image\/jpeg,image\/png"/);
      assert.doesNotMatch(page.bodyText, /Use synthetic image/);
      assert.doesNotMatch(page.bodyText, /id="ocr-synthetic-button"/);
      assert.match(page.bodyText, /Confirm and save record/);
      assert.match(page.bodyText, /Cancel preview/);
      assert.doesNotMatch(page.bodyText, /GoogleGenerativeAI|gemini|apiKey|client credential/i);
    } finally {
      await server.close();
    }
  });

  test('provider-unavailable state returns 503, creates zero writes, does not substitute fake provider, and leaves manual entry fully usable with clear fallback guidance', async () => {
    const directory = traceTestDirectory(fs.mkdtempSync(path.join(testRoot, 'provider-unavailable-fallback-')));
    const householdId = 'household-unavailable-fallback';
    const surface = createHousekeepingUserSurface({
      databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      resolveTrustedContext: trustedContextFor(householdId),
      seedHouseholdId: householdId,
      clock: { now: () => 1_786_032_000_000 },
    });
    const server = await startSurfaceServer(surface);
    try {
      const recordsBefore = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.equal(recordsBefore.status, 200);
      assert.equal(recordsBefore.json.ok, true);
      const initialCount = recordsBefore.json.records.length;

      const ocrResult = await request(
        `${server.baseUrl}${HOUSEKEEPING_OCR_API_PATH}`,
        jsonInit('POST', ocrBody()),
      );
      assert.equal(ocrResult.status, 503);
      assert.equal(ocrResult.json.ok, false);
      assert.equal(ocrResult.json.error.code, 'service_unavailable');

      const recordsAfter = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.equal(recordsAfter.status, 200);
      assert.equal(recordsAfter.json.records.length, initialCount);
      assert.deepEqual(recordsAfter.json.records, recordsBefore.json.records);

      assert.equal(surface.ocrAvailability, 'unavailable');
      const page = await request(`${server.baseUrl}/housekeeping`);
      assert.equal(page.status, 200);
      assert.match(page.bodyText, /data-ocr-availability="unavailable"/);
      assert.match(page.bodyText, /OCR unavailable — manual Housekeeping entry is still available\./);
      assert.match(page.bodyText, /OCR is unavailable right now\. You can continue with manual Housekeeping entry\./);
      assert.match(page.bodyText, /id="create-form"/);
      assert.match(page.bodyText, /name="housekeeperName"/);
      assert.match(page.bodyText, /name="date"/);
      assert.match(page.bodyText, /name="roomNumber"/);
      assert.match(page.bodyText, /name="cleaningType"/);
      assert.doesNotMatch(page.bodyText, /GoogleGenerativeAI|GEMINI_API_KEY|HOUSEKEEPING_OCR_PROVIDER|client credential/i);

      const manualCreate = await request(
        `${server.baseUrl}/housekeeping/api/records`,
        jsonInit('POST', {
          housekeeperName: '手動輸入房務員',
          date: '2026-08-15',
          roomNumber: '302',
          cleaningType: 'checkout',
        }),
      );
      assert.equal(manualCreate.status, 200);
      assert.equal(manualCreate.json.ok, true);
      assert.equal(manualCreate.json.operation, 'created');
      assert.equal(manualCreate.json.value.housekeeperName, '手動輸入房務員');

      const recordsFinal = await request(`${server.baseUrl}/housekeeping/api/records`);
      assert.equal(recordsFinal.json.records.length, initialCount + 1);
      assert.equal(recordsFinal.json.records.at(-1).housekeeperName, '手動輸入房務員');
    } finally {
      await server.close();
    }
  });

  test('client script does not perform automatic retry on unavailable OCR response', async () => {
    const { surface } = createSurface('no-retry', createDeterministicFakeHousekeepingOcrProvider());
    const server = await startSurfaceServer(surface);
    try {
      const page = await request(`${server.baseUrl}/housekeeping`);
      assert.equal(page.status, 200);
      assert.doesNotMatch(page.bodyText, /ocrSubmitButton.*setInterval|retryOcr|autoRetry/i);
    } finally {
      await server.close();
    }
  });
});
