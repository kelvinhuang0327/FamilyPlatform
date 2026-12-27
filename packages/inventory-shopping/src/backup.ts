import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isValidHouseholdInventoryDate } from '@family-platform/domain';
import type { PantryInventoryItem, ShoppingListItem } from '@family-platform/domain';
import {
  InventoryShoppingRepositoryError, isSupportedSchemaVersion, SqliteInventoryShoppingRepository,
} from './repository.js';

const SNAPSHOT_PATTERN = /^inventory-shopping-\d{8}T\d{9}Z\.sqlite$/;
export const DEFAULT_BACKUP_KEEP = 7;

export interface InventoryShoppingBackupOptions {
  /** How many snapshots to keep in the backup directory, newest first. */
  readonly keep?: number;
  readonly now?: () => Date;
  /**
   * A second directory (an external disk, or a folder that a cloud drive
   * syncs) that also receives the verified snapshot, with the same retention.
   */
  readonly mirrorDirectory?: string | undefined;
}

export interface InventoryShoppingBackupResult {
  readonly snapshotPath: string;
  readonly removedSnapshots: readonly string[];
  readonly mirrorSnapshotPath?: string;
}

const fail = (message: string): InventoryShoppingRepositoryError => new InventoryShoppingRepositoryError(message);

const snapshotName = (date: Date): string =>
  `inventory-shopping-${date.toISOString().replace(/[-:.]/g, '')}.sqlite`;

const sqlString = (value: string): string => `'${value.replaceAll("'", "''")}'`;

// Every run stages through its own partial file, so an overlapping
// run (next scheduler tick, or a manual backup during a scheduled
// one) never shares, clobbers, or cleans up another run's staging.
const partialPathFor = (targetPath: string): string => `${targetPath}.${process.pid}-${randomUUID()}.partial`;

/**
 * Publishes a staged file at its final path without ever overwriting:
 * a hard link is an atomic exclusive create on the same filesystem.
 * Filesystems without hard links fall back to rename only when the
 * target is still absent.
 */
const publishExclusive = (partialPath: string, targetPath: string, existsMessage: string): void => {
  try {
    linkSync(partialPath, targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' || existsSync(targetPath)) {
      throw fail(existsMessage);
    }
    renameSync(partialPath, targetPath);
    return;
  }
  rmSync(partialPath, { force: true });
};

const newestSnapshotName = (directory: string): string | undefined =>
  readdirSync(directory).filter(name => SNAPSHOT_PATTERN.test(name)).sort().at(-1);

/**
 * Throws unless the file is a complete inventory/shopping store of a schema
 * this build can open. Older supported versions pass, so a snapshot taken
 * before an upgrade stays restorable (it upgrades when the store is opened)
 * and a store can be backed up before its first upgrade.
 */
export const verifyInventoryShoppingSnapshot = (snapshotPath: string): void => {
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(snapshotPath, { readOnly: true });
    const integrity = database.prepare('PRAGMA integrity_check').get() as Record<string, unknown> | undefined;
    const version = database.prepare('PRAGMA user_version').get() as Record<string, unknown> | undefined;
    if (integrity?.integrity_check !== 'ok' || !isSupportedSchemaVersion(version?.user_version)) throw new Error('invalid');
  } catch {
    throw fail('The backup snapshot is not a valid inventory and shopping list store.');
  } finally {
    if (database?.isOpen) database.close();
  }
};

/**
 * Takes a consistent online snapshot (SQLite VACUUM INTO) of the store,
 * verifies it, and prunes older snapshots beyond `keep`. Safe while the
 * server has the store open.
 */
export const backupInventoryShoppingStore = (
  databaseFilePath: string,
  backupDirectory: string,
  options: InventoryShoppingBackupOptions = {},
): InventoryShoppingBackupResult => {
  const keep = options.keep ?? DEFAULT_BACKUP_KEEP;
  if (!Number.isSafeInteger(keep) || keep < 1) throw fail('Backup keep count must be a positive integer.');
  if (!existsSync(databaseFilePath)) throw fail('The inventory and shopping list store does not exist.');

  mkdirSync(backupDirectory, { recursive: true });
  const snapshotPath = join(backupDirectory, snapshotName((options.now ?? (() => new Date()))()));
  if (existsSync(snapshotPath)) throw fail('A backup snapshot with this timestamp already exists.');
  // A backwards clock must fail closed: an older-named snapshot would
  // be pruned by retention immediately (returning a deleted path) or
  // displace a newer snapshot. The scheduler retries once the clock
  // is strictly past the newest snapshot again.
  const newest = newestSnapshotName(backupDirectory);
  if (newest !== undefined && newest > basename(snapshotPath)) {
    throw fail('A backup snapshot with a later timestamp already exists; refusing to back up with a backwards clock.');
  }
  const partialPath = partialPathFor(snapshotPath);

  let source: DatabaseSync | undefined;
  try {
    source = new DatabaseSync(databaseFilePath, { readOnly: true });
    source.exec(`VACUUM INTO ${sqlString(partialPath)}`);
  } catch {
    rmSync(partialPath, { force: true });
    throw fail('Failed to snapshot the inventory and shopping list store.');
  } finally {
    if (source?.isOpen) source.close();
  }

  try {
    verifyInventoryShoppingSnapshot(partialPath);
  } catch (error) {
    rmSync(partialPath, { force: true });
    throw error;
  }
  try {
    publishExclusive(partialPath, snapshotPath, 'A backup snapshot with this timestamp already exists.');
  } catch (error) {
    rmSync(partialPath, { force: true });
    throw error;
  }
  const removedSnapshots = pruneSnapshots(backupDirectory, keep);

  if (options.mirrorDirectory === undefined) return { snapshotPath, removedSnapshots };
  const mirrorSnapshotPath = copyVerifiedSnapshot(snapshotPath, options.mirrorDirectory);
  return { snapshotPath, removedSnapshots: [...removedSnapshots, ...pruneSnapshots(options.mirrorDirectory, keep)], mirrorSnapshotPath };
};

const pruneSnapshots = (directory: string, keep: number): string[] => {
  const snapshots = readdirSync(directory).filter(name => SNAPSHOT_PATTERN.test(name)).sort().reverse();
  const stale = snapshots.slice(keep).map(name => join(directory, name));
  for (const path of stale) rmSync(path, { force: true });
  return stale;
};

const copyVerifiedSnapshot = (snapshotPath: string, mirrorDirectory: string): string => {
  const target = join(mirrorDirectory, basename(snapshotPath));
  const partial = partialPathFor(target);
  try {
    mkdirSync(mirrorDirectory, { recursive: true });
    const newest = newestSnapshotName(mirrorDirectory);
    if (newest !== undefined && newest >= basename(target)) {
      throw fail('mirror already holds this or a later snapshot');
    }
    copyFileSync(snapshotPath, partial, constants.COPYFILE_EXCL);
    verifyInventoryShoppingSnapshot(partial);
    publishExclusive(partial, target, 'mirror snapshot already exists');
  } catch {
    try { rmSync(partial, { force: true }); } catch { /* the mirror may not be a directory at all */ }
    throw fail(`The local snapshot was saved, but copying it to the mirror directory failed: ${snapshotPath}`);
  }
  return target;
};

/** Restores a verified snapshot to a new store path; never overwrites. */
export const restoreInventoryShoppingSnapshot = (snapshotPath: string, targetDatabaseFilePath: string): void => {
  verifyInventoryShoppingSnapshot(snapshotPath);
  if (existsSync(targetDatabaseFilePath)) throw fail('Restore target already exists; choose a new path.');
  mkdirSync(dirname(targetDatabaseFilePath), { recursive: true });
  const partialPath = partialPathFor(targetDatabaseFilePath);
  try {
    copyFileSync(snapshotPath, partialPath, constants.COPYFILE_EXCL);
    new SqliteInventoryShoppingRepository(partialPath).close();
    publishExclusive(partialPath, targetDatabaseFilePath, 'Restore target already exists; choose a new path.');
  } catch (error) {
    rmSync(partialPath, { force: true });
    if (error instanceof InventoryShoppingRepositoryError) throw error;
    throw fail('Failed to restore the inventory and shopping list snapshot.');
  }
};

/**
 * F6: portable backup export + restore drill.
 *
 * The SQLite snapshot above is the operational backup; this export is the
 * portable, inspectable form: one JSON envelope with a schema name/version
 * and a SHA-256 checksum over the records. Restore validates the envelope
 * exactly (unknown schema or version, checksum mismatch, duplicate or
 * orphan records all fail closed), writes a brand-new store, and never
 * overwrites. The drill exports a store, restores it elsewhere, and
 * proves the restored records are identical — run it on synthetic data in
 * tests, and against a real snapshot copy before trusting a backup.
 */
export const INVENTORY_SHOPPING_EXPORT_SCHEMA = 'inventory-shopping-export';
/**
 * v2 adds the optional inventory fields `location` and `expiresOn`.
 * v3 adds the optional inventory field `deletedAt`, so recently deleted items
 * survive a restore. Undo records last minutes and are not exported.
 */
export const INVENTORY_SHOPPING_EXPORT_VERSION = 3;
/** Export versions that can still be restored. */
export type InventoryShoppingExportVersion = 1 | 2 | typeof INVENTORY_SHOPPING_EXPORT_VERSION;

const OPTIONAL_INVENTORY_FIELDS: Readonly<Record<InventoryShoppingExportVersion, readonly string[]>> = {
  1: [],
  2: ['location', 'expiresOn'],
  3: ['location', 'expiresOn', 'deletedAt'],
};

export interface InventoryShoppingExport {
  readonly schema: typeof INVENTORY_SHOPPING_EXPORT_SCHEMA;
  readonly version: InventoryShoppingExportVersion;
  readonly exportedAt: string;
  readonly inventory: readonly PantryInventoryItem[];
  readonly shopping: readonly ShoppingListItem[];
  /** SHA-256 hex of the canonical JSON of { inventory, shopping }. */
  readonly checksum: string;
}

export interface InventoryShoppingRestoreDrillResult {
  readonly exportPath: string;
  readonly restoredPath: string;
  readonly households: readonly string[];
  readonly inventoryCount: number;
  readonly shoppingCount: number;
}

const exportFail = (message: string): InventoryShoppingRepositoryError => fail(message);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length
    && keys.every(key => typeof key === 'string' && expected.includes(key));
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isFiniteNonNegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const normalizeInventoryItem = (value: unknown, version: InventoryShoppingExportVersion): PantryInventoryItem => {
  const optionalKeys = isPlainRecord(value)
    ? OPTIONAL_INVENTORY_FIELDS[version].filter(key => value[key] !== undefined)
    : [];
  if (!isPlainRecord(value)
    || !hasExactKeys(value, ['householdId', 'itemId', 'name', 'unit', 'onHand', 'lowStockAt', 'restockTo', 'createdAt', 'updatedAt', ...optionalKeys])
    || !isNonEmptyString(value.householdId) || !isNonEmptyString(value.itemId)
    || !isNonEmptyString(value.name) || !isNonEmptyString(value.unit)
    || !isFiniteNonNegative(value.onHand) || !isFiniteNonNegative(value.lowStockAt)
    || !isFiniteNonNegative(value.restockTo)
    || !isFiniteNonNegative(value.createdAt) || !isFiniteNonNegative(value.updatedAt)
    || (value.location !== undefined && !isNonEmptyString(value.location))
    || (value.expiresOn !== undefined && !isValidHouseholdInventoryDate(value.expiresOn))
    || (value.deletedAt !== undefined && !isFiniteNonNegative(value.deletedAt))) {
    throw exportFail('The backup export contains a malformed inventory record.');
  }
  return {
    householdId: value.householdId, itemId: value.itemId, name: value.name, unit: value.unit,
    onHand: value.onHand, lowStockAt: value.lowStockAt, restockTo: value.restockTo,
    createdAt: value.createdAt, updatedAt: value.updatedAt,
    ...(value.location === undefined ? {} : { location: value.location }),
    ...(value.expiresOn === undefined ? {} : { expiresOn: value.expiresOn }),
    ...(value.deletedAt === undefined ? {} : { deletedAt: value.deletedAt }),
  };
};

const normalizeShoppingItem = (value: unknown): ShoppingListItem => {
  const optionalKeys = [
    ...(isPlainRecord(value) && value.inventoryItemId !== undefined ? ['inventoryItemId'] : []),
    ...(isPlainRecord(value) && value.purchasedAt !== undefined ? ['purchasedAt'] : []),
  ];
  if (!isPlainRecord(value)
    || !hasExactKeys(value, ['householdId', 'itemId', 'name', 'unit', 'quantity', 'source', 'status', 'createdAt', 'updatedAt', ...optionalKeys])
    || !isNonEmptyString(value.householdId) || !isNonEmptyString(value.itemId)
    || !isNonEmptyString(value.name) || !isNonEmptyString(value.unit)
    || !isFiniteNonNegative(value.quantity) || value.quantity === 0
    || (value.source !== 'inventory' && value.source !== 'manual')
    || (value.status !== 'needed' && value.status !== 'purchased')
    || (value.inventoryItemId !== undefined && !isNonEmptyString(value.inventoryItemId))
    || (value.source === 'inventory' && value.inventoryItemId === undefined)
    || !isFiniteNonNegative(value.createdAt) || !isFiniteNonNegative(value.updatedAt)
    || (value.purchasedAt !== undefined && !isFiniteNonNegative(value.purchasedAt))
    || (value.status === 'purchased') !== (value.purchasedAt !== undefined)) {
    throw exportFail('The backup export contains a malformed shopping record.');
  }
  return {
    householdId: value.householdId, itemId: value.itemId, name: value.name, unit: value.unit,
    quantity: value.quantity, source: value.source,
    ...(value.inventoryItemId === undefined ? {} : { inventoryItemId: value.inventoryItemId }),
    status: value.status, createdAt: value.createdAt, updatedAt: value.updatedAt,
    ...(value.purchasedAt === undefined ? {} : { purchasedAt: value.purchasedAt }),
  };
};

const exportChecksum = (
  inventory: readonly PantryInventoryItem[],
  shopping: readonly ShoppingListItem[],
): string => createHash('sha256').update(JSON.stringify({ inventory, shopping })).digest('hex');

/** Checksum over normalized export records (see InventoryShoppingExport). */
export const inventoryShoppingExportChecksum = exportChecksum;

/** Validates an export envelope exactly; unknown schema/version is rejected. */
export const validateInventoryShoppingExport = (value: unknown): InventoryShoppingExport => {
  if (!isPlainRecord(value)
    || !hasExactKeys(value, ['schema', 'version', 'exportedAt', 'inventory', 'shopping', 'checksum'])) {
    throw exportFail('The backup export envelope is malformed.');
  }
  if (value.schema !== INVENTORY_SHOPPING_EXPORT_SCHEMA
    || (value.version !== 1 && value.version !== 2 && value.version !== INVENTORY_SHOPPING_EXPORT_VERSION)) {
    throw exportFail('The backup export has an unknown schema or version; refusing to restore.');
  }
  if (!isNonEmptyString(value.exportedAt) || Number.isNaN(Date.parse(value.exportedAt))
    || !Array.isArray(value.inventory) || !Array.isArray(value.shopping)
    || typeof value.checksum !== 'string') {
    throw exportFail('The backup export envelope is malformed.');
  }
  const { version } = value;
  const inventory = value.inventory.map(item => normalizeInventoryItem(item, version));
  const shopping = value.shopping.map(normalizeShoppingItem);
  if (exportChecksum(inventory, shopping) !== value.checksum) {
    throw exportFail('The backup export checksum does not match its records; refusing to restore.');
  }
  const inventoryIds = new Set<string>();
  const deletedIds = new Set<string>();
  for (const item of inventory) {
    const key = `${item.householdId}\0${item.itemId}`;
    if (inventoryIds.has(key)) throw exportFail('The backup export contains duplicate inventory records.');
    inventoryIds.add(key);
    if (item.deletedAt !== undefined) deletedIds.add(key);
  }
  const shoppingIds = new Set<string>();
  const openLinked = new Set<string>();
  for (const item of shopping) {
    const key = `${item.householdId}\0${item.itemId}`;
    if (shoppingIds.has(key)) throw exportFail('The backup export contains duplicate shopping records.');
    shoppingIds.add(key);
    if (item.inventoryItemId !== undefined) {
      // A linked request must point at inventory in the same household.
      if (!inventoryIds.has(`${item.householdId}\0${item.inventoryItemId}`)) {
        throw exportFail('The backup export contains a shopping record linked to missing inventory.');
      }
      if (item.status === 'needed') {
        const linkKey = `${item.householdId}\0${item.inventoryItemId}`;
        if (deletedIds.has(linkKey)) {
          throw exportFail('The backup export contains an open request for a deleted product.');
        }
        if (openLinked.has(linkKey)) {
          throw exportFail('The backup export contains duplicate open requests for one product.');
        }
        openLinked.add(linkKey);
      }
    }
  }
  return {
    schema: INVENTORY_SHOPPING_EXPORT_SCHEMA,
    version,
    exportedAt: value.exportedAt,
    inventory,
    shopping,
    checksum: value.checksum,
  };
};

/** Exports every household in a verified store to the portable envelope. */
export const exportInventoryShoppingStore = (
  databaseFilePath: string,
  options: { readonly now?: () => Date } = {},
): InventoryShoppingExport => {
  verifyInventoryShoppingSnapshot(databaseFilePath);
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(databaseFilePath, { readOnly: true });
    const readPayloads = (table: string): unknown[] => database!
      .prepare(`SELECT household_id, item_id, payload FROM ${table} ORDER BY entry_order`)
      .all()
      .map(row => {
        const record = row as Record<string, unknown>;
        let payload: unknown;
        try {
          payload = JSON.parse(String(record.payload));
        } catch {
          throw exportFail('Stored inventory or shopping list data is malformed.');
        }
        if (!isPlainRecord(payload)
          || payload.householdId !== record.household_id
          || payload.itemId !== record.item_id) {
          throw exportFail('Stored inventory or shopping list data is malformed.');
        }
        return payload;
      });
    const inventory = readPayloads('pantry_inventory_items')
      .map(item => normalizeInventoryItem(item, INVENTORY_SHOPPING_EXPORT_VERSION));
    const shopping = readPayloads('shopping_list_items').map(normalizeShoppingItem);
    return validateInventoryShoppingExport({
      schema: INVENTORY_SHOPPING_EXPORT_SCHEMA,
      version: INVENTORY_SHOPPING_EXPORT_VERSION,
      exportedAt: (options.now ?? (() => new Date()))().toISOString(),
      inventory,
      shopping,
      checksum: exportChecksum(inventory, shopping),
    });
  } finally {
    if (database?.isOpen) database.close();
  }
};

/** Restores a validated export to a new store path; never overwrites. */
export const restoreInventoryShoppingExport = (
  exportData: unknown,
  targetDatabaseFilePath: string,
): void => {
  const data = validateInventoryShoppingExport(exportData);
  if (existsSync(targetDatabaseFilePath)) throw fail('Restore target already exists; choose a new path.');
  mkdirSync(dirname(targetDatabaseFilePath), { recursive: true });
  const partialPath = partialPathFor(targetDatabaseFilePath);
  try {
    const repository = new SqliteInventoryShoppingRepository(partialPath);
    try {
      repository.transaction(tx => {
        for (const item of data.inventory) tx.saveInventoryItem(item);
        for (const item of data.shopping) tx.saveShoppingItem(item);
      });
    } finally {
      repository.close();
    }
    // Prove the staged store round-trips before publishing it.
    const staged = exportInventoryShoppingStore(partialPath, { now: () => new Date(data.exportedAt) });
    if (staged.checksum !== data.checksum) {
      throw exportFail('The restored store does not match the backup export.');
    }
    publishExclusive(partialPath, targetDatabaseFilePath, 'Restore target already exists; choose a new path.');
  } catch (error) {
    rmSync(partialPath, { force: true });
    rmSync(`${partialPath}-journal`, { force: true });
    rmSync(`${partialPath}-wal`, { force: true });
    rmSync(`${partialPath}-shm`, { force: true });
    if (error instanceof InventoryShoppingRepositoryError) throw error;
    throw fail('Failed to restore the inventory and shopping list export.');
  }
};

/**
 * Restore drill: export a store, restore the export into a fresh store in
 * `drillDirectory`, and verify the restored records are identical. Writes
 * `inventory-shopping-export-<timestamp>.json` and the restored store;
 * refuses to overwrite either.
 */
export const drillInventoryShoppingRestore = (
  databaseFilePath: string,
  drillDirectory: string,
  options: { readonly now?: () => Date } = {},
): InventoryShoppingRestoreDrillResult => {
  const now = (options.now ?? (() => new Date()))();
  const stamp = now.toISOString().replace(/[-:.]/g, '');
  const data = exportInventoryShoppingStore(databaseFilePath, { now: () => now });
  mkdirSync(drillDirectory, { recursive: true });
  const exportPath = join(drillDirectory, `inventory-shopping-export-${stamp}.json`);
  const restoredPath = join(drillDirectory, `inventory-shopping-restored-${stamp}.sqlite`);
  if (existsSync(exportPath) || existsSync(restoredPath)) {
    throw fail('A restore drill with this timestamp already exists.');
  }
  writeFileSync(exportPath, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  restoreInventoryShoppingExport(data, restoredPath);
  const restored = exportInventoryShoppingStore(restoredPath, { now: () => now });
  if (restored.checksum !== data.checksum
    || JSON.stringify(restored.inventory) !== JSON.stringify(data.inventory)
    || JSON.stringify(restored.shopping) !== JSON.stringify(data.shopping)) {
    throw exportFail('Restore drill failed: restored records differ from the export.');
  }
  return {
    exportPath,
    restoredPath,
    households: [...new Set([
      ...data.inventory.map(item => item.householdId),
      ...data.shopping.map(item => item.householdId),
    ])].sort(),
    inventoryCount: data.inventory.length,
    shoppingCount: data.shopping.length,
  };
};
