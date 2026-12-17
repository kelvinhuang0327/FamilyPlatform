import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  backupInventoryShoppingStore,
  DEFAULT_BACKUP_KEEP,
  drillInventoryShoppingRestore,
  exportInventoryShoppingStore,
  restoreInventoryShoppingExport,
  restoreInventoryShoppingSnapshot,
} from './backup.js';
import {
  backupEncryptedInventoryShoppingStore, createMacOsKeychain, drillEncryptedRestore,
  inspectBackupFile, restoreEncryptedInventoryShoppingBackup, retirePlaintextBackups,
} from './encrypted-backup.js';

const RUNTIME = fileURLToPath(new URL('../../../.runtime/inventory-shopping/', import.meta.url));
const USAGE = [
  'Usage:',
  '  backup [--db <store.sqlite>] [--dir <backups>] [--keep <n>] [--mirror <dir>]',
  '    --mirror defaults to $INVENTORY_SHOPPING_BACKUP_MIRROR when set.',
  '  restore <snapshot.sqlite> <new-store.sqlite>',
  '  export [--db <store.sqlite>] <export.json>   (never overwrites)',
  '  restore-export <export.json> <new-store.sqlite>',
  '  drill [--db <store.sqlite>] [--dir <drill-dir>]',
  '    Export, restore to a fresh store, and verify the records match.',
  '  backup-encrypted [--db <store.sqlite>] [--dir <backups>] [--keep <n>] [--mirror <dir>]',
  '    Dual-wrapped encrypted snapshot (macOS Keychain + passphrase prompt).',
  '    The passphrase is prompted on the terminal, never taken from argv/env.',
  '  restore-encrypted [--passphrase] <snapshot.sqlite.fpenc> <new-store.sqlite>',
  '    Without --passphrase the macOS Keychain key is used.',
  '  inspect <backup-file>   Report encrypted vs plaintext.',
  '  retire-plaintext [--dir <backups>]',
  '    Encrypt every plaintext snapshot/export in the dir, verify, then',
  '    remove the plaintext (passphrase prompt + macOS Keychain).',
  '  drill-encrypted [--passphrase] [--dir <drill-dir>] <snapshot.sqlite.fpenc>',
  '    Decrypt to a fresh store and verify the records; use --passphrase',
  '    to prove the off-site recovery path.',
].join('\n');

/** Reads a passphrase from the terminal with echo off (stdin line if piped). */
const promptPassphrase = (label: string): string => {
  if (!process.stdin.isTTY) {
    const line = readFileSync(0, 'utf8').split('\n')[0] ?? '';
    return line.replace(/\r$/, '');
  }
  const tty = openSync('/dev/tty', 'r+');
  try {
    writeSync(tty, label);
    execFileSync('stty', ['-echo'], { stdio: [tty, tty, tty] });
    let value = '';
    const byte = Buffer.alloc(1);
    for (;;) {
      const read = readSync(tty, byte, 0, 1, null);
      if (read === 0 || byte[0] === 0x0a || byte[0] === 0x0d) break;
      value += byte.toString('utf8');
    }
    execFileSync('stty', ['echo'], { stdio: [tty, tty, tty] });
    writeSync(tty, '\n');
    return value;
  } finally {
    try { execFileSync('stty', ['echo'], { stdio: [tty, tty, tty] }); } catch { /* already restored */ }
    closeSync(tty);
  }
};

const promptConfirmedPassphrase = (): string => {
  const passphrase = promptPassphrase('FamilyPlatform backup passphrase: ');
  if (promptPassphrase('Repeat passphrase: ') !== passphrase) {
    throw new Error('Passphrases do not match; nothing was written.');
  }
  return passphrase;
};

const option = (args: string[], name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};

const VALUE_OPTIONS = new Set(['--db', '--dir', '--keep', '--mirror']);
const positional = (args: string[]): string[] => args.filter((arg, index) =>
  !arg.startsWith('--') && !(index > 0 && VALUE_OPTIONS.has(args[index - 1]!)));

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'backup') {
    const keepText = option(args, '--keep');
    const keep = keepText === undefined ? DEFAULT_BACKUP_KEEP : Number(keepText);
    const result = backupInventoryShoppingStore(
      option(args, '--db') ?? `${RUNTIME}inventory-shopping.sqlite`,
      option(args, '--dir') ?? `${RUNTIME}backups`,
      { keep, mirrorDirectory: option(args, '--mirror') ?? (process.env.INVENTORY_SHOPPING_BACKUP_MIRROR || undefined) },
    );
    console.log(`Snapshot: ${result.snapshotPath}`);
    if (result.mirrorSnapshotPath !== undefined) console.log(`Mirror: ${result.mirrorSnapshotPath}`);
    for (const removed of result.removedSnapshots) console.log(`Removed: ${removed}`);
  } else if (command === 'restore' && args.length === 2) {
    restoreInventoryShoppingSnapshot(args[0]!, args[1]!);
    console.log(`Restored to: ${args[1]}`);
  } else if (command === 'export' && positional(args).length === 1) {
    const data = exportInventoryShoppingStore(
      option(args, '--db') ?? `${RUNTIME}inventory-shopping.sqlite`,
    );
    writeFileSync(positional(args)[0]!, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    console.log(`Exported ${data.inventory.length} inventory and ${data.shopping.length} shopping records to: ${positional(args)[0]}`);
  } else if (command === 'restore-export' && args.length === 2) {
    restoreInventoryShoppingExport(JSON.parse(readFileSync(args[0]!, 'utf8')), args[1]!);
    console.log(`Restored to: ${args[1]}`);
  } else if (command === 'drill' && positional(args).length === 0) {
    const result = drillInventoryShoppingRestore(
      option(args, '--db') ?? `${RUNTIME}inventory-shopping.sqlite`,
      option(args, '--dir') ?? `${RUNTIME}restore-drills`,
    );
    console.log(`Export: ${result.exportPath}`);
    console.log(`Restored: ${result.restoredPath}`);
    console.log(`Verified ${result.inventoryCount} inventory and ${result.shoppingCount} shopping records across households: ${result.households.join(', ') || '(none)'}`);
  } else if (command === 'backup-encrypted' && positional(args).length === 0) {
    const keepText = option(args, '--keep');
    const result = backupEncryptedInventoryShoppingStore(
      option(args, '--db') ?? `${RUNTIME}inventory-shopping.sqlite`,
      option(args, '--dir') ?? `${RUNTIME}backups`,
      {
        keep: keepText === undefined ? DEFAULT_BACKUP_KEEP : Number(keepText),
        mirrorDirectory: option(args, '--mirror') ?? (process.env.INVENTORY_SHOPPING_BACKUP_MIRROR || undefined),
        passphrase: promptConfirmedPassphrase(),
        keychain: createMacOsKeychain(),
      },
    );
    console.log(`Encrypted snapshot: ${result.snapshotPath}`);
    if (result.mirrorSnapshotPath !== undefined) console.log(`Mirror: ${result.mirrorSnapshotPath}`);
    for (const removed of result.removedSnapshots) console.log(`Removed: ${removed}`);
  } else if (command === 'restore-encrypted' && positional(args).length === 2) {
    const [snapshot, target] = positional(args) as [string, string];
    restoreEncryptedInventoryShoppingBackup(snapshot, target, args.includes('--passphrase')
      ? { passphrase: promptPassphrase('FamilyPlatform backup passphrase: ') }
      : { keychain: createMacOsKeychain() });
    console.log(`Restored to: ${target}`);
  } else if (command === 'inspect' && args.length === 1) {
    const info = inspectBackupFile(args[0]!);
    console.log(info.encrypted
      ? `Encrypted backup (${info.kind}, ${info.schema} v${info.version}, created ${info.createdAt}, wraps: ${info.wraps?.join(' + ')}, keyId: ${info.keyId})`
      : `NOT encrypted (${info.kind})`);
    if (!info.encrypted) process.exitCode = 3;
  } else if (command === 'retire-plaintext' && positional(args).length === 0) {
    const result = retirePlaintextBackups(option(args, '--dir') ?? `${RUNTIME}backups`, {
      passphrase: promptConfirmedPassphrase(),
      keychain: createMacOsKeychain(),
    });
    for (const path of result.converted) console.log(`Encrypted: ${path}`);
    for (const path of result.removedPlaintext) console.log(`Removed plaintext: ${path}`);
    if (result.removedPlaintext.length === 0) console.log('No plaintext backups found.');
  } else if (command === 'drill-encrypted' && positional(args).length === 1) {
    const result = drillEncryptedRestore(
      positional(args)[0]!,
      option(args, '--dir') ?? `${RUNTIME}restore-drills`,
      args.includes('--passphrase')
        ? { passphrase: promptPassphrase('FamilyPlatform backup passphrase: ') }
        : { keychain: createMacOsKeychain() },
    );
    console.log(`Restored: ${result.restoredPath}`);
    console.log(`Verified ${result.inventoryCount} inventory and ${result.shoppingCount} shopping records across households: ${result.households.join(', ') || '(none)'}`);
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
