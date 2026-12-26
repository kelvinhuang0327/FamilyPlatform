/**
 * Lets the members command see and end lockouts, which exist only in the
 * running server's memory.
 *
 * The server listens on a random loopback port and writes the port and a
 * one-run token to a 0600 file beside the members file. Being able to read
 * that file is the permission: whoever can already edits the members file.
 */
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { isOpaqueToken, isPlainRecord, newOpaqueToken } from '@family-platform/domain/local-auth';
import type { FamilyLogin, MemberUnlockResult } from './family-login.js';
import type { FamilyLoginAuditRecord } from './family-login-routes.js';
import { FamilyLoginConfigError, isMissing } from './family-members.js';
import { tokenMatches, writeJson } from './http-helpers.js';

const LOOPBACK = '127.0.0.1';
const REQUEST_TIMEOUT_MS = 5_000;
/** Stands in for a device address in audit records of the members command. */
export const MEMBERS_COMMAND_ADDRESS = 'members-command';

export const lockoutControlFilePath = (membersFilePath: string): string => `${membersFilePath}.control.json`;

export interface LockoutSummary {
  readonly memberId: string;
  readonly remainingMs: number;
}

export type UnlockAnswer = 'unlocked' | (MemberUnlockResult & { readonly ok: false })['reason'];

interface Endpoint {
  readonly port: number;
  readonly token: string;
}

const readEndpoint = (filePath: string): Endpoint | undefined => {
  let descriptor: number;
  try {
    descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || (info.mode & 0o077) !== 0
      || (process.getuid !== undefined && info.uid !== process.getuid())) return undefined;
    const value: unknown = JSON.parse(readFileSync(descriptor, 'utf8'));
    return isPlainRecord(value) && Number.isInteger(value.port) && typeof value.token === 'string' && isOpaqueToken(value.token)
      ? { port: value.port as number, token: value.token }
      : undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(descriptor);
  }
};

export interface LockoutControl {
  close(): Promise<void>;
}

export const startLockoutControl = async ({ membersFilePath, login, audit, now }: {
  readonly membersFilePath: string;
  readonly login: FamilyLogin;
  readonly audit: (record: FamilyLoginAuditRecord) => void;
  readonly now: () => number;
}): Promise<LockoutControl> => {
  const token = newOpaqueToken();
  const answer = async (request: http.IncomingMessage, response: http.ServerResponse): Promise<void> => {
    if (!tokenMatches(`Bearer ${token}`, request.headers.authorization)) {
      writeJson(response, 403, { error: 'forbidden' });
      return;
    }
    if (request.method === 'GET' && request.url === '/lockouts') {
      const lockouts: LockoutSummary[] = login.lockouts()
        .map(({ member, blockedUntil }) => ({ memberId: member.memberId, remainingMs: blockedUntil - now() }));
      writeJson(response, 200, { lockouts });
      return;
    }
    const memberId = request.method === 'POST' ? /^\/unlock\/([a-z0-9._-]+)$/.exec(request.url ?? '')?.[1] : undefined;
    if (memberId === undefined) {
      writeJson(response, 404, { error: 'not_found' });
      return;
    }
    const result = await login.unlock(memberId);
    audit({
      at: now(),
      subjectId: null,
      householdId: result.member?.householdId ?? null,
      role: null,
      action: 'member.unlock',
      outcome: result.ok ? 'allowed' : 'denied',
      ...(result.ok ? {} : { reason: result.reason }),
      ...(result.member === undefined ? {} : { targetMemberId: result.member.memberId }),
      address: MEMBERS_COMMAND_ADDRESS,
    });
    const outcome: UnlockAnswer = result.ok ? 'unlocked' : result.reason;
    writeJson(response, 200, { outcome });
  };
  const server = http.createServer((request, response) => {
    answer(request, response).catch(() => writeJson(response, 500, { error: 'failed' }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const stopListening = (): Promise<void> => new Promise(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

  const filePath = lockoutControlFilePath(membersFilePath);
  const temporaryPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const endpoint: Endpoint = { port: (server.address() as AddressInfo).port, token };
    writeFileSync(temporaryPath, `${JSON.stringify(endpoint)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temporaryPath, filePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    await stopListening();
    throw error;
  }
  return {
    close: async () => {
      // A second server on the same members file may have taken over the file.
      if (readEndpoint(filePath)?.token === token) rmSync(filePath, { force: true });
      await stopListening();
    },
  };
};

const notRunning = (): FamilyLoginConfigError =>
  new FamilyLoginConfigError('連不到使用這個成員設定檔的伺服器。鎖定只存在執行中的伺服器裡，伺服器沒開就沒有帳號被鎖。');

const ask = async (membersFilePath: string, method: 'GET' | 'POST', path: string): Promise<Record<string, unknown>> => {
  const endpoint = readEndpoint(lockoutControlFilePath(membersFilePath));
  if (endpoint === undefined) throw notRunning();
  try {
    const { statusCode, text } = await new Promise<{ statusCode: number; text: string }>((resolve, reject) => {
      const request = http.request({
        host: LOOPBACK,
        port: endpoint.port,
        method,
        path,
        agent: false,
        headers: { authorization: `Bearer ${endpoint.token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }, response => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () => resolve({
          statusCode: response.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'),
        }));
      });
      request.once('error', reject);
      request.end();
    });
    const body: unknown = JSON.parse(text);
    if (statusCode === 200 && isPlainRecord(body)) return body;
  } catch {
    // Left over from a server that was killed: nothing answers, or something else does.
  }
  throw notRunning();
};

export const requestLockouts = async (membersFilePath: string): Promise<readonly LockoutSummary[]> =>
  (await ask(membersFilePath, 'GET', '/lockouts')).lockouts as readonly LockoutSummary[];

export const requestUnlock = async (membersFilePath: string, memberId: string): Promise<UnlockAnswer> =>
  (await ask(membersFilePath, 'POST', `/unlock/${memberId}`)).outcome as UnlockAnswer;
