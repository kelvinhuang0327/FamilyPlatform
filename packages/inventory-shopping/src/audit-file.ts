/**
 * Appends audit records as JSON lines to a private local file, and starts a
 * new file when the current one is full.
 *
 * A full file gets a new name in one rename (`audit.jsonl.000001-3fa9c1`; the
 * highest number is the newest) and is never written over, so stopping at any
 * point loses nothing. Only the oldest files beyond the limit are deleted.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, readdirSync,
  renameSync, rmSync, writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { FamilyLoginConfigError, isMissing } from './family-members.js';

/** Client-supplied text is capped so one request cannot bloat the log. */
const MAX_TEXT_LENGTH = 200;
/** About 40,000 records per file. */
export const DEFAULT_AUDIT_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Full files kept beside the current one; together at most about 60 MB. */
export const DEFAULT_AUDIT_KEPT_FILES = 5;

const NEWLINE = 0x0a;

export interface AuditFileLimits {
  /** The current file never grows past this, unless one record alone is larger. */
  readonly maxFileBytes?: number;
  /** How many full files to keep besides the current one. */
  readonly keptFiles?: number;
}

export interface AuditFile {
  append(record: Readonly<Record<string, unknown>> & { readonly at: number }): void;
  close(): void;
}

/** Full files of this log, oldest first. Files somebody else named are never included. */
export const listFullAuditFiles = (filePath: string): readonly string[] => {
  const prefix = `${basename(filePath)}.`;
  const sequence = (name: string): number => Number(name.slice(prefix.length).split('-', 1)[0]);
  return readdirSync(dirname(filePath))
    .filter(name => name.startsWith(prefix) && /^\d{6,}-[0-9a-f]{6}$/.test(name.slice(prefix.length)))
    .sort((left, right) => sequence(left) - sequence(right) || (left < right ? -1 : 1))
    .map(name => join(dirname(filePath), name));
};

const nextFullFilePath = (filePath: string): string => {
  const newest = listFullAuditFiles(filePath).at(-1);
  const sequence = newest === undefined ? 1 : Number(newest.slice(filePath.length + 1).split('-', 1)[0]) + 1;
  // The random part keeps two servers sharing one log from choosing the same name.
  return `${filePath}.${String(sequence).padStart(6, '0')}-${randomBytes(3).toString('hex')}`;
};

const openForAppend = (filePath: string): number => {
  const descriptor = openSync(
    filePath,
    constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    if (!fstatSync(descriptor).isFile()) throw new Error('not a regular file');
    fchmodSync(descriptor, 0o600);
    return descriptor;
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
};

/** True when a crash or a full disk cut the last record short. */
const endsMidLine = (descriptor: number): boolean => {
  const { size } = fstatSync(descriptor);
  if (size === 0) return false;
  const last = Buffer.alloc(1);
  return readSync(descriptor, last, 0, 1, size - 1) === 1 && last[0] !== NEWLINE;
};

export const openAuditFile = (filePath: string, limits: AuditFileLimits = {}): AuditFile => {
  const maxFileBytes = limits.maxFileBytes ?? DEFAULT_AUDIT_MAX_FILE_BYTES;
  const keptFiles = limits.keptFiles ?? DEFAULT_AUDIT_KEPT_FILES;
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 || !Number.isSafeInteger(keptFiles) || keptFiles < 1) {
    throw new RangeError('Audit file limits must be positive whole numbers.');
  }
  let descriptor: number;
  try {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    descriptor = openForAppend(filePath);
  } catch {
    throw new FamilyLoginConfigError(`無法寫入操作紀錄檔：${filePath}。它必須是目前使用者的一般檔案，不可以是符號連結。`);
  }

  const deleteOldest = (): void => {
    for (const oldest of listFullAuditFiles(filePath).slice(0, -keptFiles)) rmSync(oldest, { force: true });
  };
  try {
    // The last run may have stopped before this, or kept more files.
    deleteOldest();
  } catch {
    // Not worth refusing to start; the next new file tries again.
  }

  const switchToCurrentFile = (): void => {
    const next = openForAppend(filePath);
    closeSync(descriptor);
    descriptor = next;
  };

  const makeRoomFor = (bytes: number): void => {
    const open = fstatSync(descriptor);
    const current = lstatSync(filePath, { throwIfNoEntry: false });
    // Another server started a new file, or an earlier attempt stopped after the rename.
    if (current === undefined || current.ino !== open.ino || current.dev !== open.dev) switchToCurrentFile();
    const { size } = fstatSync(descriptor);
    if (size === 0 || size + bytes <= maxFileBytes) return;
    fsyncSync(descriptor);
    try {
      renameSync(filePath, nextFullFilePath(filePath));
    } catch (error) {
      // Gone already: another server renamed it a moment ago.
      if (!isMissing(error)) throw error;
    }
    switchToCurrentFile();
    deleteOldest();
  };

  let rotationFailed = false;
  return {
    append: record => {
      const line = JSON.stringify({ ...record, at: new Date(record.at).toISOString() }, (_key, value: unknown) =>
        typeof value === 'string' ? value.slice(0, MAX_TEXT_LENGTH) : value);
      const bytes = Buffer.from(`${line}\n`, 'utf8');
      try {
        makeRoomFor(bytes.length);
        rotationFailed = false;
      } catch {
        // The open file still takes records; the next one tries again.
        if (!rotationFailed) console.error('操作紀錄檔無法換新檔，先繼續寫在原檔。請檢查磁碟空間和資料夾權限。');
        rotationFailed = true;
      }
      const pending = endsMidLine(descriptor) ? Buffer.concat([Buffer.from([NEWLINE]), bytes]) : bytes;
      for (let written = 0; written < pending.length;) written += writeSync(descriptor, pending, written);
    },
    close: () => closeSync(descriptor),
  };
};
