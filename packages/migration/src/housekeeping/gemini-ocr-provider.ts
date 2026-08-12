import {
  normalizeHousekeepingOcrCandidate,
  type HousekeepingOcrCandidate,
  type HousekeepingOcrInput,
  type HousekeepingOcrProvider,
} from './ocr.js';

export const GEMINI_HOUSEKEEPING_OCR_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/interactions';
export const GEMINI_HOUSEKEEPING_OCR_MODEL = 'gemini-3.6-flash';
export const GEMINI_HOUSEKEEPING_OCR_DEFAULT_TIMEOUT_MS = 10_000;

const HOUSEKEEPING_OCR_INSTRUCTION = [
  'Extract one Housekeeping OCR candidate from the supplied image.',
  'Return only the schema-constrained JSON object. Do not return prose or Markdown.',
  'Use YYYY-MM-DD for date. Include only values visible in the Housekeeping sheet.',
  'Use the exact Housekeeping field names and cleaningType values from the schema.',
].join('\n');

type GeminiJsonSchema = Readonly<Record<string, unknown>>;

const HOUSEKEEPING_OCR_RESPONSE_SCHEMA: GeminiJsonSchema = {
  type: 'object',
  properties: {
    housekeeperName: { type: 'string' },
    date: { type: 'string' },
    rooms: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          no: { type: 'string' },
          roomNumber: { type: 'string' },
          disinfectionTime: { type: 'string' },
          entryTime: { type: 'string' },
          exitTime: { type: 'string' },
          pillowcase: { type: 'number' },
          bedSheet: { type: 'number' },
          duvetCover: { type: 'number' },
          largeTowel: { type: 'number' },
          mediumTowel: { type: 'number' },
          footCloth: { type: 'number' },
          blanket: { type: 'number' },
          audited: { type: 'boolean' },
          cleaningType: {
            type: 'string',
            enum: [
              'checkout',
              'vacant',
              'stay',
              'stay_deep',
              'stay_bedding',
              'public',
              'simple_stay',
              'maintenance',
            ],
          },
          hasReservationMark: { type: 'boolean' },
          colorIndicator: { type: 'string', enum: ['red', 'normal'] },
        },
        required: ['roomNumber', 'cleaningType'],
        additionalProperties: false,
      },
    },
    dailySummary: {
      type: 'object',
      properties: {
        checkout: { type: 'number' },
        stay: { type: 'number' },
        simple_stay: { type: 'number' },
        maintenance: { type: 'number' },
        roomChange: { type: 'number' },
        deepClean: { type: 'number' },
        beddingChange: { type: 'number' },
        publicClean: { type: 'number' },
        notes: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  required: ['housekeeperName', 'date', 'rooms'],
  additionalProperties: false,
};

export type GeminiHousekeepingOcrProviderErrorCode =
  | 'invalid_configuration'
  | 'authentication_failed'
  | 'rate_limited'
  | 'provider_client_error'
  | 'provider_server_error'
  | 'provider_unexpected_status'
  | 'timeout'
  | 'network_error'
  | 'empty_response'
  | 'malformed_response';

export class GeminiHousekeepingOcrProviderError extends Error {
  readonly code: GeminiHousekeepingOcrProviderErrorCode;

  constructor(code: GeminiHousekeepingOcrProviderErrorCode) {
    super('Gemini Housekeeping OCR provider failed.');
    this.name = 'GeminiHousekeepingOcrProviderError';
    this.code = code;
  }
}

export interface GeminiHousekeepingOcrTransport {
  (input: string | URL, init?: RequestInit): Promise<Response>;
}

export interface CreateGeminiHousekeepingOcrProviderOptions {
  readonly apiKey: string;
  readonly endpoint?: string | URL;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly transport?: GeminiHousekeepingOcrTransport;
}

interface GeminiTextInput {
  readonly type: 'text';
  readonly text: string;
}

interface GeminiImageInput {
  readonly type: 'image';
  readonly data: string;
  readonly mime_type: string;
}

interface GeminiInteractionRequest {
  readonly model: string;
  readonly input: readonly [GeminiTextInput, GeminiImageInput];
  readonly response_format: {
    readonly type: 'text';
    readonly mime_type: 'application/json';
    readonly schema: GeminiJsonSchema;
  };
  readonly generation_config: {
    readonly thinking_level: 'minimal';
    readonly max_output_tokens: number;
  };
  readonly store: false;
}

type PlainObject = Record<string, unknown>;

const isRecord = (value: unknown): value is PlainObject => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isAbortError = (value: unknown): boolean => (
  isRecord(value) && value.name === 'AbortError'
);

const defaultTransport: GeminiHousekeepingOcrTransport = (input, init) => fetch(input, init);

const waitForAbort = <T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> => {
  let abortListener: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    abortListener = () => reject(new GeminiHousekeepingOcrProviderError('timeout'));
    if (signal.aborted) abortListener();
    else signal.addEventListener('abort', abortListener, { once: true });
  });
  const operationPromise = Promise.resolve().then(operation);
  return Promise.race([operationPromise, abortPromise]).finally(() => {
    if (abortListener !== undefined) signal.removeEventListener('abort', abortListener);
  });
};

const errorForStatus = (status: number): GeminiHousekeepingOcrProviderError => {
  if (status === 401 || status === 403) {
    return new GeminiHousekeepingOcrProviderError('authentication_failed');
  }
  if (status === 429) {
    return new GeminiHousekeepingOcrProviderError('rate_limited');
  }
  if (status >= 400 && status < 500) {
    return new GeminiHousekeepingOcrProviderError('provider_client_error');
  }
  if (status >= 500 && status < 600) {
    return new GeminiHousekeepingOcrProviderError('provider_server_error');
  }
  return new GeminiHousekeepingOcrProviderError('provider_unexpected_status');
};

const textFromInteractionResponse = (value: unknown): string => {
  if (!isRecord(value) || value.status !== 'completed' || !Array.isArray(value.steps)) {
    throw new GeminiHousekeepingOcrProviderError('malformed_response');
  }

  const modelOutputSteps = value.steps.filter(step => (
    isRecord(step) && step.type === 'model_output'
  ));
  if (modelOutputSteps.length === 0) {
    throw new GeminiHousekeepingOcrProviderError('empty_response');
  }
  if (modelOutputSteps.length !== 1) {
    throw new GeminiHousekeepingOcrProviderError('malformed_response');
  }

  const modelOutput = modelOutputSteps[0];
  if (!isRecord(modelOutput) || !Array.isArray(modelOutput.content)) {
    throw new GeminiHousekeepingOcrProviderError('malformed_response');
  }
  if (modelOutput.content.length === 0) {
    throw new GeminiHousekeepingOcrProviderError('empty_response');
  }

  const textParts: string[] = [];
  for (const part of modelOutput.content) {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') {
      throw new GeminiHousekeepingOcrProviderError('malformed_response');
    }
    textParts.push(part.text);
  }
  const text = textParts.join('');
  if (text.trim().length === 0) {
    throw new GeminiHousekeepingOcrProviderError('empty_response');
  }
  return text;
};

const candidateFromResponse = (responseBody: string): HousekeepingOcrCandidate => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseBody);
  } catch {
    throw new GeminiHousekeepingOcrProviderError('malformed_response');
  }

  const normalized = normalizeHousekeepingOcrCandidate(parsed);
  if (!normalized.ok) {
    throw new GeminiHousekeepingOcrProviderError('malformed_response');
  }
  return normalized.value;
};

const validateOptions = (
  options: CreateGeminiHousekeepingOcrProviderOptions,
): { readonly endpoint: string; readonly model: string; readonly timeoutMs: number } => {
  if (typeof options.apiKey !== 'string' || options.apiKey.trim().length === 0) {
    throw new GeminiHousekeepingOcrProviderError('invalid_configuration');
  }
  const endpoint = options.endpoint === undefined
    ? GEMINI_HOUSEKEEPING_OCR_ENDPOINT
    : String(options.endpoint);
  try {
    new URL(endpoint);
  } catch {
    throw new GeminiHousekeepingOcrProviderError('invalid_configuration');
  }
  const model = options.model ?? GEMINI_HOUSEKEEPING_OCR_MODEL;
  if (model.trim().length === 0) {
    throw new GeminiHousekeepingOcrProviderError('invalid_configuration');
  }
  const timeoutMs = options.timeoutMs ?? GEMINI_HOUSEKEEPING_OCR_DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new GeminiHousekeepingOcrProviderError('invalid_configuration');
  }
  return { endpoint, model, timeoutMs };
};

export class GeminiHousekeepingOcrProvider implements HousekeepingOcrProvider {
  readonly endpoint: string;
  readonly model: string;
  readonly timeoutMs: number;

  private readonly apiKey: string;
  private readonly transport: GeminiHousekeepingOcrTransport;

  constructor(options: CreateGeminiHousekeepingOcrProviderOptions) {
    const validated = validateOptions(options);
    this.apiKey = options.apiKey;
    this.endpoint = validated.endpoint;
    this.model = validated.model;
    this.timeoutMs = validated.timeoutMs;
    this.transport = options.transport ?? defaultTransport;
  }

  async extract(input: HousekeepingOcrInput): Promise<unknown> {
    const requestBody: GeminiInteractionRequest = {
      model: this.model,
      input: [
        { type: 'text', text: HOUSEKEEPING_OCR_INSTRUCTION },
        {
          type: 'image',
          data: Buffer.from(input.bytes).toString('base64'),
          mime_type: input.contentType,
        },
      ],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: HOUSEKEEPING_OCR_RESPONSE_SCHEMA,
      },
      generation_config: {
        thinking_level: 'minimal',
        max_output_tokens: 4096,
      },
      store: false,
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await waitForAbort(
          () => this.transport(this.endpoint, {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'x-goog-api-key': this.apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
          }),
          controller.signal,
        );
      } catch (error) {
        if (error instanceof GeminiHousekeepingOcrProviderError) throw error;
        if (controller.signal.aborted || isAbortError(error)) {
          throw new GeminiHousekeepingOcrProviderError('timeout');
        }
        throw new GeminiHousekeepingOcrProviderError('network_error');
      }

      if (response.status < 200 || response.status >= 300) {
        throw errorForStatus(response.status);
      }

      let responseText: string;
      try {
        responseText = await waitForAbort(() => response.text(), controller.signal);
      } catch (error) {
        if (error instanceof GeminiHousekeepingOcrProviderError) throw error;
        if (controller.signal.aborted || isAbortError(error)) {
          throw new GeminiHousekeepingOcrProviderError('timeout');
        }
        throw new GeminiHousekeepingOcrProviderError('malformed_response');
      }
      if (responseText.trim().length === 0) {
        throw new GeminiHousekeepingOcrProviderError('empty_response');
      }
      let interactionResponse: unknown;
      try {
        interactionResponse = JSON.parse(responseText);
      } catch {
        throw new GeminiHousekeepingOcrProviderError('malformed_response');
      }
      return candidateFromResponse(textFromInteractionResponse(interactionResponse));
    } finally {
      clearTimeout(timeout);
    }
  }
}

export const createGeminiHousekeepingOcrProvider = (
  options: CreateGeminiHousekeepingOcrProviderOptions,
): HousekeepingOcrProvider => new GeminiHousekeepingOcrProvider(options);
