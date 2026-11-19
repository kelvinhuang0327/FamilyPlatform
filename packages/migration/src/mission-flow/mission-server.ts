import * as http from 'node:http';
import {
  MISSION_PARENT_AUTH_API_PATH,
  MISSION_REWARDS_API_PATH,
  MISSION_REWARDS_DEMO_API_PATH,
  renderMissionPage,
} from './mission-page.js';
import {
  MISSION_CSRF_COOKIE_NAME,
  ParentAuthService,
  PARENT_SESSION_COOKIE_NAME,
  type CreateParentAuthOptions,
  type ParentContext,
} from './parent-auth.js';
import {
  createLocalParentVerifier,
  type LocalParentCredentialConfig,
} from './local-parent-verifier.js';
import {
  DEFAULT_MISSION_REWARDS,
  DEMO_ONLY_REVIEW_MODE,
  getFamilyLocalDate,
  LocalMissionRewardStore,
  MISSION_REWARD_STORAGE_KEY,
  MISSION_REWARD_STORAGE_VERSION,
  type DemoOnlyMissionReviewInput,
  type MissionRewardState,
  type MissionStorageAdapter,
  type SubmitMissionInput,
} from './mission-rewards.js';
import {
  MissionSqliteRepositoryError,
  SqliteMissionRewardRepository,
  type MissionRewardScope,
} from './mission-sqlite-repository.js';
import { getPetProgress } from './pet-progression.js';
import {
  generateMissionChecklistPdf,
  MISSION_EXPORT_PATH,
  MISSION_PDF_FILENAME,
  parseMissionStatePayload,
} from './mission-pdf.js';

export { MISSION_EXPORT_PATH };

export const MISSION_PATH = '/mission';
export { MISSION_PARENT_AUTH_API_PATH, MISSION_REWARDS_API_PATH, MISSION_REWARDS_DEMO_API_PATH };

const DEMO_FAMILY_TIME_ZONE = 'Asia/Taipei';
const DEFAULT_HOUSEHOLD_ID = 'demo-household';
const DEMO_CHILDREN = [
  { id: 'demo-child-a', name: '展示孩子 A', householdId: DEFAULT_HOUSEHOLD_ID },
  { id: 'demo-child-b', name: '展示孩子 B', householdId: DEFAULT_HOUSEHOLD_ID },
] as const;
const DEMO_REVIEWER_LABEL = '模擬家長確認（僅展示）';

export interface MissionServerChild {
  readonly id: string;
  readonly name: string;
  /** Trusted host mapping. It is never accepted from an HTTP request. */
  readonly householdId: string;
}

export interface MissionServerHousehold extends MissionRewardScope {}

interface MissionRewardRepository {
  load(scope: MissionRewardScope): MissionRewardState | null;
  submit(scope: MissionRewardScope, input: SubmitMissionInput): MissionRewardState | null;
  review(scope: MissionRewardScope, input: DemoOnlyMissionReviewInput): MissionRewardState | null;
  close(): void;
}

export interface MissionServerOptions {
  readonly host?: string;
  readonly port?: number;
  /** Optional synthetic seed for focused in-memory integration tests. */
  readonly initialDemoRewardState?: MissionRewardState;
  /** Enables the clearly labelled unauthenticated display workflow only when explicitly true. */
  readonly enableDemoOnlyMode?: boolean;
  /** Credentials are verified by the trusted host; no verifier means approvals stay locked. */
  readonly parentAuth?: CreateParentAuthOptions;
  /** Optional local scrypt credentials owned by the trusted host. */
  readonly localParentCredentialConfig?: LocalParentCredentialConfig;
  /** Trusted children and household ownership supplied by the local host. */
  readonly children?: readonly MissionServerChild[];
  /** Trusted household/time-zone map. When omitted, configured children use the host time zone. */
  readonly households?: readonly MissionServerHousehold[];
  readonly householdId?: string;
  readonly familyTimeZone?: string;
  /** Explicit durable SQLite path. Trusted parent review requires this setting. */
  readonly databaseFilePath?: string;
  /** Set by a trusted HTTPS host; loopback HTTP development leaves this false. */
  readonly secureCookies?: boolean;
}

export interface StartedMissionServer {
  readonly server: http.Server;
  readonly baseUrl: string;
}

const writeHtml = (response: http.ServerResponse, statusCode: number, body: string): void => {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

const writeText = (response: http.ServerResponse, statusCode: number, body: string): void => {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'text/plain; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

const writeJson = (response: http.ServerResponse, statusCode: number, value: unknown): void => {
  const body = JSON.stringify(value);
  response.statusCode = statusCode;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

const writePdf = (response: http.ServerResponse, body: Buffer): void => {
  response.statusCode = 200;
  response.setHeader('content-type', 'application/pdf');
  response.setHeader('content-disposition', `attachment; filename="${MISSION_PDF_FILENAME}"`);
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(body.length));
  response.end(body);
};

const MAX_REQUEST_BODY_BYTES = 512 * 1024;

const readRequestBody = (request: http.IncomingMessage): Promise<Buffer> => new Promise((resolve, reject) => {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let tooLarge = false;

  request.on('data', (chunk: Buffer | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes <= MAX_REQUEST_BODY_BYTES) chunks.push(buffer);
    else tooLarge = true;
  });
  request.on('end', () => {
    if (tooLarge) reject(new Error('request-too-large'));
    else resolve(Buffer.concat(chunks));
  });
  request.on('error', reject);
});

const readJsonBody = async (request: http.IncomingMessage): Promise<unknown> => {
  const contentType = request.headers['content-type'] ?? '';
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) throw new Error('json-required');
  const body = await readRequestBody(request);
  return JSON.parse(body.toString('utf8')) as unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isLoopbackAddress = (address: string | undefined): boolean => {
  if (address === undefined) return false;
  const normalized = address.toLowerCase().replace(/^::ffff:/, '');
  return normalized === '::1' || /^127(?:\.\d{1,3}){3}$/.test(normalized);
};

const isLoopbackHost = (host: string): boolean => {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '::1' || /^127(?:\.\d{1,3}){3}$/.test(normalized);
};

interface ExpectedOriginState {
  value: string | null;
}

interface RequestCookies {
  readonly values: ReadonlyMap<string, string>;
  readonly duplicates: ReadonlySet<string>;
}

const parseCookies = (header: string | undefined): RequestCookies => {
  const values = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const part of header?.split(';') ?? []) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (values.has(name)) duplicates.add(name);
    else values.set(name, value);
  }
  return { values, duplicates };
};

const cookieValue = (cookies: RequestCookies, name: string): string | undefined =>
  cookies.duplicates.has(name) ? undefined : cookies.values.get(name);

const formatCookie = (
  name: string,
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string => `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;

const setCookies = (response: http.ServerResponse, values: readonly string[]): void => {
  response.setHeader('set-cookie', [...values]);
};

const requestIsSecure = (request: http.IncomingMessage, configuredSecure: boolean): boolean =>
  configuredSecure || (request.socket as typeof request.socket & { encrypted?: boolean }).encrypted === true;

const checkRequestBoundary = (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  originState: ExpectedOriginState,
  requireOrigin: boolean,
): boolean => {
  const expectedOrigin = originState.value;
  if (!isLoopbackAddress(request.socket.remoteAddress) || expectedOrigin === null) {
    writeJson(response, 403, { error: '本機服務拒絕這項要求。' });
    return false;
  }
  const expectedAuthority = new URL(expectedOrigin).host.toLowerCase();
  if (request.headers.host?.toLowerCase() !== expectedAuthority) {
    writeJson(response, 403, { error: '要求的主機來源不正確。' });
    return false;
  }
  if (requireOrigin && request.headers.origin !== expectedOrigin) {
    writeJson(response, 403, { error: '要求的來源不正確。' });
    return false;
  }
  return true;
};

const safeSessionFromRequest = (request: http.IncomingMessage, auth: ParentAuthService): ParentContext | null => {
  const cookies = parseCookies(request.headers.cookie);
  return auth.getSession(cookieValue(cookies, PARENT_SESSION_COOKIE_NAME));
};

const verifyWriteCsrf = (
  request: http.IncomingMessage,
  auth: ParentAuthService,
): Readonly<{ ok: true; context: ParentContext | null }> | Readonly<{ ok: false }> => {
  const cookies = parseCookies(request.headers.cookie);
  const sessionToken = cookieValue(cookies, PARENT_SESSION_COOKIE_NAME);
  const csrfCookie = cookieValue(cookies, MISSION_CSRF_COOKIE_NAME);
  const proof = request.headers['x-csrf-token'];
  if (sessionToken !== undefined) {
    const context = auth.getSession(sessionToken);
    if (context === null || !auth.verifySessionCsrf(sessionToken, csrfCookie, typeof proof === 'string' ? proof : undefined)) {
      return { ok: false };
    }
    return { ok: true, context };
  }
  if (auth.verifyAnonymousCsrf(csrfCookie, typeof proof === 'string' ? proof : undefined)) {
    return { ok: true, context: null };
  }
  return { ok: false };
};

class DemoMissionStorage implements MissionStorageAdapter {
  readonly #values = new Map<string, string>();

  constructor(initialRewardState?: MissionRewardState) {
    if (initialRewardState !== undefined) {
      this.#values.set(MISSION_REWARD_STORAGE_KEY, JSON.stringify({
        version: MISSION_REWARD_STORAGE_VERSION,
        state: { missionRewardState: initialRewardState },
      }));
    }
  }

  getItem(key: string): string | null {
    return this.#values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.#values.set(key, value);
  }
}

const createMemoryMissionRewardRepository = (
  initialRewardState: MissionRewardState | undefined,
  primaryScope: MissionRewardScope,
): MissionRewardRepository => {
  const store = new LocalMissionRewardStore(
    new DemoMissionStorage(initialRewardState),
    primaryScope.familyTimeZone,
  );
  const assertPrimaryScope = (scope: MissionRewardScope): void => {
    if (scope.householdId !== primaryScope.householdId
      || scope.familyTimeZone !== primaryScope.familyTimeZone) {
      throw new Error('The in-memory mission store is limited to its configured household.');
    }
  };
  return {
    load(scope) {
      assertPrimaryScope(scope);
      return store.load()?.state.missionRewardState ?? null;
    },
    submit(scope, input) {
      assertPrimaryScope(scope);
      return store.submit(input)?.state.missionRewardState ?? null;
    },
    review(scope, input) {
      assertPrimaryScope(scope);
      return store.review(input)?.state.missionRewardState ?? null;
    },
    close() {},
  };
};

const configuredHouseholdScopes = (
  configuredHouseholds: readonly MissionServerHousehold[] | undefined,
  children: readonly MissionServerChild[],
  primaryHouseholdId: string,
  defaultTimeZone: string,
): ReadonlyMap<string, MissionRewardScope> => {
  const households = configuredHouseholds ?? [...new Set([
    primaryHouseholdId,
    ...children.map(({ householdId }) => householdId),
  ])].map((householdId) => ({ householdId, familyTimeZone: defaultTimeZone }));
  const scopes = new Map<string, MissionRewardScope>();
  for (const household of households) {
    if (typeof household.householdId !== 'string' || household.householdId.trim().length === 0
      || typeof household.familyTimeZone !== 'string' || household.familyTimeZone.trim().length === 0
      || scopes.has(household.householdId)) {
      throw new TypeError('Mission host must provide unique households with valid time zones.');
    }
    getFamilyLocalDate(new Date(), household.familyTimeZone);
    scopes.set(household.householdId, {
      householdId: household.householdId,
      familyTimeZone: household.familyTimeZone,
    });
  }
  if (!scopes.has(primaryHouseholdId)
    || children.some(({ householdId }) => !scopes.has(householdId))) {
    throw new TypeError('Every Mission child must belong to a host-configured household.');
  }
  for (const householdId of scopes.keys()) {
    if (!children.some((child) => child.householdId === householdId)) {
      throw new TypeError('Every configured Mission household must have a host-mapped child.');
    }
  }
  return scopes;
};

const isConfiguredChildId = (value: unknown, children: readonly MissionServerChild[]): value is string =>
  typeof value === 'string' && children.some(({ id }) => id === value);

const getRewardPayload = (
  rewardRepository: MissionRewardRepository,
  children: readonly MissionServerChild[],
  scope: MissionRewardScope,
  persistence: 'sqlite' | 'session-only',
  mode: typeof DEMO_ONLY_REVIEW_MODE | 'local-parent-auth',
) => {
  const allRewardState = rewardRepository.load(scope);
  if (allRewardState === null) throw new Error('The mission reward store is invalid.');
  const householdChildren = children.filter((child) => child.householdId === scope.householdId);
  const childIds = new Set(householdChildren.map(({ id }) => id));
  const rewardState: MissionRewardState = {
    ...allRewardState,
    submissions: allRewardState.submissions.filter(({ childId }) => childIds.has(childId)),
    rewards: allRewardState.rewards.filter(({ childId }) => childIds.has(childId)),
  };
  return {
    mode,
    persistence,
    familyTimeZone: scope.familyTimeZone,
    localDate: getFamilyLocalDate(new Date(), scope.familyTimeZone),
    children: householdChildren.map(({ id, name }) => {
      const petProgress = getPetProgress(id, rewardState);
      return {
        id,
        name,
        // Keep PET-02's approvedXp field as a compatible alias of PET-03's
        // canonical total; do not calculate the ledger balance twice.
        approvedXp: petProgress.totalXp,
        petProgress,
      };
    }),
    rewardState,
  };
};

const writeModeError = (response: http.ServerResponse, mode: string, statusCode: number, error: string): void => {
  writeJson(response, statusCode, { mode, error });
};

const writeMissionStateUnavailable = (response: http.ServerResponse, mode: string): void => {
  writeJson(response, 503, {
    mode,
    code: 'MISSION_STATE_UNAVAILABLE',
    error: '任務資料目前無法安全讀取。',
  });
};

const handleMissionRewardsApi = async (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  requestUrl: URL,
  rewardRepository: MissionRewardRepository,
  children: readonly MissionServerChild[],
  householdScopes: ReadonlyMap<string, MissionRewardScope>,
  primaryScope: MissionRewardScope,
  persistence: 'sqlite' | 'session-only',
  auth: ParentAuthService,
  originState: ExpectedOriginState,
  demoOnlyMode: boolean,
): Promise<void> => {
  const isDemoRoute = requestUrl.pathname.startsWith(`${MISSION_REWARDS_DEMO_API_PATH}/`);
  if (isDemoRoute && !demoOnlyMode) {
    writeModeError(response, DEMO_ONLY_REVIEW_MODE, 404, '展示模式尚未啟用。');
    return;
  }
  if (isDemoRoute && requestUrl.pathname === `${MISSION_REWARDS_DEMO_API_PATH}/state` && request.method === 'GET') {
    if (!checkRequestBoundary(request, response, originState, false)) return;
    writeJson(response, 200, getRewardPayload(
      rewardRepository, children, primaryScope, persistence, DEMO_ONLY_REVIEW_MODE,
    ));
    return;
  }

  const statePath = demoOnlyMode
    ? `${MISSION_REWARDS_DEMO_API_PATH}/state`
    : `${MISSION_REWARDS_API_PATH}/state`;
  const submitPath = demoOnlyMode
    ? `${MISSION_REWARDS_DEMO_API_PATH}/submit`
    : `${MISSION_REWARDS_API_PATH}/submit`;
  const demoReviewPath = `${MISSION_REWARDS_DEMO_API_PATH}/review`;
  if (requestUrl.pathname === statePath && request.method === 'GET') {
    if (!checkRequestBoundary(request, response, originState, false)) return;
    const context = safeSessionFromRequest(request, auth);
    const scope = context === null ? primaryScope : householdScopes.get(context.householdId);
    if (scope === undefined) {
      writeModeError(response, 'local-parent-auth', 403, '這個家長 Session 沒有可用的家庭範圍。');
      return;
    }
    writeJson(response, 200, getRewardPayload(
      rewardRepository, children, scope, persistence,
      demoOnlyMode ? DEMO_ONLY_REVIEW_MODE : 'local-parent-auth',
    ));
    return;
  }

  if (requestUrl.pathname === submitPath && request.method === 'POST') {
    if (!checkRequestBoundary(request, response, originState, true)) return;
    const csrf = verifyWriteCsrf(request, auth);
    if (!csrf.ok) {
      writeModeError(response, demoOnlyMode ? DEMO_ONLY_REVIEW_MODE : 'local-parent-auth', 403, '要求驗證已失效，請重新整理頁面。');
      return;
    }
    try {
      const input = await readJsonBody(request);
      const scope = csrf.context === null
        ? primaryScope
        : householdScopes.get(csrf.context.householdId);
      if (scope === undefined) {
        writeModeError(response, 'local-parent-auth', 403, '這個家長 Session 沒有可用的家庭範圍。');
        return;
      }
      const child = isRecord(input) && isConfiguredChildId(input.childId, children)
        ? children.find(({ id }) => id === input.childId)
        : undefined;
      if (!isRecord(input) || child === undefined || child.householdId !== scope.householdId
        || typeof input.missionId !== 'string'
        || !DEFAULT_MISSION_REWARDS.some(({ id }) => id === input.missionId)) {
        writeModeError(response, demoOnlyMode ? DEMO_ONLY_REVIEW_MODE : 'local-parent-auth', 400, '請選擇目前家庭的孩子和預設生活任務。');
        return;
      }

      const before = rewardRepository.load(scope);
      if (before === null) throw new Error('The mission reward store is invalid.');
      const today = getFamilyLocalDate(new Date(), scope.familyTimeZone);
      const submittedState = rewardRepository.submit(scope, {
        childId: child.id,
        missionId: input.missionId,
        submittedAt: new Date(),
      });
      const changed = submittedState !== null && submittedState.submissions.length > before.submissions.length;
      const after = getRewardPayload(
        rewardRepository, children, scope, persistence,
        demoOnlyMode ? DEMO_ONLY_REVIEW_MODE : 'local-parent-auth',
      );
      const latest = after.rewardState.submissions
        .filter((submission) => submission.childId === child.id
          && submission.missionId === input.missionId
          && submission.localDate === today)
        .sort((left, right) => right.attempt - left.attempt)[0];
      if (!changed || latest === undefined || latest.status !== 'pending') {
        writeJson(response, 409, { ...after, error: '這項任務今天已送出或已核准。' });
        return;
      }
      writeJson(response, 200, after);
    } catch (error) {
      if (error instanceof MissionSqliteRepositoryError) {
        writeMissionStateUnavailable(response, demoOnlyMode ? DEMO_ONLY_REVIEW_MODE : 'local-parent-auth');
        return;
      }
      const statusCode = error instanceof Error && error.message === 'request-too-large' ? 413 : 400;
      writeJson(response, statusCode, {
        mode: demoOnlyMode ? DEMO_ONLY_REVIEW_MODE : 'local-parent-auth',
        error: error instanceof Error && error.message === 'json-required'
          ? '任務提交需要 JSON 格式。'
          : '無法讀取任務提交資料。',
      });
    }
    return;
  }

  if (requestUrl.pathname === demoReviewPath && request.method === 'POST') {
    if (!demoOnlyMode) {
      writeModeError(response, DEMO_ONLY_REVIEW_MODE, 404, '展示模式尚未啟用。');
      return;
    }
    if (!checkRequestBoundary(request, response, originState, true)) return;
    const csrf = verifyWriteCsrf(request, auth);
    if (!csrf.ok) {
      writeModeError(response, DEMO_ONLY_REVIEW_MODE, 403, '要求驗證已失效，請重新整理頁面。');
      return;
    }
    try {
      const input = await readJsonBody(request);
      if (!isRecord(input) || typeof input.submissionId !== 'string'
        || (input.decision !== 'approved' && input.decision !== 'needs_retry')) {
        writeModeError(response, DEMO_ONLY_REVIEW_MODE, 400, '確認資料格式不正確。');
        return;
      }

      const before = rewardRepository.load(primaryScope);
      if (before === null) throw new Error('The mission reward store is invalid.');
      const existing = before.submissions.find(({ id }) => id === input.submissionId);
      if (existing === undefined) {
        writeModeError(response, DEMO_ONLY_REVIEW_MODE, 404, '找不到這筆展示任務。');
        return;
      }
      if (existing.status !== 'pending') {
        const payload = getRewardPayload(
          rewardRepository, children, primaryScope, persistence, DEMO_ONLY_REVIEW_MODE,
        );
        if (existing.status === input.decision) {
          writeJson(response, 200, payload);
        } else {
          writeJson(response, 409, { ...payload, error: '這筆任務已經確認過。' });
        }
        return;
      }

      rewardRepository.review(primaryScope, {
        submissionId: input.submissionId,
        decision: input.decision,
        reviewedAt: new Date(),
        reviewerId: DEMO_REVIEWER_LABEL,
        reviewMode: DEMO_ONLY_REVIEW_MODE,
        ...(input.decision === 'needs_retry' ? { retryNote: '再試一次，慢慢來！' } : {}),
      });
      writeJson(response, 200, getRewardPayload(
        rewardRepository, children, primaryScope, persistence, DEMO_ONLY_REVIEW_MODE,
      ));
    } catch (error) {
      if (error instanceof MissionSqliteRepositoryError) {
        writeMissionStateUnavailable(response, DEMO_ONLY_REVIEW_MODE);
        return;
      }
      const statusCode = error instanceof Error && error.message === 'request-too-large' ? 413 : 400;
      writeJson(response, statusCode, {
        mode: DEMO_ONLY_REVIEW_MODE,
        error: error instanceof Error && error.message === 'json-required'
          ? '展示確認需要 JSON 格式。'
          : '無法讀取展示確認資料。',
      });
    }
    return;
  }

  writeModeError(response, demoOnlyMode ? DEMO_ONLY_REVIEW_MODE : 'local-parent-auth', 404, '找不到任務獎勵路徑。');
};

const handleParentAuthApi = async (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  requestUrl: URL,
  rewardRepository: MissionRewardRepository,
  children: readonly MissionServerChild[],
  householdScopes: ReadonlyMap<string, MissionRewardScope>,
  persistence: 'sqlite' | 'session-only',
  auth: ParentAuthService,
  originState: ExpectedOriginState,
  secureCookies: boolean,
  sessionNow: () => number,
): Promise<void> => {
  const path = requestUrl.pathname;
  const cookies = parseCookies(request.headers.cookie);
  const sessionToken = cookieValue(cookies, PARENT_SESSION_COOKIE_NAME);
  const csrfCookie = cookieValue(cookies, MISSION_CSRF_COOKIE_NAME);
  const csrfProofHeader = request.headers['x-csrf-token'];
  const csrfProof = typeof csrfProofHeader === 'string' ? csrfProofHeader : undefined;
  const secure = requestIsSecure(request, secureCookies);

  if (path === `${MISSION_PARENT_AUTH_API_PATH}/session` && request.method === 'GET') {
    if (!checkRequestBoundary(request, response, originState, false)) return;
    const context = auth.getSession(sessionToken);
    if (context !== null && sessionToken !== undefined) {
      const csrfToken = auth.getSessionCsrfToken(sessionToken);
      if (csrfToken !== null) {
        setCookies(response, [formatCookie(MISSION_CSRF_COOKIE_NAME, csrfToken, 30 * 60, secure)]);
        writeJson(response, 200, {
          configured: auth.configured,
          authenticated: true,
          parentId: context.parentId,
          expiresAt: context.expiresAt,
          csrfToken,
        });
        return;
      }
    }
    const csrfToken = auth.issueAnonymousCsrfToken();
    const setCookie = [formatCookie(MISSION_CSRF_COOKIE_NAME, csrfToken, 5 * 60, secure)];
    if (sessionToken !== undefined) setCookie.unshift(formatCookie(PARENT_SESSION_COOKIE_NAME, '', 0, secure));
    setCookies(response, setCookie);
    writeJson(response, 200, { configured: auth.configured, authenticated: false, csrfToken });
    return;
  }

  if (path === `${MISSION_PARENT_AUTH_API_PATH}/login` && request.method === 'POST') {
    if (!checkRequestBoundary(request, response, originState, true)) return;
    const currentContext = auth.getSession(sessionToken);
    const authenticatedCsrfValid = currentContext !== null && sessionToken !== undefined
      && auth.verifySessionCsrf(sessionToken, csrfCookie, csrfProof);
    const anonymousCsrfValid = sessionToken === undefined
      && auth.verifyAnonymousCsrf(csrfCookie, csrfProof, true);
    if (!authenticatedCsrfValid && !anonymousCsrfValid) {
      writeModeError(response, 'local-parent-auth', 403, '要求驗證已失效，請重新整理頁面。');
      return;
    }

    let input: unknown;
    try {
      input = await readJsonBody(request);
    } catch (error) {
      const csrfToken = anonymousCsrfValid ? auth.issueAnonymousCsrfToken() : undefined;
      if (csrfToken !== undefined) {
        setCookies(response, [formatCookie(MISSION_CSRF_COOKIE_NAME, csrfToken, 5 * 60, secure)]);
      }
      const statusCode = error instanceof Error && error.message === 'request-too-large' ? 413 : 400;
      writeJson(response, statusCode, { error: '無法讀取登入資料。', ...(csrfToken === undefined ? {} : { csrfToken }) });
      return;
    }
    if (!isRecord(input) || !isRecord(input.credentials)) {
      const csrfToken = anonymousCsrfValid ? auth.issueAnonymousCsrfToken() : undefined;
      if (csrfToken !== undefined) {
        setCookies(response, [formatCookie(MISSION_CSRF_COOKIE_NAME, csrfToken, 5 * 60, secure)]);
      }
      writeJson(response, 400, { error: '登入資料格式不正確。', ...(csrfToken === undefined ? {} : { csrfToken }) });
      return;
    }

    const result = await auth.login(input.credentials, request.socket.remoteAddress ?? 'unknown', sessionToken);
    if (!result.ok) {
      const csrfToken = anonymousCsrfValid ? auth.issueAnonymousCsrfToken() : undefined;
      if (csrfToken !== undefined) {
        setCookies(response, [formatCookie(MISSION_CSRF_COOKIE_NAME, csrfToken, 5 * 60, secure)]);
      }
      const statusCode = result.reason === 'invalid' ? 401 : result.reason === 'rate-limited' ? 429 : 503;
      const error = result.reason === 'invalid' ? '家長帳號或密碼不正確。'
        : result.reason === 'rate-limited' ? '登入暫時受到限制，請稍後再試。'
          : '家長驗證尚未設定，無法登入。';
      writeJson(response, statusCode, { error, ...(csrfToken === undefined ? {} : { csrfToken }) });
      return;
    }

    const currentTime = sessionNow();
    const sessionAge = Math.max(1, Math.ceil((Date.parse(result.context.expiresAt) - currentTime) / 1000));
    setCookies(response, [
      formatCookie(PARENT_SESSION_COOKIE_NAME, result.sessionToken, sessionAge, secure),
      formatCookie(MISSION_CSRF_COOKIE_NAME, result.csrfToken, sessionAge, secure),
    ]);
    writeJson(response, 200, {
      configured: true,
      authenticated: true,
      parentId: result.context.parentId,
      expiresAt: result.context.expiresAt,
      csrfToken: result.csrfToken,
    });
    return;
  }

  if (path === `${MISSION_PARENT_AUTH_API_PATH}/logout` && request.method === 'POST') {
    if (!checkRequestBoundary(request, response, originState, true)) return;
    const context = auth.getSession(sessionToken);
    if (context === null || sessionToken === undefined) {
      writeModeError(response, 'local-parent-auth', 401, '家長 Session 已失效，請重新登入。');
      return;
    }
    if (!auth.verifySessionCsrf(sessionToken, csrfCookie, csrfProof)) {
      writeModeError(response, 'local-parent-auth', 403, '要求驗證已失效，請重新整理頁面。');
      return;
    }
    auth.revokeSession(sessionToken);
    const nextCsrfToken = auth.issueAnonymousCsrfToken();
    setCookies(response, [
      formatCookie(PARENT_SESSION_COOKIE_NAME, '', 0, secure),
      formatCookie(MISSION_CSRF_COOKIE_NAME, nextCsrfToken, 5 * 60, secure),
    ]);
    writeJson(response, 200, { authenticated: false, csrfToken: nextCsrfToken });
    return;
  }

  if (path === `${MISSION_PARENT_AUTH_API_PATH}/review` && request.method === 'POST') {
    if (!checkRequestBoundary(request, response, originState, true)) return;
    if (!auth.configured) {
      writeModeError(response, 'local-parent-auth', 503, '家長驗證尚未設定，核准功能已關閉。');
      return;
    }
    const context = auth.getSession(sessionToken);
    if (context === null || sessionToken === undefined) {
      writeModeError(response, 'local-parent-auth', 401, '需要有效的家長 Session。');
      return;
    }
    if (!auth.verifySessionCsrf(sessionToken, csrfCookie, csrfProof)) {
      writeModeError(response, 'local-parent-auth', 403, '要求驗證已失效，請重新整理頁面。');
      return;
    }

    try {
      const input = await readJsonBody(request);
      if (!isRecord(input) || typeof input.submissionId !== 'string'
        || (input.decision !== 'approved' && input.decision !== 'needs_retry')) {
        writeModeError(response, 'local-parent-auth', 400, '確認資料格式不正確。');
        return;
      }
      const scope = householdScopes.get(context.householdId);
      if (scope === undefined) {
        writeModeError(response, 'local-parent-auth', 403, '這個家長 Session 沒有可用的家庭範圍。');
        return;
      }
      const state = rewardRepository.load(scope);
      if (state === null) throw new Error('The mission reward store is invalid.');
      const existing = state.submissions.find(({ id }) => id === input.submissionId);
      if (existing === undefined) {
        writeModeError(response, 'local-parent-auth', 404, '找不到這筆任務。');
        return;
      }
      const child = children.find(({ id }) => id === existing.childId);
      if (child === undefined || child.householdId !== context.householdId) {
        writeModeError(response, 'local-parent-auth', 403, '這筆任務不屬於目前家長的家庭。');
        return;
      }
      if (existing.status !== 'pending') {
        const payload = getRewardPayload(rewardRepository, children, scope, persistence, 'local-parent-auth');
        if (existing.status === input.decision) writeJson(response, 200, payload);
        else writeJson(response, 409, { ...payload, error: '這筆任務已經確認過。' });
        return;
      }

      rewardRepository.review(scope, {
        submissionId: existing.id,
        decision: input.decision,
        reviewedAt: new Date(),
        reviewerId: context.parentId,
        reviewMode: DEMO_ONLY_REVIEW_MODE,
        ...(input.decision === 'needs_retry' ? { retryNote: '再試一次，慢慢來！' } : {}),
      });
      writeJson(response, 200, getRewardPayload(
        rewardRepository, children, scope, persistence, 'local-parent-auth',
      ));
    } catch (error) {
      if (error instanceof MissionSqliteRepositoryError) {
        writeMissionStateUnavailable(response, 'local-parent-auth');
        return;
      }
      const statusCode = error instanceof Error && error.message === 'request-too-large' ? 413 : 400;
      writeModeError(response, 'local-parent-auth', statusCode, '無法讀取任務確認資料。');
    }
    return;
  }

  writeModeError(response, 'local-parent-auth', 404, '找不到家長驗證路徑。');
};

export const serveMissionPdfExport = async (
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> => {
  if (request.method !== 'POST') {
    writeText(response, 405, 'Method Not Allowed');
    return;
  }

  const contentType = request.headers['content-type'] ?? '';
  const isJsonRequest = /^application\/json(?:\s*;|$)/i.test(contentType);
  const isFormRequest = /^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(contentType);
  if (!isJsonRequest && !isFormRequest) {
    writeText(response, 415, 'Mission export requires a structured session state.');
    return;
  }

  try {
    const requestBody = await readRequestBody(request);
    const payloadText = isJsonRequest
      ? requestBody.toString('utf8')
      : new URLSearchParams(requestBody.toString('utf8')).get('missionState') ?? '';
    const payload: unknown = JSON.parse(payloadText);
    const state = parseMissionStatePayload(payload);
    if (state === null) {
      writeText(response, 400, 'Invalid Mission session state.');
      return;
    }
    writePdf(response, generateMissionChecklistPdf(state));
  } catch {
    writeText(response, 400, 'Invalid Mission session state.');
  }
};

const createMissionServerWithOrigin = (
  options: MissionServerOptions,
  originState: ExpectedOriginState,
): http.Server => {
  const defaultTimeZone = options.familyTimeZone ?? DEMO_FAMILY_TIME_ZONE;
  const householdId = options.householdId ?? DEFAULT_HOUSEHOLD_ID;
  const children = options.children ?? DEMO_CHILDREN;
  if (householdId.trim().length === 0 || children.length === 0
    || children.some(({ id, name, householdId: childHouseholdId }) =>
      id.trim().length === 0 || name.trim().length === 0 || childHouseholdId.trim().length === 0)
    || new Set(children.map(({ id }) => id)).size !== children.length) {
    throw new TypeError('Mission host must provide unique children and non-empty household identities.');
  }
  const householdScopes = configuredHouseholdScopes(
    options.households, children, householdId, defaultTimeZone,
  );
  const primaryScope = householdScopes.get(householdId);
  if (primaryScope === undefined) throw new TypeError('Mission host primary household is not configured.');
  const hasLocalParentConfig = options.localParentCredentialConfig !== undefined;
  const suppliedVerifier = options.parentAuth?.verifyCredentials;
  if (hasLocalParentConfig && suppliedVerifier !== undefined) {
    throw new TypeError('Configure either local parent credentials or a host verifier, not both.');
  }
  if (options.enableDemoOnlyMode === true && (hasLocalParentConfig || suppliedVerifier !== undefined)) {
    throw new TypeError('Demo-only mode cannot be combined with trusted parent authentication.');
  }
  const localVerifier = createLocalParentVerifier(options.localParentCredentialConfig);
  const trustedVerifier = localVerifier ?? suppliedVerifier;
  if (trustedVerifier !== undefined && options.databaseFilePath === undefined) {
    throw new TypeError('Trusted parent review requires an explicit databaseFilePath.');
  }
  if (options.databaseFilePath !== undefined && options.initialDemoRewardState !== undefined) {
    throw new TypeError('initialDemoRewardState is only supported by the session-only store.');
  }
  const scopedVerifier = trustedVerifier === undefined ? undefined : async (credentials: unknown): Promise<unknown> => {
    const identity = await trustedVerifier(credentials);
    return isRecord(identity) && typeof identity.householdId === 'string'
      && householdScopes.has(identity.householdId) ? identity : null;
  };
  const parentAuthOptions: CreateParentAuthOptions | undefined = scopedVerifier === undefined
    ? options.parentAuth
    : { ...options.parentAuth, verifyCredentials: scopedVerifier };
  const auth = new ParentAuthService(parentAuthOptions);
  const demoOnlyMode = options.enableDemoOnlyMode === true;
  const rewardRepository: MissionRewardRepository = options.databaseFilePath === undefined
    ? createMemoryMissionRewardRepository(options.initialDemoRewardState, primaryScope)
    : new SqliteMissionRewardRepository(options.databaseFilePath);
  const persistence = options.databaseFilePath === undefined ? 'session-only' : 'sqlite';
  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (requestUrl.pathname.startsWith(`${MISSION_REWARDS_DEMO_API_PATH}/`)
      || requestUrl.pathname.startsWith(`${MISSION_REWARDS_API_PATH}/`)) {
      const mode = demoOnlyMode ? DEMO_ONLY_REVIEW_MODE : 'local-parent-auth';
      void handleMissionRewardsApi(
        request, response, requestUrl, rewardRepository, children, householdScopes,
        primaryScope, persistence, auth, originState, demoOnlyMode,
      ).catch(() => {
        if (response.headersSent) response.destroy();
        else writeMissionStateUnavailable(response, mode);
      });
      return;
    }
    if (requestUrl.pathname.startsWith(`${MISSION_PARENT_AUTH_API_PATH}/`)) {
      void handleParentAuthApi(
        request, response, requestUrl, rewardRepository, children, householdScopes,
        persistence, auth, originState, options.secureCookies === true,
        options.parentAuth?.now ?? Date.now,
      ).catch(() => {
        if (response.headersSent) response.destroy();
        else writeMissionStateUnavailable(response, 'local-parent-auth');
      });
      return;
    }
    if (requestUrl.pathname === MISSION_EXPORT_PATH) {
      if (!checkRequestBoundary(request, response, originState, request.method !== 'GET')) return;
      void serveMissionPdfExport(request, response);
      return;
    }

    if (request.method !== 'GET') {
      writeText(response, 405, 'Method Not Allowed');
      return;
    }

    if (requestUrl.pathname === MISSION_PATH) {
      if (!checkRequestBoundary(request, response, originState, false)) return;
      const parentContext = safeSessionFromRequest(request, auth);
      const visibleHouseholdId = parentContext?.householdId ?? householdId;
      writeHtml(response, 200, renderMissionPage(undefined, {
        demoOnlyMode,
        parentAuthConfigured: auth.configured,
        persistenceMode: persistence,
        children: children
          .filter((child) => child.householdId === visibleHouseholdId)
          .map(({ id, name }) => ({ id, name })),
      }));
      return;
    }

    writeText(response, 404, 'Not Found');
  });
  server.once('close', () => rewardRepository.close());
  return server;
};

export const createMissionServer = (options: MissionServerOptions = {}): http.Server => {
  const originState: ExpectedOriginState = { value: null };
  const server = createMissionServerWithOrigin(options, originState);
  const originalListen = server.listen.bind(server) as (...args: unknown[]) => http.Server;
  server.listen = ((...args: unknown[]) => {
    const listenOptions = typeof args[0] === 'object' && args[0] !== null
      ? args[0] as { readonly host?: unknown }
      : undefined;
    const host = typeof listenOptions?.host === 'string'
      ? listenOptions.host
      : typeof args[1] === 'string' ? args[1] : undefined;
    if (host === undefined || !isLoopbackHost(host)) {
      throw new RangeError('Mission server only listens on a loopback host.');
    }
    server.once('listening', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') return;
      const authorityHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
      originState.value = new URL(`http://${authorityHost}:${address.port}`).origin;
    });
    return originalListen(...args);
  }) as typeof server.listen;
  return server;
};

export const startMissionServer = async (
  options: MissionServerOptions = {},
): Promise<StartedMissionServer> => {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  if (!isLoopbackHost(host)) {
    throw new RangeError('Mission server only listens on a loopback host.');
  }
  const originState: ExpectedOriginState = { value: null };
  const server = createMissionServerWithOrigin(options, originState);

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('Mission server did not expose a TCP address.');
  }

  const authorityHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const baseUrl = `http://${authorityHost}:${address.port}`;
  originState.value = new URL(baseUrl).origin;
  return { server, baseUrl };
};

const parsePort = (args: readonly string[]): number => {
  const portIndex = args.indexOf('--port');
  const value = portIndex >= 0 ? args[portIndex + 1] : undefined;
  const port = value === undefined ? 4173 : Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Expected --port to be an integer from 0 to 65535.');
  }
  return port;
};

const main = async (): Promise<void> => {
  const started = await startMissionServer({ port: parsePort(process.argv.slice(2)) });
  console.log(`Mission server listening at ${started.baseUrl}${MISSION_PATH}`);
  const shutdown = (): void => {
    started.server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
};

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
