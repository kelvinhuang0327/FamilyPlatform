import { pathToFileURL } from 'node:url';
import {
  FamilyLoginConfigError,
  MIN_MEMBER_PASSWORD_LENGTH,
  addFamilyMember,
  assertMemberExists,
  createMemberPasswordHash,
  isMemberId,
  isMemberLabel,
  normalizeMemberId,
  readFamilyMembers,
  readFamilyMembersOrEmpty,
  updateFamilyMember,
} from './family-members.js';
import { formatLockoutRemaining } from './family-login.js';
import { resolveUserPath } from './launch-options.js';
import { requestLockouts, requestUnlock } from './lockout-control.js';
import { createProcessTerminal, type Terminal } from './terminal.js';

const DEFAULT_HOUSEHOLD_ID = 'local-household';

const USAGE = [
  '用法：npm run members:inventory-shopping -- <指令> --members-file <路徑>',
  '  add                     新增成員（逐項詢問）',
  '  reset-password <帳號>   重設密碼，舊的登入立即失效',
  '  disable <帳號>          停用成員，已登入的裝置立即失效',
  '  enable <帳號>           重新啟用成員，並設定新密碼',
  '  list                    列出成員（不顯示密碼雜湊）',
  '  locked                  列出因為密碼錯太多次而被鎖住的帳號，和剩餘時間',
  '  unlock <帳號>           立刻解除鎖定，密碼不變',
  '密碼只能在終端機輸入，不能寫在指令裡。',
].join('\n');

const askPassword = async (terminal: Terminal): Promise<string> => {
  const password = await terminal.askHidden(`密碼（至少 ${MIN_MEMBER_PASSWORD_LENGTH} 個字，輸入時不會顯示）：`);
  if (await terminal.askHidden('再輸入一次密碼：') !== password) {
    throw new FamilyLoginConfigError('兩次輸入的密碼不一樣，沒有寫入任何變更。');
  }
  return password;
};

const addMember = async (membersFilePath: string, terminal: Terminal): Promise<void> => {
  const existing = readFamilyMembersOrEmpty(membersFilePath);
  const memberId = normalizeMemberId(await terminal.ask('帳號（小寫英文、數字、. _ -，最多 32 個字）：'));
  if (!isMemberId(memberId)) throw new FamilyLoginConfigError('帳號格式不正確，沒有寫入任何變更。');
  if (existing.some(member => member.memberId === memberId)) {
    throw new FamilyLoginConfigError('這個帳號已經存在，沒有寫入任何變更。');
  }
  const displayName = (await terminal.ask('顯示名稱：')).trim();
  const householdId = (await terminal.ask(`家庭代號（直接按 Enter 使用 ${DEFAULT_HOUSEHOLD_ID}）：`)).trim()
    || DEFAULT_HOUSEHOLD_ID;
  if (!isMemberLabel(displayName) || !isMemberLabel(householdId)) {
    throw new FamilyLoginConfigError('顯示名稱和家庭代號要有 1 到 100 個字，沒有寫入任何變更。');
  }
  const role = (await terminal.ask('角色（editor 可修改，viewer 只能查看）：')).trim().toLowerCase();
  if (role !== 'editor' && role !== 'viewer') {
    throw new FamilyLoginConfigError('角色只能是 editor 或 viewer，沒有寫入任何變更。');
  }
  const passwordHash = await createMemberPasswordHash(await askPassword(terminal));
  addFamilyMember(membersFilePath, { memberId, displayName, householdId, role, active: true, passwordHash });
  terminal.print(`已新增 ${displayName}（${memberId}）。`);
};

const unlockMember = async (membersFilePath: string, account: string, terminal: Terminal): Promise<void> => {
  const { memberId, displayName, active } = assertMemberExists(membersFilePath, normalizeMemberId(account));
  if (!active) throw new FamilyLoginConfigError('這個帳號是停用狀態，解除鎖定也不能登入。要用 enable 啟用。');
  const outcome = await requestUnlock(membersFilePath, memberId);
  terminal.print(outcome === 'unlocked'
    ? `已解除 ${displayName}（${memberId}）的鎖定，現在就可以登入。`
    : `${displayName}（${memberId}）現在沒有被鎖住。`);
};

/** Runs one members command; returns the process exit code. */
export const runMembersCli = async (args: readonly string[], terminal: Terminal): Promise<number> => {
  const fileOption = args.indexOf('--members-file');
  const membersFile = fileOption === -1 ? undefined : args[fileOption + 1];
  const [command, account, ...extra] = args.filter((_, index) =>
    fileOption === -1 || (index !== fileOption && index !== fileOption + 1));
  const needsAccount = command === 'reset-password' || command === 'disable' || command === 'enable' || command === 'unlock';
  // Extra words are refused without repeating them: one could be a password.
  if (membersFile === undefined || membersFile === '' || extra.length > 0
    || (needsAccount ? account === undefined : account !== undefined || (command !== 'add' && command !== 'list' && command !== 'locked'))) {
    terminal.print(USAGE);
    return 2;
  }
  const membersFilePath = resolveUserPath(membersFile);

  try {
    if (command === 'list') {
      for (const { memberId, displayName, householdId, role, active } of readFamilyMembers(membersFilePath)) {
        terminal.print(`${memberId}\t${displayName}\t${householdId}\t${role}\t${active ? '啟用' : '停用'}`);
      }
      return 0;
    }
    if (command === 'locked') {
      const names = new Map(readFamilyMembers(membersFilePath).map(member => [member.memberId, member.displayName]));
      const lockouts = await requestLockouts(membersFilePath);
      if (lockouts.length === 0) terminal.print('目前沒有帳號被鎖住。');
      for (const { memberId, remainingMs } of lockouts) {
        terminal.print(`${memberId}\t${names.get(memberId) ?? ''}\t${formatLockoutRemaining(remainingMs)}`);
      }
      return 0;
    }
    if (command === 'unlock') {
      await unlockMember(membersFilePath, account ?? '', terminal);
      return 0;
    }
    if (command !== 'disable' && !terminal.interactive) {
      throw new FamilyLoginConfigError('密碼只能在終端機輸入，請直接在終端機執行，不要用管線或轉向。');
    }
    if (!needsAccount) {
      await addMember(membersFilePath, terminal);
      return 0;
    }

    const member = assertMemberExists(membersFilePath, normalizeMemberId(account ?? ''));
    if (command === 'disable') {
      updateFamilyMember(membersFilePath, member.memberId, { active: false });
      terminal.print(`已停用 ${member.displayName}（${member.memberId}），已登入的裝置下一個動作就會被要求重新登入。`);
      return 0;
    }
    // Enabling always sets a new password, so a session from before the
    // member was disabled can never come back to life.
    const passwordHash = await createMemberPasswordHash(await askPassword(terminal));
    updateFamilyMember(membersFilePath, member.memberId, {
      passwordHash,
      ...(command === 'enable' ? { active: true } : {}),
    });
    terminal.print(command === 'enable'
      ? `已啟用 ${member.displayName}（${member.memberId}），並設定新密碼。`
      : `已重設 ${member.displayName}（${member.memberId}）的密碼${member.active ? '，舊的登入已失效' : '；這個成員仍是停用狀態，要用 enable 啟用'}。`);
    return 0;
  } catch (error) {
    terminal.print(error instanceof FamilyLoginConfigError ? error.message : '成員設定沒有完成，請檢查檔案位置和磁碟空間。');
    return 1;
  }
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runMembersCli(process.argv.slice(2), createProcessTerminal());
}
