import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { InventoryShoppingRepositoryError, SCHEMA_VERSION, SqliteInventoryShoppingRepository } from './repository.js';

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

/** Throws unless the file is a complete, current-schema inventory/shopping store. */
export const verifyInventoryShoppingSnapshot = (snapshotPath: string): void => {
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(snapshotPath, { readOnly: true });
    const integrity = database.prepare('PRAGMA integrity_check').get() as Record<string, unknown> | undefined;
    const version = database.prepare('PRAGMA user_version').get() as Record<string, unknown> | undefined;
    if (integrity?.integrity_check !== 'ok' || version?.user_version !== SCHEMA_VERSION) throw new Error('invalid');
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
  const partialPath = `${snapshotPath}.partial`;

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
  renameSync(partialPath, snapshotPath);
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
  const partial = `${target}.partial`;
  try {
    mkdirSync(mirrorDirectory, { recursive: true });
    copyFileSync(snapshotPath, partial, constants.COPYFILE_EXCL);
    verifyInventoryShoppingSnapshot(partial);
    renameSync(partial, target);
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
  const partialPath = `${targetDatabaseFilePath}.partial`;
  try {
    copyFileSync(snapshotPath, partialPath, constants.COPYFILE_EXCL);
    new SqliteInventoryShoppingRepository(partialPath).close();
    renameSync(partialPath, targetDatabaseFilePath);
  } catch (error) {
    rmSync(partialPath, { force: true });
    if (error instanceof InventoryShoppingRepositoryError) throw error;
    throw fail('Failed to restore the inventory and shopping list snapshot.');
  }
};
