import { createGeminiHousekeepingOcrProvider } from './gemini-ocr-provider.js';
import {
  createDeterministicFakeHousekeepingOcrProvider,
  type HousekeepingOcrProvider,
} from './ocr.js';

export const HOUSEKEEPING_OCR_PROVIDER_ENVIRONMENT_VARIABLE = 'HOUSEKEEPING_OCR_PROVIDER';
export const GEMINI_API_KEY_ENVIRONMENT_VARIABLE = 'GEMINI_API_KEY';

export type HousekeepingOcrProviderSelection = 'fake' | 'gemini';

export interface HousekeepingOcrServerConfiguration {
  readonly providerSelection?: string | undefined;
  readonly geminiApiKey?: string | undefined;
}

export interface HousekeepingOcrServerEnvironment {
  readonly [name: string]: string | undefined;
}

export type HousekeepingOcrProviderConfigurationErrorCode = 'unsupported_provider';

export class HousekeepingOcrProviderConfigurationError extends Error {
  readonly code: HousekeepingOcrProviderConfigurationErrorCode;

  constructor(code: HousekeepingOcrProviderConfigurationErrorCode) {
    super('The Housekeeping OCR server provider selection is unsupported.');
    this.name = 'HousekeepingOcrProviderConfigurationError';
    this.code = code;
  }
}

export function readHousekeepingOcrServerConfiguration(
  environment: HousekeepingOcrServerEnvironment,
): HousekeepingOcrServerConfiguration {
  const providerSelection = environment[HOUSEKEEPING_OCR_PROVIDER_ENVIRONMENT_VARIABLE];
  if (providerSelection?.trim().toLowerCase() !== 'gemini') {
    return providerSelection === undefined ? {} : { providerSelection };
  }

  return {
    providerSelection,
    geminiApiKey: environment[GEMINI_API_KEY_ENVIRONMENT_VARIABLE],
  };
}

export interface ResolveHousekeepingOcrProviderOptions {
  readonly configuration: HousekeepingOcrServerConfiguration;
  readonly fallbackProvider: HousekeepingOcrProvider | undefined;
}

export function resolveHousekeepingOcrProvider(
  options: ResolveHousekeepingOcrProviderOptions,
): HousekeepingOcrProvider | undefined {
  const selection = options.configuration.providerSelection?.trim().toLowerCase();
  if (selection === undefined || selection.length === 0) return options.fallbackProvider;
  if (selection === 'fake') return createDeterministicFakeHousekeepingOcrProvider();
  if (selection !== 'gemini') {
    throw new HousekeepingOcrProviderConfigurationError('unsupported_provider');
  }

  const apiKey = options.configuration.geminiApiKey?.trim();
  if (apiKey === undefined || apiKey.length === 0) {
    return undefined;
  }
  return createGeminiHousekeepingOcrProvider({ apiKey });
}
