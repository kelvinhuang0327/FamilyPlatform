import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  backupInventoryShoppingStore,
  DEFAULT_BACKUP_KEEP,
  drillInventoryShoppingRestore,
  exportInventoryShoppingStore,
  restoreInventoryShoppingExport,
  restoreInventoryShoppingSnapshot,
} from './backup.js';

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
].join('\n');

const option = (args: string[], name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};

const positional = (args: string[]): string[] => args.filter((arg, index) =>
  !arg.startsWith('--') && !(index > 0 && args[index - 1]?.startsWith('--')));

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
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
