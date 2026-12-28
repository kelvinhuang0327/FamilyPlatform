/** Sign-in page, sign-out, and cookies for the family login. */
import type * as http from 'node:http';
import { ANONYMOUS_CSRF_TTL_MS } from '@family-platform/domain/local-auth';
import type { FamilyIdentity, FamilyLogin } from './family-login.js';
import {
  RequestError,
  assertSameOriginForm,
  cookieValues,
  isTlsRequest,
  readForm,
  redirect,
  tokenMatches,
  writeHtml,
} from './http-helpers.js';
import type { InventoryShoppingAuditAction, InventoryShoppingRole } from './trusted-session.js';

const SURFACE_PATH = '/inventory-shopping';
export const FAMILY_LOGIN_PATH = `${SURFACE_PATH}/login`;
export const FAMILY_LOGOUT_PATH = `${SURFACE_PATH}/logout`;
export const FAMILY_SESSION_COOKIE = 'inventory_shopping_session';
export const FAMILY_LOGIN_CSRF_COOKIE = 'inventory_shopping_login_csrf';

export interface FamilyLoginAuditRecord {
  readonly at: number;
  /** Null when no configured member is involved; the typed text is never recorded. */
  readonly subjectId: string | null;
  readonly householdId: string | null;
  readonly role: InventoryShoppingRole | null;
  readonly action: 'session.login' | 'session.logout' | InventoryShoppingAuditAction;
  readonly outcome: 'allowed' | 'denied';
  readonly reason?: string;
  /** Member whose lockout was ended from the members command. */
  readonly targetMemberId?: string;
  readonly address: string;
}

const cookie = (
  request: http.IncomingMessage,
  name: string,
  value: string,
  path: string,
  maxAgeMs: number,
): string => `${name}=${value}; Path=${path}; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; SameSite=Strict${
  isTlsRequest(request) ? '; Secure' : ''}`;

/** Undefined when the cookie is missing or sent twice (a planted copy). */
const singleCookie = (request: http.IncomingMessage, name: string): string | undefined => {
  const values = cookieValues(request, name);
  return values.length === 1 ? values[0] : undefined;
};

export const familySessionToken = (request: http.IncomingMessage): string | undefined =>
  singleCookie(request, FAMILY_SESSION_COOKIE);

const renderLoginPage = (csrfToken: string, message: string, isError: boolean): string => `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>登入｜庫存與採購清單</title>
  <style>
    :root{font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#21302d;background:#f5f7f4}
    *{box-sizing:border-box}body{margin:0;padding:40px 18px}main{max-width:380px;margin:0 auto;background:#fff;border:1px solid #dce5de;border-radius:16px;padding:26px}
    h1{font-size:1.5rem;margin:0 0 6px}p{color:#66756f;margin:0 0 18px;line-height:1.5}form{display:grid;gap:15px}label{display:grid;gap:6px;font-weight:650;font-size:.9rem}
    input{width:100%;font:inherit;min-height:46px;padding:10px 12px;border:1px solid #c9d5cd;border-radius:9px}button{font:inherit;font-weight:650;min-height:46px;border:0;border-radius:9px;background:#176b55;color:#fff;cursor:pointer}
    button:focus-visible,input:focus-visible{outline:3px solid #edb24e;outline-offset:2px}.notice{border-radius:10px;padding:12px 14px;background:#e5f4ec;color:#14563f}.notice-error{background:#fff0ed;color:#912f28}
  </style>
</head>
<body>
  <main>
    <h1>登入</h1>
    <p>登入後就能使用家裡的庫存與採購清單。</p>
    ${message === '' ? '' : `<p class="notice${isError ? ' notice-error' : ''}" role="${isError ? 'alert' : 'status'}" data-testid="login-message">${message}</p>`}
    <form method="post" action="${FAMILY_LOGIN_PATH}" data-testid="login-form">
      <input type="hidden" name="csrfToken" value="${csrfToken}">
      <label>帳號<input name="memberId" maxlength="64" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
      <label>密碼<input name="password" type="password" maxlength="1024" autocomplete="current-password" required></label>
      <button type="submit">登入</button>
    </form>
  </main>
</body>
</html>`;

const LOGIN_FAILURES = {
  invalid_credentials: { statusCode: 401, message: '帳號或密碼不正確。' },
  rate_limited: { statusCode: 429, message: '登入失敗太多次，請 15 分鐘後再試。也可以請能修改清單的家人幫你解除。' },
  unavailable: { statusCode: 503, message: '目前無法登入，請通知管理這台電腦的家人檢查成員設定。' },
} as const;

export interface FamilyLoginRoutes {
  /** Answers the request when it is for a sign-in or sign-out path; false otherwise. */
  handle(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean>;
  /** Records a write that arrived without a valid session. */
  recordUnauthenticatedWrite(request: http.IncomingMessage, action: InventoryShoppingAuditAction): void;
  /** Sends someone without a valid session to the sign-in page and drops the dead cookie. */
  redirectToLogin(request: http.IncomingMessage, response: http.ServerResponse): void;
}

export const createFamilyLoginRoutes = (options: {
  readonly login: FamilyLogin;
  readonly audit: (record: FamilyLoginAuditRecord) => void;
  readonly now: () => number;
}): FamilyLoginRoutes => {
  const { login, audit, now } = options;

  const clearSessionCookie = (request: http.IncomingMessage): string =>
    cookie(request, FAMILY_SESSION_COOKIE, '', SURFACE_PATH, 0);

  const record = (
    request: http.IncomingMessage,
    action: FamilyLoginAuditRecord['action'],
    who: { readonly subjectId: string; readonly householdId: string; readonly role: InventoryShoppingRole } | undefined,
    reason?: string,
  ): void => audit({
    at: now(),
    subjectId: who?.subjectId ?? null,
    householdId: who?.householdId ?? null,
    role: who?.role ?? null,
    action,
    outcome: reason === undefined ? 'allowed' : 'denied',
    ...(reason === undefined ? {} : { reason }),
    address: request.socket.remoteAddress ?? 'unknown',
  });

  const showLogin = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    statusCode: number,
    message: string,
    isError: boolean,
  ): void => {
    const token = login.loginFormTokens.issue(now());
    writeHtml(response, statusCode, renderLoginPage(token, message, isError), {
      'set-cookie': [cookie(request, FAMILY_LOGIN_CSRF_COOKIE, token, FAMILY_LOGIN_PATH, ANONYMOUS_CSRF_TTL_MS)],
    });
  };

  const submitLogin = async (request: http.IncomingMessage, response: http.ServerResponse): Promise<void> => {
    let form: URLSearchParams;
    try {
      form = await readForm(request);
      assertSameOriginForm(request);
      if (!login.loginFormTokens.verify(
        singleCookie(request, FAMILY_LOGIN_CSRF_COOKIE), form.get('csrfToken') ?? undefined, now(), true,
      )) throw new RequestError(403, '登入頁已過期，請再輸入一次。');
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      if (error.statusCode === 403) record(request, 'session.login', undefined, 'csrf');
      showLogin(request, response, error.statusCode, error.message, true);
      return;
    }

    const result = await login.login(
      form.get('memberId') ?? '',
      form.get('password') ?? '',
      request.socket.remoteAddress ?? 'unknown',
      familySessionToken(request),
    );
    const who = result.member === undefined
      ? undefined
      : { subjectId: result.member.memberId, householdId: result.member.householdId, role: result.member.role };
    if (!result.ok) {
      record(request, 'session.login', who, result.reason);
      const failure = LOGIN_FAILURES[result.reason];
      showLogin(request, response, failure.statusCode, failure.message, true);
      return;
    }
    record(request, 'session.login', who);
    redirect(response, SURFACE_PATH, {
      'set-cookie': [
        cookie(request, FAMILY_SESSION_COOKIE, result.sessionToken, SURFACE_PATH, login.sessionTtlMs),
        cookie(request, FAMILY_LOGIN_CSRF_COOKIE, '', FAMILY_LOGIN_PATH, 0),
      ],
    });
  };

  const submitLogout = async (request: http.IncomingMessage, response: http.ServerResponse): Promise<void> => {
    const token = familySessionToken(request);
    let identity: FamilyIdentity | undefined;
    try {
      const form = await readForm(request);
      identity = login.authenticate(token);
      if (identity !== undefined) {
        assertSameOriginForm(request);
        if (!tokenMatches(identity.csrfToken, form.get('csrfToken') ?? undefined)) {
          throw new RequestError(403, '頁面已過期，請重新整理後再登出。');
        }
      }
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      if (error.statusCode === 403) record(request, 'session.logout', identity?.session, 'csrf');
      writeHtml(response, error.statusCode, `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>無法登出</title><p>${error.message}</p><a href="${SURFACE_PATH}">回到庫存與採購</a></html>`);
      return;
    }
    if (identity !== undefined) {
      login.logout(token);
      record(request, 'session.logout', identity.session);
    }
    redirect(response, `${FAMILY_LOGIN_PATH}?signed-out=1`, { 'set-cookie': [clearSessionCookie(request)] });
  };

  return {
    async handle(request, response, url) {
      if (url.pathname === FAMILY_LOGIN_PATH && request.method === 'GET') {
        if (login.authenticate(familySessionToken(request)) !== undefined) {
          redirect(response, SURFACE_PATH);
        } else {
          showLogin(request, response, 200, url.searchParams.has('signed-out') ? '已登出。' : '', false);
        }
        return true;
      }
      if (url.pathname === FAMILY_LOGIN_PATH && request.method === 'POST') {
        await submitLogin(request, response);
        return true;
      }
      if (url.pathname === FAMILY_LOGOUT_PATH && request.method === 'POST') {
        await submitLogout(request, response);
        return true;
      }
      return false;
    },
    recordUnauthenticatedWrite: (request, action) => record(request, action, undefined, 'no_session'),
    redirectToLogin(request, response) {
      const hasCookie = cookieValues(request, FAMILY_SESSION_COOKIE).length > 0;
      redirect(response, FAMILY_LOGIN_PATH, hasCookie ? { 'set-cookie': [clearSessionCookie(request)] } : {});
    },
  };
};
