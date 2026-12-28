/** Command-line options, TLS files, and the rule for leaving loopback. */
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import type { Server } from 'node:net';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { SecureContextOptions } from 'node:tls';
import { DEFAULT_AUDIT_KEPT_FILES, DEFAULT_AUDIT_MAX_FILE_BYTES, type AuditFileLimits } from './audit-file.js';
import { FamilyLoginConfigError } from './family-members.js';

const DEFAULT_PORT = 4174;
const MEBIBYTE = 1024 * 1024;
const MAX_AUDIT_FILE_MB = 1024;
const MAX_AUDIT_KEPT_FILES = 100;
const DEFAULT_AUDIT_LOG_FILE_PATH = fileURLToPath(
  new URL('../../../.runtime/inventory-shopping/audit.jsonl', import.meta.url),
);

export const LAUNCH_USAGE = [
  '用法：',
  '  npm run demo:inventory-shopping',
  '    本機示範：只有這台電腦能連，不用登入。',
  '  npm run serve:inventory-shopping -- [選項]',
  '    --members-file <路徑>  家庭成員設定檔（權限 0600），設定後就要登入',
  '    --host <位址>          預設 127.0.0.1；給手機連要用 0.0.0.0',
  '    --port <號碼>          預設 4174',
  '    --tls-cert <路徑>      TLS 憑證（PEM）',
  '    --tls-key <路徑>       TLS 私鑰（PEM，權限 0600）',
  '    --audit-log <路徑>     操作紀錄檔，預設 .runtime/inventory-shopping/audit.jsonl',
  `    --audit-max-mb <大小>  紀錄檔寫到這個大小就換新檔，預設 ${DEFAULT_AUDIT_MAX_FILE_BYTES / MEBIBYTE}（1 到 ${MAX_AUDIT_FILE_MB}）`,
  `    --audit-keep <份數>    保留幾份寫滿的紀錄檔，預設 ${DEFAULT_AUDIT_KEPT_FILES}（1 到 ${MAX_AUDIT_KEPT_FILES}）`,
].join('\n');

export interface TlsFiles {
  readonly certFilePath: string;
  readonly keyFilePath: string;
}

export interface LaunchOptions {
  readonly host?: string;
  readonly port: number;
  readonly tls?: TlsFiles;
  readonly familyLogin?: {
    readonly membersFilePath: string;
    readonly auditLogFilePath: string;
    readonly auditLogLimits?: AuditFileLimits;
  };
}

/** npm runs workspace scripts inside the package; paths are relative to where the person typed. */
export const resolveUserPath = (path: string): string =>
  resolve(process.env.INIT_CWD ?? process.cwd(), path);

const OPTION_NAMES = ['port', 'host', 'members-file', 'tls-cert', 'tls-key', 'audit-log', 'audit-max-mb', 'audit-keep'] as const;

const wholeNumber = (option: string, value: string, max: number): number => {
  const parsed = /^\d+$/.test(value) ? Number(value) : 0;
  if (parsed < 1 || parsed > max) throw new FamilyLoginConfigError(`${option} 必須是 1 到 ${max} 的整數。`);
  return parsed;
};

export const parseLaunchOptions = (args: readonly string[]): LaunchOptions => {
  let values: Partial<Record<typeof OPTION_NAMES[number], string>>;
  try {
    // Strict: a mistyped option must not silently start the server without login.
    ({ values } = parseArgs({
      args: [...args],
      options: Object.fromEntries(OPTION_NAMES.map(name => [name, { type: 'string' as const }])),
    }));
  } catch {
    throw new FamilyLoginConfigError(`啟動選項不正確。\n${LAUNCH_USAGE}`);
  }
  if (Object.values(values).some(value => value.trim() === '')) {
    throw new FamilyLoginConfigError(`啟動選項不可以是空白。\n${LAUNCH_USAGE}`);
  }
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Expected --port to be an integer from 0 to 65535.');
  }
  const { host, 'members-file': membersFile, 'tls-cert': cert, 'tls-key': key, 'audit-log': auditLog } = values;
  const { 'audit-max-mb': auditMaxMb, 'audit-keep': auditKeep } = values;
  if ((cert === undefined) !== (key === undefined)) {
    throw new FamilyLoginConfigError('--tls-cert 和 --tls-key 必須一起指定。');
  }
  if (membersFile === undefined) {
    const stray = (['audit-log', 'audit-max-mb', 'audit-keep'] as const).find(name => values[name] !== undefined);
    if (stray !== undefined) throw new FamilyLoginConfigError(`--${stray} 要和 --members-file 一起使用。`);
  }
  const auditLogLimits: AuditFileLimits = {
    ...(auditMaxMb === undefined ? {} : { maxFileBytes: wholeNumber('--audit-max-mb', auditMaxMb, MAX_AUDIT_FILE_MB) * MEBIBYTE }),
    ...(auditKeep === undefined ? {} : { keptFiles: wholeNumber('--audit-keep', auditKeep, MAX_AUDIT_KEPT_FILES) }),
  };
  return {
    port,
    ...(host === undefined ? {} : { host }),
    ...(cert === undefined || key === undefined
      ? {}
      : { tls: { certFilePath: resolveUserPath(cert), keyFilePath: resolveUserPath(key) } }),
    ...(membersFile === undefined ? {} : {
      familyLogin: {
        membersFilePath: resolveUserPath(membersFile),
        auditLogFilePath: auditLog === undefined ? DEFAULT_AUDIT_LOG_FILE_PATH : resolveUserPath(auditLog),
        ...(Object.keys(auditLogLimits).length === 0 ? {} : { auditLogLimits }),
      },
    }),
  };
};

const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);

/** Other devices may only reach the server when people sign in over an encrypted connection. */
export const assertSafeBinding = (
  host: string,
  { hasSessionSource, hasTls }: { readonly hasSessionSource: boolean; readonly hasTls: boolean },
): void => {
  if (isLoopbackHost(host)) return;
  const missing = [
    ...(hasSessionSource ? [] : ['家庭成員設定（--members-file）']),
    ...(hasTls ? [] : ['TLS 憑證和私鑰（--tls-cert、--tls-key）']),
  ];
  if (missing.length > 0) {
    throw new FamilyLoginConfigError(`拒絕啟動：綁定 ${host} 會讓其他裝置連進來，還缺少：${missing.join('、')}。`);
  }
};

const readTlsFile = (filePath: string, label: string, isPrivate: boolean): Buffer => {
  let descriptor: number;
  try {
    descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    throw new FamilyLoginConfigError(`無法讀取 TLS ${label}：${filePath}。`);
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile()) throw new FamilyLoginConfigError(`TLS ${label}不是一般檔案：${filePath}。`);
    if (isPrivate && (info.mode & 0o077) !== 0) {
      throw new FamilyLoginConfigError(`其他使用者讀得到 TLS ${label}。請執行：chmod 600 '${filePath}'`);
    }
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
};

export const readTlsFiles = ({ certFilePath, keyFilePath }: TlsFiles): SecureContextOptions => {
  const cert = readTlsFile(certFilePath, '憑證', false);
  const key = readTlsFile(keyFilePath, '私鑰', true);
  let matches: boolean;
  try {
    matches = new X509Certificate(cert).checkPrivateKey(createPrivateKey(key));
  } catch {
    throw new FamilyLoginConfigError('TLS 憑證或私鑰不是有效的 PEM 檔（私鑰不可以有密碼）。');
  }
  if (!matches) throw new FamilyLoginConfigError('TLS 憑證和私鑰不是同一組。');
  return { cert, key, minVersion: 'TLSv1.2' };
};

const hostForUrl = (host: string): string => host.includes(':') ? `[${host}]` : host;

export const baseUrlFor = (host: string, port: number, tls: boolean): string =>
  `${tls ? 'https' : 'http'}://${hostForUrl(host)}:${port}`;

/** Addresses a phone on the same network can try; the certificate must cover the one used. */
export const phoneUrls = (server: Server): readonly string[] => {
  const bound = server.address();
  if (bound === null || typeof bound === 'string' || (bound.address !== '0.0.0.0' && bound.address !== '::')) return [];
  return Object.values(networkInterfaces())
    .flatMap(addresses => addresses ?? [])
    .filter(address => address.family === 'IPv4' && !address.internal)
    .map(address => baseUrlFor(address.address, bound.port, true));
};
