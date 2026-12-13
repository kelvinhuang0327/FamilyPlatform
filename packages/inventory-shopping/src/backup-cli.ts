import { fileURLToPath } from 'node:url';
import { backupInventoryShoppingStore, DEFAULT_BACKUP_KEEP, restoreInventoryShoppingSnapshot } from './backup.js';

const RUNTIME = fileURLToPath(new URL('../../../.runtime/inventory-shopping/', import.meta.url));
const USAGE = [
  'Usage:',
  '  backup [--db <store.sqlite>] [--dir <backups>] [--keep <n>] [--mirror <dir>]',
  '    --mirror defaults to $INVENTORY_SHOPPING_BACKUP_MIRROR when set.',
  '  restore <snapshot.sqlite> <new-store.sqlite>',
].join('\n');

const option = (args: string[], name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};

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
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
