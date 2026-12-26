/**
 * Family members who may sign in to /inventory-shopping.
 *
 * The members file is private operator configuration: it holds scrypt
 * hashes, so it must be a regular file with permissions exactly 0600 that
 * belongs to the user running the server. Every reader fails closed on
 * anything else.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import {
  createPasswordHash,
  hasExactKeys,
  isPassword,
  isPlainRecord,
  parsePasswordHashRecord,
  type PasswordHashRecord,
} from '@family-platform/domain/local-auth';
import type { InventoryShoppingRole } from './trusted-session.js';

const MEMBERS_SCHEMA = 'inventory-shopping-members';
const MEMBERS_VERSION = 1;
const MAX_MEMBERS_FILE_BYTES = 256 * 1024;
export const MIN_MEMBER_PASSWORD_LENGTH = 8;

export interface FamilyMember {
  /** What the member types to sign in, and the subject id in audit records. */
  readonly memberId: string;
  readonly displayName: string;
  readonly householdId: string;
  readonly role: InventoryShoppingRole;
  readonly active: boolean;
  readonly passwordHash: PasswordHashRecord;
}

/** An operator-facing problem; its message never contains file contents. */
export class FamilyLoginConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FamilyLoginConfigError';
  }
}

export const isMemberId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(value);

/** Phones like to capitalise the first letter and add a trailing space. */
export const normalizeMemberId = (value: string): string => value.trim().toLowerCase();

/** The same characters typed on a Mac and on a phone may be encoded differently. */
export const normalizePassword = (value: string): string => value.normalize('NFC');

export const isMemberLabel = (value: unknown): value is string =>
  typeof value === 'string'
  && value.trim() === value
  && value.length > 0
  && value.length <= 100
  && !/\p{Cc}/u.test(value);

const isFamilyMember = (value: unknown): value is FamilyMember =>
  isPlainRecord(value)
  && hasExactKeys(value, ['memberId', 'displayName', 'householdId', 'role', 'active', 'passwordHash'])
  && isMemberId(value.memberId)
  && isMemberLabel(value.displayName)
  && isMemberLabel(value.householdId)
  && (value.role === 'viewer' || value.role === 'editor')
  && typeof value.active === 'boolean'
  && parsePasswordHashRecord(value.passwordHash) !== null;

export const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

const readPrivateFile = (filePath: string): string => {
  let descriptor: number;
  try {
    // Checks run on the opened descriptor, so the file cannot be swapped in between.
    descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    throw new FamilyLoginConfigError(isMissing(error)
      ? `找不到成員設定檔：${filePath}。請先用 members 指令新增成員。`
      : `無法開啟成員設定檔：${filePath}（不可以是符號連結，而且要由目前的使用者擁有）。`);
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > MAX_MEMBERS_FILE_BYTES) {
      throw new FamilyLoginConfigError(`成員設定檔不是一般檔案，或檔案太大：${filePath}。`);
    }
    if (process.getuid !== undefined && info.uid !== process.getuid()) {
      throw new FamilyLoginConfigError(`成員設定檔不是目前使用者的檔案：${filePath}。`);
    }
    const mode = info.mode & 0o777;
    if (mode !== 0o600) {
      throw new FamilyLoginConfigError(
        `成員設定檔的權限是 0${mode.toString(8).padStart(3, '0')}，必須是 0600。請執行：chmod 600 '${filePath}'`,
      );
    }
    return readFileSync(descriptor, 'utf8');
  } finally {
    closeSync(descriptor);
  }
};

export const readFamilyMembers = (filePath: string): readonly FamilyMember[] => {
  const text = readPrivateFile(filePath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new FamilyLoginConfigError(`成員設定檔不是有效的 JSON：${filePath}。`);
  }
  if (!isPlainRecord(parsed)
    || !hasExactKeys(parsed, ['schema', 'version', 'members'])
    || parsed.schema !== MEMBERS_SCHEMA
    || parsed.version !== MEMBERS_VERSION
    || !Array.isArray(parsed.members)
    || !parsed.members.every(isFamilyMember)
    || new Set(parsed.members.map(member => member.memberId)).size !== parsed.members.length) {
    throw new FamilyLoginConfigError(`成員設定檔的格式不正確：${filePath}。請用 members 指令修改，不要手動改欄位名稱。`);
  }
  return parsed.members;
};

/** Replaces the file in one rename, so a running server never reads half a file. */
const writeFamilyMembers = (filePath: string, members: readonly FamilyMember[]): void => {
  const temporaryPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const descriptor = openSync(temporaryPath, 'wx', 0o600);
    try {
      writeFileSync(descriptor, `${JSON.stringify({ schema: MEMBERS_SCHEMA, version: MEMBERS_VERSION, members }, null, 2)}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporaryPath, filePath);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
};

export const createMemberPasswordHash = async (password: string): Promise<PasswordHashRecord> => {
  const normalized = normalizePassword(password);
  if (!isPassword(normalized) || [...normalized].length < MIN_MEMBER_PASSWORD_LENGTH) {
    throw new FamilyLoginConfigError(`密碼至少要 ${MIN_MEMBER_PASSWORD_LENGTH} 個字，而且不能太長或全是空白。沒有寫入任何變更。`);
  }
  return createPasswordHash(normalized);
};

const findMember = (members: readonly FamilyMember[], memberId: string): FamilyMember => {
  const member = members.find(candidate => candidate.memberId === memberId);
  if (member === undefined) throw new FamilyLoginConfigError('沒有這個帳號。可以用 list 查看所有成員。');
  return member;
};

export const assertMemberExists = (filePath: string, memberId: string): FamilyMember =>
  findMember(readFamilyMembers(filePath), memberId);

/** Members already in the file, or none when the file has not been created yet. */
export const readFamilyMembersOrEmpty = (filePath: string): readonly FamilyMember[] => {
  if (lstatSync(filePath, { throwIfNoEntry: false }) === undefined) return [];
  return readFamilyMembers(filePath);
};

export const addFamilyMember = (filePath: string, member: FamilyMember): void => {
  if (!isFamilyMember(member)) throw new FamilyLoginConfigError('成員資料不完整，沒有寫入任何變更。');
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const members = readFamilyMembersOrEmpty(filePath);
  if (members.some(existing => existing.memberId === member.memberId)) {
    throw new FamilyLoginConfigError('這個帳號已經存在，沒有寫入任何變更。');
  }
  writeFamilyMembers(filePath, [...members, member]);
};

export const updateFamilyMember = (
  filePath: string,
  memberId: string,
  change: Partial<Pick<FamilyMember, 'active' | 'passwordHash'>>,
): void => {
  const members = readFamilyMembers(filePath);
  findMember(members, memberId);
  writeFamilyMembers(filePath, members.map(member =>
    member.memberId === memberId ? { ...member, ...change } : member));
};
