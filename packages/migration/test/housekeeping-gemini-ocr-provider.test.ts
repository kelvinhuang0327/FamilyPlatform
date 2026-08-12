import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGeminiHousekeepingOcrProvider,
  GEMINI_HOUSEKEEPING_OCR_ENDPOINT,
  GEMINI_HOUSEKEEPING_OCR_MODEL,
  GeminiHousekeepingOcrProvider,
  GeminiHousekeepingOcrProviderError,
  normalizeHousekeepingOcrCandidate,
  type GeminiHousekeepingOcrTransport,
  type HousekeepingOcrInput,
} from '../src/index.js';

const TEST_ONLY_API_KEY = 'TEST_ONLY_NOT_A_REAL_KEY';
const PROVIDER_RESPONSE_SECRET = 'provider-raw-secret-body';
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const OCR_INPUT: HousekeepingOcrInput = {
  contentType: 'image/png',
  bytes: IMAGE_BYTES,
};
const VALID_CANDIDATE = {
  housekeeperName: '王小美',
  date: '2026-08-12',
  rooms: [{ roomNumber: '101', cleaningType: 'checkout' }],
};

interface CapturedRequest {
  readonly input: string | URL;
  readonly init: RequestInit | undefined;
}

const interactionResponse = (text: string): string => JSON.stringify({
  id: 'test-interaction',
  status: 'completed',
  steps: [{
    type: 'model_output',
    status: 'done',
    content: [{ type: 'text', text }],
  }],
});

const responseTransport = (
  body: string,
  status = 200,
  captured: CapturedRequest[] = [],
): GeminiHousekeepingOcrTransport => async (input, init) => {
  captured.push({ input, init });
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  });
};

const createProvider = (
  transport: GeminiHousekeepingOcrTransport,
  options: Partial<ConstructorParameters<typeof GeminiHousekeepingOcrProvider>[0]> = {},
) => new GeminiHousekeepingOcrProvider({
  apiKey: TEST_ONLY_API_KEY,
  transport,
  ...options,
});

const errorCodeOf = async (
  provider: GeminiHousekeepingOcrProvider,
): Promise<GeminiHousekeepingOcrProviderError> => {
  try {
    await provider.extract(OCR_INPUT);
  } catch (error) {
    assert.ok(error instanceof GeminiHousekeepingOcrProviderError);
    return error;
  }
  assert.fail('Expected the Gemini provider to fail.');
};

describe('Gemini Housekeeping OCR server adapter', () => {
  test('uses the current Interactions REST contract and maps valid JSON to the B071 candidate', async () => {
    const captured: CapturedRequest[] = [];
    const provider = createProvider(
      responseTransport(interactionResponse(JSON.stringify(VALID_CANDIDATE)), 200, captured),
    );

    const result = await provider.extract(OCR_INPUT);
    const normalized = normalizeHousekeepingOcrCandidate(VALID_CANDIDATE);
    assert.equal(normalized.ok, true);
    if (!normalized.ok) return;
    assert.deepEqual(result, normalized.value);

    assert.equal(captured.length, 1);
    const request = captured[0];
    assert.ok(request);
    assert.equal(request.input, GEMINI_HOUSEKEEPING_OCR_ENDPOINT);
    assert.equal(request.init?.method, 'POST');
    assert.ok(request.init?.signal instanceof AbortSignal);

    const headers = request.init?.headers as Record<string, string>;
    assert.equal(headers.accept, 'application/json');
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(headers['x-goog-api-key'], TEST_ONLY_API_KEY);

    const body = JSON.parse(String(request.init?.body)) as Record<string, any>;
    assert.deepEqual(Object.keys(body).sort(), [
      'generation_config',
      'input',
      'model',
      'response_format',
      'store',
    ]);
    assert.equal(body.model, GEMINI_HOUSEKEEPING_OCR_MODEL);
    assert.equal(body.store, false);
    assert.deepEqual(body.generation_config, {
      thinking_level: 'minimal',
      max_output_tokens: 4096,
    });
    assert.equal(body.response_format.type, 'text');
    assert.equal(body.response_format.mime_type, 'application/json');
    assert.deepEqual(body.input[1], {
      type: 'image',
      data: Buffer.from(IMAGE_BYTES).toString('base64'),
      mime_type: 'image/png',
    });
    assert.equal(body.input[0].type, 'text');
    assert.match(body.input[0].text, /Housekeeping OCR candidate/);
    assert.deepEqual(body.response_format.schema.required, [
      'housekeeperName',
      'date',
      'rooms',
    ]);
    assert.equal(JSON.stringify(body).includes(TEST_ONLY_API_KEY), false);
  });

  test('factory construction is explicit and does not enable Gemini by default', () => {
    const transport: GeminiHousekeepingOcrTransport = async () => new Response('{}');
    const provider = createGeminiHousekeepingOcrProvider({
      apiKey: TEST_ONLY_API_KEY,
      transport,
    });
    assert.ok(provider instanceof GeminiHousekeepingOcrProvider);
    assert.equal(provider.model, GEMINI_HOUSEKEEPING_OCR_MODEL);
  });

  test('rejects malformed JSON, mixed prose, empty output, and invalid candidates', async () => {
    const cases: Array<[string, string, GeminiHousekeepingOcrProviderErrorCode]> = [
      ['malformed JSON', 'not-json', 'malformed_response'],
      ['mixed prose', `Here is the JSON: ${JSON.stringify(VALID_CANDIDATE)}`, 'malformed_response'],
      ['empty model output', '', 'empty_response'],
      ['invalid candidate', JSON.stringify({ housekeeperName: 'only' }), 'malformed_response'],
    ];

    for (const [name, text, expectedCode] of cases) {
      const error = await errorCodeOf(createProvider(responseTransport(interactionResponse(text))));
      assert.equal(error.code, expectedCode, name);
      assert.equal(error.message.includes(TEST_ONLY_API_KEY), false, name);
    }

    const noModelOutput = await errorCodeOf(createProvider(
      responseTransport(JSON.stringify({ status: 'completed', steps: [] })),
    ));
    assert.equal(noModelOutput.code, 'empty_response');

    const emptyHttpBody = await errorCodeOf(createProvider(responseTransport('')));
    assert.equal(emptyHttpBody.code, 'empty_response');
  });

  test('maps provider status failures without exposing the provider body', async () => {
    const expected: Array<[number, string]> = [
      [401, 'authentication_failed'],
      [403, 'authentication_failed'],
      [429, 'rate_limited'],
      [400, 'provider_client_error'],
      [500, 'provider_server_error'],
      [503, 'provider_server_error'],
    ];

    for (const [status, expectedCode] of expected) {
      const error = await errorCodeOf(createProvider(
        responseTransport(JSON.stringify({ error: { message: PROVIDER_RESPONSE_SECRET } }), status),
      ));
      assert.equal(error.code, expectedCode);
      assert.equal(error.message.includes(PROVIDER_RESPONSE_SECRET), false);
      assert.equal(String(error).includes(PROVIDER_RESPONSE_SECRET), false);
    }
  });

  test('maps transport failures and deterministically aborts at the bounded timeout', async () => {
    const networkError = await errorCodeOf(createProvider(async () => {
      throw new Error(PROVIDER_RESPONSE_SECRET);
    }));
    assert.equal(networkError.code, 'network_error');
    assert.equal(networkError.message.includes(PROVIDER_RESPONSE_SECRET), false);

    let observedSignal: AbortSignal | undefined;
    const timeoutTransport: GeminiHousekeepingOcrTransport = async (_input, init) => {
      if (init?.signal === undefined || init.signal === null) {
        throw new Error('missing abort signal');
      }
      observedSignal = init.signal;
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        }, { once: true });
      });
    };
    const timeoutError = await errorCodeOf(createProvider(timeoutTransport, { timeoutMs: 1 }));
    assert.equal(timeoutError.code, 'timeout');
    assert.equal(observedSignal?.aborted, true);

    const hangingBodyTransport: GeminiHousekeepingOcrTransport = async () => ({
      status: 200,
      text: () => new Promise<string>(() => {}),
    } as unknown as Response);
    const hangingBodyError = await errorCodeOf(createProvider(hangingBodyTransport, { timeoutMs: 1 }));
    assert.equal(hangingBodyError.code, 'timeout');
  });

  test('does not log credentials, image data, or raw provider responses', async () => {
    const capturedLogs: string[] = [];
    const originalLog = console.log;
    const originalWarn = console.warn;
    const originalError = console.error;
    console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
    console.warn = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
    console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
    try {
      const error = await errorCodeOf(createProvider(async () => {
        throw new Error(PROVIDER_RESPONSE_SECRET);
      }));
      assert.equal(error.code, 'network_error');
    } finally {
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
    }
    assert.deepEqual(capturedLogs, []);
    assert.equal(capturedLogs.join(' ').includes(TEST_ONLY_API_KEY), false);
    assert.equal(capturedLogs.join(' ').includes(Buffer.from(IMAGE_BYTES).toString('base64')), false);
    assert.equal(capturedLogs.join(' ').includes(PROVIDER_RESPONSE_SECRET), false);
  });
});

type GeminiHousekeepingOcrProviderErrorCode =
  | 'authentication_failed'
  | 'rate_limited'
  | 'provider_client_error'
  | 'provider_server_error'
  | 'empty_response'
  | 'malformed_response';
