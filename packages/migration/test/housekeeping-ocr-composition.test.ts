import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {
  createDeterministicFakeHousekeepingOcrProvider,
  createHousekeepingUserSurface,
  DeterministicFakeHousekeepingOcrProvider,
  GEMINI_API_KEY_ENVIRONMENT_VARIABLE,
  GEMINI_HOUSEKEEPING_OCR_MODEL,
  GeminiHousekeepingOcrProvider,
  HOUSEKEEPING_OCR_MAX_INPUT_BYTES,
  HOUSEKEEPING_OCR_PROVIDER_ENVIRONMENT_VARIABLE,
  HousekeepingOcrProviderConfigurationError,
  normalizeHousekeepingOcrCandidate,
  parseHousekeepingOcrRequest,
  readHousekeepingOcrServerConfiguration,
  resolveHousekeepingOcrProvider,
  type HousekeepingOcrProvider,
} from '../src/index.js';
import {
  createSyntheticHousekeepingOcrPng,
  EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE,
  inspectPngCanonicalPayload,
  SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME,
  SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
  SYNTHETIC_HOUSEKEEPING_OCR_VISIBLE_TEXT,
} from './fixtures/synthetic-housekeeping-ocr.js';

const TEST_ONLY_API_KEY = 'TEST_ONLY_NOT_A_REAL_KEY';
const fixtureUrl = new URL(
  `./fixtures/${SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME}`,
  import.meta.url,
);

const startSurfaceServer = async (
  surface: ReturnType<typeof createHousekeepingUserSurface>,
) => {
  const server = http.createServer((request, response) => {
    void surface.handleRequest(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP address.');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close(error => (
        error === undefined ? resolve() : reject(error)
      )));
      surface.close();
    },
  };
};

describe('Housekeeping OCR server provider composition', () => {
  test('server environment lookup reads the credential only for explicit Gemini selection', () => {
    const fakeReads: string[] = [];
    const fakeEnvironment = new Proxy({
      [HOUSEKEEPING_OCR_PROVIDER_ENVIRONMENT_VARIABLE]: 'fake',
      [GEMINI_API_KEY_ENVIRONMENT_VARIABLE]: 'MUST_NOT_BE_READ',
    }, {
      get(target, property, receiver) {
        if (typeof property === 'string') fakeReads.push(property);
        return Reflect.get(target, property, receiver) as string | undefined;
      },
    });
    assert.deepEqual(readHousekeepingOcrServerConfiguration(fakeEnvironment), {
      providerSelection: 'fake',
    });
    assert.deepEqual(fakeReads, [HOUSEKEEPING_OCR_PROVIDER_ENVIRONMENT_VARIABLE]);

    const geminiReads: string[] = [];
    const geminiEnvironment = new Proxy({
      [HOUSEKEEPING_OCR_PROVIDER_ENVIRONMENT_VARIABLE]: 'gemini',
      [GEMINI_API_KEY_ENVIRONMENT_VARIABLE]: TEST_ONLY_API_KEY,
    }, {
      get(target, property, receiver) {
        if (typeof property === 'string') geminiReads.push(property);
        return Reflect.get(target, property, receiver) as string | undefined;
      },
    });
    assert.deepEqual(readHousekeepingOcrServerConfiguration(geminiEnvironment), {
      providerSelection: 'gemini',
      geminiApiKey: TEST_ONLY_API_KEY,
    });
    assert.deepEqual(geminiReads, [
      HOUSEKEEPING_OCR_PROVIDER_ENVIRONMENT_VARIABLE,
      GEMINI_API_KEY_ENVIRONMENT_VARIABLE,
    ]);
  });

  test('fallback/fake selection is deterministic and Gemini requires an injected server key', async () => {
    const fallback: HousekeepingOcrProvider = { extract: async () => ({ fallback: true }) };
    assert.equal(resolveHousekeepingOcrProvider({
      configuration: {},
      fallbackProvider: fallback,
    }), fallback);

    const fake = resolveHousekeepingOcrProvider({
      configuration: { providerSelection: 'fake' },
      fallbackProvider: undefined,
    });
    assert.ok(fake instanceof DeterministicFakeHousekeepingOcrProvider);
    assert.deepEqual(
      await fake.extract({ contentType: 'image/png', bytes: createSyntheticHousekeepingOcrPng() }),
      EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE,
    );

    assert.throws(() => resolveHousekeepingOcrProvider({
      configuration: { providerSelection: 'browser-choice' },
      fallbackProvider: fallback,
    }), (error: unknown) => (
      error instanceof HousekeepingOcrProviderConfigurationError
      && error.code === 'unsupported_provider'
    ));

    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('No provider network request is allowed in B074.');
    }) as typeof fetch;
    try {
      assert.equal(resolveHousekeepingOcrProvider({
        configuration: { providerSelection: 'gemini' },
        fallbackProvider: fallback,
      }), undefined);
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('missing Gemini credential keeps the server alive and makes zero provider calls', async () => {
    const runtimeRoot = path.join(process.cwd(), '.runtime');
    fs.mkdirSync(runtimeRoot, { recursive: true });
    const directory = fs.mkdtempSync(path.join(runtimeRoot, 'fp2-b074-missing-key-'));
    let fallbackCalls = 0;
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    const surface = createHousekeepingUserSurface({
      databaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      resolveTrustedContext: async () => ({
        actor: { subjectId: 'subject-synthetic', householdId: 'household-synthetic' },
        authorizationEpoch: 'epoch-synthetic',
      }),
      ocrProvider: {
        extract: async () => {
          fallbackCalls += 1;
          return EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE;
        },
      },
      ocrServerConfig: { providerSelection: 'gemini' },
    });
    const server = await startSurfaceServer(surface);
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      const target = String(args[0]);
      if (target.startsWith(server.baseUrl)) return originalFetch(...args);
      fetchCalls += 1;
      throw new Error('No provider network request is allowed in B074.');
    }) as typeof fetch;
    try {
      const response = await fetch(`${server.baseUrl}/housekeeping/api/ocr`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
          data: createSyntheticHousekeepingOcrPng().toString('base64'),
        }),
      });
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {
        ok: false,
        error: {
          code: 'service_unavailable',
          message: 'Housekeeping OCR is not enabled for this runtime.',
        },
      });
      assert.equal(fallbackCalls, 0);
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
      await server.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test('fake key constructs the existing Gemini adapter without logging or network access', () => {
    const diagnostics: string[] = [];
    const originalLog = console.log;
    const originalWarn = console.warn;
    const originalError = console.error;
    const capture = (...values: unknown[]) => diagnostics.push(values.map(String).join(' '));
    console.log = capture;
    console.warn = capture;
    console.error = capture;
    try {
      const provider = resolveHousekeepingOcrProvider({
        configuration: {
          providerSelection: 'gemini',
          geminiApiKey: TEST_ONLY_API_KEY,
        },
        fallbackProvider: createDeterministicFakeHousekeepingOcrProvider(),
      });
      assert.ok(provider instanceof GeminiHousekeepingOcrProvider);
      assert.equal(provider.model, GEMINI_HOUSEKEEPING_OCR_MODEL);
    } finally {
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
    }
    assert.deepEqual(diagnostics, []);
    assert.equal(diagnostics.join(' ').includes(TEST_ONLY_API_KEY), false);
  });

  test('browser-visible surfaces cannot provide or receive provider configuration', () => {
    const runtimeRoot = path.join(process.cwd(), '.runtime');
    fs.mkdirSync(runtimeRoot, { recursive: true });
    const directory = fs.mkdtempSync(path.join(runtimeRoot, 'fp2-b074-composition-'));
    const surface = createHousekeepingUserSurface({
      databaseFilePath: `${directory}/housekeeping.sqlite`,
      resolveTrustedContext: async () => ({
        actor: { subjectId: 'subject-synthetic', householdId: 'household-synthetic' },
        authorizationEpoch: 'epoch-synthetic',
      }),
      ocrProvider: createDeterministicFakeHousekeepingOcrProvider(),
      ocrServerConfig: {
        providerSelection: 'gemini',
        geminiApiKey: TEST_ONLY_API_KEY,
      },
    });
    try {
      assert.doesNotMatch(surface.pageHtml, /gemini|apiKey|GEMINI_API_KEY|HOUSEKEEPING_OCR_PROVIDER/i);
      assert.equal(surface.pageHtml.includes(TEST_ONLY_API_KEY), false);
      assert.deepEqual(parseHousekeepingOcrRequest({
        contentType: 'image/png',
        data: createSyntheticHousekeepingOcrPng().toString('base64'),
        providerSelection: 'gemini',
      }), {
        ok: false,
        statusCode: 400,
        code: 'invalid_request',
        message: 'The OCR request must contain only contentType and data.',
      });
      assert.equal(parseHousekeepingOcrRequest({
        contentType: 'image/png',
        data: createSyntheticHousekeepingOcrPng().toString('base64'),
        model: GEMINI_HOUSEKEEPING_OCR_MODEL,
      }).ok, false);
    } finally {
      surface.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('semantic synthetic Housekeeping OCR fixture', () => {
  test('tracked PNG is deterministic, accepted by B071, and matches the expected candidate', async () => {
    const trackedFixture = fs.readFileSync(fixtureUrl);
    const generatedFixture = createSyntheticHousekeepingOcrPng();

    const trackedCanonical = inspectPngCanonicalPayload(trackedFixture);
    const generatedCanonical = inspectPngCanonicalPayload(generatedFixture);

    assert.deepEqual(trackedCanonical.signature, generatedCanonical.signature);
    assert.deepEqual(trackedCanonical.ihdr, generatedCanonical.ihdr);
    assert.deepEqual(
      trackedCanonical.decompressedScanlines,
      generatedCanonical.decompressedScanlines,
    );

    assert.equal(trackedFixture.subarray(1, 4).toString('ascii'), 'PNG');
    assert.equal(trackedFixture.readUInt32BE(16), 760);
    assert.equal(trackedFixture.readUInt32BE(20), 540);
    assert.ok(trackedFixture.byteLength < HOUSEKEEPING_OCR_MAX_INPUT_BYTES);

    const parsed = parseHousekeepingOcrRequest({
      contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
      data: trackedFixture.toString('base64'),
    });
    assert.equal(parsed.ok, true);

    const normalized = normalizeHousekeepingOcrCandidate(
      EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE,
    );
    assert.deepEqual(normalized, {
      ok: true,
      value: EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE,
    });
    const fakeCandidate = await createDeterministicFakeHousekeepingOcrProvider().extract({
      contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
      bytes: trackedFixture,
    });
    assert.deepEqual(fakeCandidate, EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE);
  });

  test('canonical PNG payload comparison rejects corrupted scanlines or malformed chunk framing', () => {
    const valid = createSyntheticHousekeepingOcrPng();
    const validCanonical = inspectPngCanonicalPayload(valid);

    const modifiedScanlines = Buffer.from(validCanonical.decompressedScanlines);
    modifiedScanlines[100] = (modifiedScanlines[100]! ^ 0xff);
    assert.notDeepEqual(validCanonical.decompressedScanlines, modifiedScanlines);

    const badSignature = Buffer.from(valid);
    badSignature[0] = 0x00;
    assert.throws(() => inspectPngCanonicalPayload(badSignature), /PNG signature/i);

    const truncated = valid.subarray(0, 30);
    assert.throws(() => inspectPngCanonicalPayload(truncated), /truncated|chunk|bounds/i);

    const noIend = valid.subarray(0, valid.byteLength - 12);
    assert.throws(() => inspectPngCanonicalPayload(noIend), /IEND/i);
  });

  test('fixture provenance contains fixed synthetic-only visible semantics', () => {
    assert.deepEqual(SYNTHETIC_HOUSEKEEPING_OCR_VISIBLE_TEXT.slice(0, 2), [
      'SYNTHETIC HOUSEKEEPING OCR',
      'DEMO TEST - NOT REAL DATA',
    ]);
    const visibleText = SYNTHETIC_HOUSEKEEPING_OCR_VISIBLE_TEXT.join('\n');
    assert.match(visibleText, /SYNTHETIC/);
    assert.match(visibleText, /DEMO/);
    assert.match(visibleText, /NOT REAL DATA/);
    assert.doesNotMatch(visibleText, /@|https?:|API.?KEY|SECRET|ACCOUNT|PHONE|EMAIL/i);

    const semanticImages = fs.readdirSync(new URL('./fixtures/', import.meta.url))
      .filter(name => /^synthetic-housekeeping-ocr\.(?:png|jpe?g)$/i.test(name));
    assert.deepEqual(semanticImages, [SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME]);
  });
});
