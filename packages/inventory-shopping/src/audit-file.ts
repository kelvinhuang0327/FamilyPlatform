/** Appends audit records as JSON lines to a private local file. */
import { closeSync, constants, fchmodSync, fstatSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { FamilyLoginConfigError } from './family-members.js';

/** Client-supplied text is capped so one request cannot bloat the log. */
const MAX_TEXT_LENGTH = 200;

export interface AuditFile {
  append(record: Readonly<Record<string, unknown>> & { readonly at: number }): void;
  close(): void;
}

export const openAuditFile = (filePath: string): AuditFile => {
  let descriptor: number;
  try {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    descriptor = openSync(
      filePath,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o600,
    );
  } catch {
    throw new FamilyLoginConfigError(`無法寫入操作紀錄檔：${filePath}。`);
  }
  try {
    if (!fstatSync(descriptor).isFile()) throw new Error('not a regular file');
    fchmodSync(descriptor, 0o600);
  } catch {
    closeSync(descriptor);
    throw new FamilyLoginConfigError(`操作紀錄檔必須是目前使用者的一般檔案：${filePath}。`);
  }
  return {
    append: record => {
      const line = JSON.stringify({ ...record, at: new Date(record.at).toISOString() }, (_key, value: unknown) =>
        typeof value === 'string' ? value.slice(0, MAX_TEXT_LENGTH) : value);
      writeSync(descriptor, `${line}\n`);
    },
    close: () => closeSync(descriptor),
  };
};
