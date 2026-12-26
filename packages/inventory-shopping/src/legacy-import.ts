/**
 * Moves records from the older inventory pages into the main page's store.
 *
 * `previewLegacyImport` only reads. `applyLegacyImport` plans again under the
 * store's write lock, refuses when the result is no longer what the preview
 * showed, takes a backup, and writes everything in one transaction.
 *
 * Every imported row is remembered in `legacy_import_records`, so running the
 * import again never adds it twice, even after it was changed or deleted on
 * the main page. The table is created here, on first use, and needs no schema
 * version: builds that do not know it never touch it.
 */
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PantryInventoryItem, ShoppingListItem } from '@family-platform/domain';
import { backupInventoryShoppingStore } from './backup.js';
import { canonicalMigrationTargetId } from './canonical-migration.js';
import {
  LEGACY_SOURCE_LABELS,
  LegacyImportError,
  isDatabaseLocked,
  readDatabase,
  readLegacySource,
  readUserVersion,
  type LegacyRecord,
  type LegacySource,
  type LegacySourceKind,
  type LegacySurface,
} from './legacy-import-sources.js';
import { SCHEMA_VERSION, isSupportedSchemaVersion, upgradeSchema } from './repository.js';

export const DEFAULT_TARGET_HOUSEHOLD_ID = 'local-household';
const TARGET_LABEL = '主頁';
const LOCK_TIMEOUT_MS = 1_000;

/** What to do with a record whose name and unit the main page already has. */
export type SameNameChoice = 'skip' | 'merge' | 'both';
export const SAME_NAME_CHOICES: readonly SameNameChoice[] = ['skip', 'merge', 'both'];

export interface LegacyImportOptions {
  readonly targetFilePath: string;
  readonly sources: readonly { readonly kind: LegacySourceKind; readonly filePath: string }[];
  readonly unit: string;
  readonly sourceHouseholdId?: string | undefined;
  readonly targetHouseholdId?: string | undefined;
  /** Applies to every same-name record without a choice of its own. */
  readonly sameName?: SameNameChoice | undefined;
  /** Choices by the short code shown in the preview. */
  readonly itemChoices?: ReadonlyMap<string, SameNameChoice> | undefined;
  readonly now?: () => Date;
}

export type LegacyImportAction = 'add' | 'merge' | 'skip' | 'undecided';

export interface LegacyImportEntry {
  /** Short code that names this record on the command line; stable between runs. */
  readonly code: string;
  readonly action: LegacyImportAction;
  readonly kind: LegacySourceKind;
  readonly surface: LegacySurface;
  readonly sourceId: string;
  readonly description: string;
  /** Why it is skipped or undecided, or what is worth knowing about the change. */
  readonly notes: readonly string[];
}

export interface LegacyImportPreview {
  readonly targetFilePath: string;
  readonly targetHouseholdId: string;
  readonly targetCounts: { readonly inventory: number; readonly openRequests: number };
  /** Live inventory of other households in the same file, which this import leaves alone. */
  readonly otherTargetHouseholds: readonly { readonly householdId: string; readonly inventory: number }[];
  readonly sources: readonly LegacySource[];
  readonly entries: readonly LegacyImportEntry[];
  readonly counts: Readonly<Record<LegacyImportAction, number>>;
  /** Items the main page will put on its shopping list by itself once it is opened. */
  readonly autoRequests: readonly { readonly name: string; readonly unit: string; readonly quantity: number }[];
  /** Changes whenever the outcome would; applying needs the one from the preview. */
  readonly previewCode: string;
}

export interface LegacyImportResult extends LegacyImportPreview {
  /** Absent when there was nothing to write. */
  readonly backupPath?: string;
}

interface ImportRecordRow {
  readonly surface: LegacySurface;
  readonly sourceHouseholdId: string;
  readonly sourceId: string;
  readonly action: 'added' | 'merged';
  readonly itemId: string;
  readonly sourceFile: string;
  readonly sourcePayload: string;
}

interface TargetState {
  readonly inventory: readonly PantryInventoryItem[];
  readonly shopping: readonly ShoppingListItem[];
  readonly imported: readonly ImportRecordRow[];
  readonly householdId: string;
  readonly otherHouseholds: LegacyImportPreview['otherTargetHouseholds'];
}

interface Plan extends LegacyImportPreview {
  readonly insertedInventory: readonly PantryInventoryItem[];
  readonly updatedInventory: readonly PantryInventoryItem[];
  readonly insertedShopping: readonly ShoppingListItem[];
  readonly updatedShopping: readonly ShoppingListItem[];
  readonly importRecords: readonly ImportRecordRow[];
}

const CREATE_IMPORT_RECORDS = [
  'CREATE TABLE IF NOT EXISTS legacy_import_records (',
  '  entry_order INTEGER PRIMARY KEY,',
  '  household_id TEXT NOT NULL,',
  '  source_surface TEXT NOT NULL,',
  '  source_household_id TEXT NOT NULL,',
  '  source_item_id TEXT NOT NULL,',
  "  action TEXT NOT NULL CHECK (action IN ('added', 'merged')),",
  '  item_id TEXT NOT NULL,',
  '  source_file TEXT NOT NULL,',
  '  source_payload TEXT NOT NULL,',
  '  imported_at INTEGER NOT NULL',
  ') STRICT;',
  'CREATE UNIQUE INDEX IF NOT EXISTS legacy_import_records_identity',
  '  ON legacy_import_records (household_id, source_surface, source_household_id, source_item_id);',
].join('\n');

const recordKey = (surface: string, householdId: string, sourceId: string): string =>
  JSON.stringify([surface, householdId, sourceId]);

const sameNameKey = ({ name, unit }: { readonly name: string; readonly unit: string }): string =>
  JSON.stringify([name.trim().toLocaleLowerCase(), unit.trim().toLocaleLowerCase()]);

/** The rounding the main page uses, so 0.1 + 0.2 shows as 0.3. */
const roundStock = (value: number): number => Number(value.toFixed(9));

const amount = (quantity: number, unit: string): string => `${roundStock(quantity)} ${unit}`;

const isDeleted = (item: PantryInventoryItem | ShoppingListItem): boolean =>
  'deletedAt' in item && item.deletedAt !== undefined;

const describeInventory = (item: PantryInventoryItem): string => [
  `庫存「${item.name}」${amount(item.onHand, item.unit)}`,
  `低於或等於 ${roundStock(item.lowStockAt)} 提醒、補到 ${roundStock(item.restockTo)}`,
  ...(item.location === undefined ? [] : [`放在${item.location}`]),
  ...(item.expiresOn === undefined ? [] : [`到期日 ${item.expiresOn}`]),
].join('，');

const describeShopping = (item: ShoppingListItem): string =>
  `${item.status === 'purchased' ? '已買紀錄' : '待買'}「${item.name}」${amount(item.quantity, item.unit)}`;

const asRow = (value: unknown): Readonly<Record<string, unknown>> => value as Readonly<Record<string, unknown>>;

const tableExists = (database: DatabaseSync, table: string): boolean =>
  database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;

const assertTargetVersion = (database: DatabaseSync): void => {
  const version = readUserVersion(database);
  if (version > SCHEMA_VERSION) {
    throw new LegacyImportError(`主頁資料庫是較新的版本 ${version}，這份程式只認得到 ${SCHEMA_VERSION}。請先更新程式，沒有寫入任何東西。`);
  }
  if (!isSupportedSchemaVersion(version) || !tableExists(database, 'pantry_inventory_items')) {
    throw new LegacyImportError('指定的檔案不是主頁的資料庫，沒有寫入任何東西。');
  }
};

/** With no household given: the only one in the file, or the default of an empty file. */
const chooseTargetHousehold = (inFile: readonly string[], requested: string | undefined): string => {
  if (requested !== undefined) return requested;
  if (inFile.length > 1) {
    throw new LegacyImportError(`主頁資料庫裡有好幾個家庭代號：${inFile.join('、')}。請用 --household 指定要搬進哪一個（一般啟動的主頁用 ${DEFAULT_TARGET_HOUSEHOLD_ID}）。`);
  }
  return inFile[0] ?? DEFAULT_TARGET_HOUSEHOLD_ID;
};

const readTarget = (database: DatabaseSync, requestedHouseholdId: string | undefined): TargetState => {
  assertTargetVersion(database);
  const inventory = database.prepare('SELECT payload FROM pantry_inventory_items ORDER BY entry_order').all()
    .map(row => JSON.parse(String(asRow(row).payload)) as PantryInventoryItem);
  const shopping = database.prepare('SELECT payload FROM shopping_list_items ORDER BY entry_order').all()
    .map(row => JSON.parse(String(asRow(row).payload)) as ShoppingListItem);
  const households = [...new Set([...inventory, ...shopping].map(item => item.householdId))].sort();
  const householdId = chooseTargetHousehold(households, requestedHouseholdId);
  const imported = !tableExists(database, 'legacy_import_records') ? [] : database.prepare([
    'SELECT source_surface AS surface, source_household_id AS sourceHouseholdId, source_item_id AS sourceId,',
    'action, item_id AS itemId, source_file AS sourceFile, source_payload AS sourcePayload',
    'FROM legacy_import_records WHERE household_id = ?',
  ].join(' ')).all(householdId) as unknown as ImportRecordRow[];
  return {
    householdId,
    inventory: inventory.filter(item => item.householdId === householdId),
    shopping: shopping.filter(item => item.householdId === householdId),
    imported,
    otherHouseholds: households.filter(id => id !== householdId).map(id => ({
      householdId: id,
      inventory: inventory.filter(item => item.householdId === id && item.deletedAt === undefined).length,
    })),
  };
};

/** An item the main page has, or will have once this import is written. */
interface Tracked<T> {
  item: T;
  /** The old page it comes from in this run; undefined for what the main page already had. */
  readonly origin: LegacySourceKind | undefined;
  merged: boolean;
}

/** Where the product of an old record is on the main page after this import. */
type ProductLocation =
  | { readonly state: 'known'; readonly itemId: string }
  | { readonly state: 'undecided' }
  | { readonly state: 'none' };

const planLegacyImport = (
  { targetFilePath, sources, unit, sameName, itemChoices = new Map() }:
    Omit<LegacyImportOptions, 'sources'> & { readonly sources: readonly LegacySource[] },
  target: TargetState,
  now: number,
): Plan => {
  const inventory = new Map<string, Tracked<PantryInventoryItem>>(
    target.inventory.map(item => [item.itemId, { item, origin: undefined, merged: false }]),
  );
  const shopping = new Map<string, Tracked<ShoppingListItem>>(
    target.shopping.map(item => [item.itemId, { item, origin: undefined, merged: false }]),
  );
  const imported = new Map(target.imported.map(row => [recordKey(row.surface, row.sourceHouseholdId, row.sourceId), row]));
  const products = new Map<string, ProductLocation>();
  const importRecords: ImportRecordRow[] = [];
  const entries: LegacyImportEntry[] = [];
  const codes = new Set<string>();

  const newItemId = <T>({ surface, householdId, sourceId }: LegacyRecord<T>): string =>
    canonicalMigrationTargetId(surface, householdId, sourceId);

  const codeOf = <T>(record: LegacyRecord<T>): string => {
    const code = newItemId(record).slice(4, 12);
    codes.add(code);
    return code;
  };

  const note = <T>(
    record: LegacyRecord<T>, action: LegacyImportAction, description: string, notes: readonly string[],
  ): void => {
    entries.push({
      code: codeOf(record), action, kind: record.kind, surface: record.surface, sourceId: record.sourceId, description, notes,
    });
  };

  const remember = <T>(source: LegacySource, record: LegacyRecord<T>, action: 'added' | 'merged', itemId: string): void => {
    importRecords.push({
      surface: record.surface, sourceHouseholdId: record.householdId, sourceId: record.sourceId,
      action, itemId, sourceFile: source.filePath, sourcePayload: record.sourcePayload,
    });
  };

  const choiceFor = <T>(record: LegacyRecord<T>): SameNameChoice | undefined =>
    itemChoices.get(codeOf(record)) ?? sameName;

  /** Where an earlier run put this record, with the reason to skip it now. */
  const findImported = <T>(
    record: LegacyRecord<T>,
    existing: ReadonlyMap<string, { readonly item: PantryInventoryItem | ShoppingListItem }>,
  ): { readonly itemId: string; readonly reason: string } | undefined => {
    const row = imported.get(recordKey(record.surface, record.householdId, record.sourceId));
    // A copy of this very store holds the same rows under the same ids.
    if (row === undefined && record.kind === 'main-page' && existing.has(record.sourceId)) {
      return { itemId: record.sourceId, reason: '主頁已經有同一筆' };
    }
    // Restoring a JSON export loses the import records, but an added item still has its id.
    const itemId = row?.itemId ?? (existing.has(newItemId(record)) ? newItemId(record) : undefined);
    if (itemId === undefined) return undefined;
    const current = existing.get(itemId)?.item;
    return {
      itemId,
      reason: current === undefined || isDeleted(current) ? '之前搬過，之後在主頁移除了'
        : row !== undefined && row.sourcePayload !== record.sourcePayload ? '之前搬過，舊資料後來又改過；需要的話請直接改主頁'
          : '之前搬過了',
    };
  };

  const planInventory = (source: LegacySource, record: LegacyRecord<PantryInventoryItem>): ProductLocation => {
    const description = describeInventory(record.item);
    const earlier = findImported(record, inventory);
    if (earlier !== undefined) {
      note(record, 'skip', description, [earlier.reason]);
      return inventory.get(earlier.itemId)?.item === undefined ? { state: 'none' } : { state: 'known', itemId: earlier.itemId };
    }

    const live = [...inventory.values()].filter(({ item }) => item.deletedAt === undefined);
    // Two rows of one old page were already separate there, for example two expiry dates.
    const matches = live.filter(({ item, origin }) =>
      origin !== record.kind && sameNameKey(item) === sameNameKey(record.item));
    const add = (notes: readonly string[]): ProductLocation => {
      const itemId = newItemId(record);
      inventory.set(itemId, {
        item: { ...record.item, householdId: target.householdId, itemId }, origin: record.kind, merged: false,
      });
      remember(source, record, 'added', itemId);
      note(record, 'add', description, notes);
      return { state: 'known', itemId };
    };

    if (matches.length === 0) {
      const otherUnits = live.filter(({ item, origin }) => origin !== record.kind
        && item.name.trim().toLocaleLowerCase() === record.item.name.toLocaleLowerCase());
      return add(otherUnits.length === 0 ? [] : [
        `主頁已有同名但單位不同的${otherUnits.map(({ item }) => amount(item.onHand, item.unit)).join('、')}，會變成兩筆`,
      ]);
    }

    const stock = `主頁已有「${matches[0]!.item.name}」${matches.map(({ item }) => amount(item.onHand, item.unit)).join('、')}`;
    const choice = choiceFor(record);
    if (choice === 'both') return add([`${stock}，照你的選擇兩筆都留`]);
    const only = matches.length === 1 ? matches[0] : undefined;
    if (choice === 'skip') {
      note(record, 'skip', description, [`${stock}，照你的選擇只留主頁的`]);
      return only === undefined ? { state: 'none' } : { state: 'known', itemId: only.item.itemId };
    }
    if (choice === undefined || only === undefined) {
      note(record, 'undecided', description, [stock, ...(choice === undefined ? [] : ['主頁有好幾筆同名，不知道要加到哪一筆，只能選 skip 或 both'])]);
      return { state: 'undecided' };
    }

    const before = only.item;
    const onHand = roundStock(before.onHand + record.item.onHand);
    const keeps = (label: string, kept: string | undefined, dropped: string | undefined): string[] =>
      dropped === undefined || kept === dropped ? []
        : [kept === undefined ? `主頁沒有${label}，補上 ${dropped}` : `${label}保留主頁的 ${kept}，舊資料的 ${dropped} 不會搬`];
    const location = before.location ?? record.item.location;
    const expiresOn = before.expiresOn ?? record.item.expiresOn;
    only.item = {
      ...before,
      onHand,
      updatedAt: now,
      ...(location === undefined ? {} : { location }),
      ...(expiresOn === undefined ? {} : { expiresOn }),
    };
    only.merged = true;
    remember(source, record, 'merged', before.itemId);
    note(record, 'merge', description, [
      `主頁數量 ${roundStock(before.onHand)} + ${roundStock(record.item.onHand)} = ${amount(onHand, before.unit)}`,
      ...keeps('存放位置', before.location, record.item.location),
      ...keeps('到期日', before.expiresOn, record.item.expiresOn),
    ]);
    return { state: 'known', itemId: before.itemId };
  };

  /** Old records name their product by its old id; an earlier run may have moved it already. */
  const locateProduct = (record: LegacyRecord<ShoppingListItem>): ProductLocation | undefined => {
    const oldId = record.item.inventoryItemId;
    if (oldId === undefined) return undefined;
    const surface: LegacySurface = record.kind === 'main-page' ? 'inventory-shopping' : 'household-inventory';
    const planned = products.get(recordKey(surface, record.householdId, oldId));
    if (planned !== undefined) return planned;
    const itemId = imported.get(recordKey(surface, record.householdId, oldId))?.itemId
      ?? canonicalMigrationTargetId(surface, record.householdId, oldId);
    return inventory.has(itemId) ? { state: 'known', itemId } : { state: 'none' };
  };

  const planPurchase = (source: LegacySource, record: LegacyRecord<ShoppingListItem>): void => {
    const { inventoryItemId: _oldId, ...item } = record.item;
    const product = locateProduct(record);
    const itemId = newItemId(record);
    shopping.set(itemId, {
      item: {
        ...item,
        householdId: target.householdId,
        itemId,
        // Only a purchase that still has its product may stay an automatic one.
        ...(product?.state === 'known' ? { inventoryItemId: product.itemId } : { source: 'manual' as const }),
      },
      origin: record.kind,
      merged: false,
    });
    remember(source, record, 'added', itemId);
    note(record, 'add', describeShopping(record.item), []);
  };

  const planRequest = (source: LegacySource, record: LegacyRecord<ShoppingListItem>): void => {
    const { inventoryItemId: _oldId, ...unlinked } = record.item;
    const location = locateProduct(record);
    const product = location?.state === 'known' ? inventory.get(location.itemId)?.item : undefined;
    const linked = product === undefined || product.deletedAt !== undefined ? undefined : product;
    // The main page shows a linked request under its product's name and unit.
    const item: ShoppingListItem = linked === undefined ? unlinked : { ...unlinked, name: linked.name, unit: linked.unit };
    const description = describeShopping(item);
    if (location?.state === 'undecided') {
      note(record, 'undecided', description, ['它的庫存品項還沒決定怎麼處理，決定後會一起搬']);
      return;
    }

    const open = [...shopping.values()].filter(({ item: request }) => request.status === 'needed');
    const productIsRequested = linked !== undefined && open.some(({ item: request }) => request.inventoryItemId === linked.itemId);
    const add = (notes: readonly string[]): void => {
      const itemId = newItemId(record);
      // The main page allows one open request per product; a second one stands on its own.
      const link = linked === undefined || productIsRequested ? {} : { inventoryItemId: linked.itemId };
      shopping.set(itemId, {
        item: { ...item, householdId: target.householdId, itemId, ...link }, origin: record.kind, merged: false,
      });
      remember(source, record, 'added', itemId);
      note(record, 'add', description, [
        ...notes,
        ...(link.inventoryItemId === undefined ? [] : ['買到後會加回庫存']),
        ...(productIsRequested ? ['這個品項已經有一筆待買，這筆買到後不會加回庫存'] : []),
        ...(location !== undefined && linked === undefined ? ['原本連到的庫存品項沒有搬，買到後不會加回庫存'] : []),
      ]);
    };

    const matches = open.filter(({ item: request, origin }) => origin !== record.kind
      && (sameNameKey(request) === sameNameKey(item) || (linked !== undefined && request.inventoryItemId === linked.itemId)));
    if (matches.length === 0) {
      add([]);
      return;
    }
    const existing = `採購清單已有「${matches[0]!.item.name}」${matches.map(({ item: request }) => amount(request.quantity, request.unit)).join('、')}`;
    const choice = choiceFor(record);
    const only = matches.length === 1 ? matches[0] : undefined;
    if (choice === 'both') {
      add([`${existing}，照你的選擇兩筆都留`]);
    } else if (choice === 'skip') {
      note(record, 'skip', description, [`${existing}，照你的選擇只留主頁的`]);
    } else if (choice === undefined || only === undefined) {
      note(record, 'undecided', description, [existing, ...(choice === undefined ? [] : ['採購清單有好幾筆同名，不知道要加到哪一筆，只能選 skip 或 both'])]);
    } else if (only.item.source === 'inventory') {
      note(record, 'skip', description, [`${existing}，那一筆的數量由庫存自動計算，不能再加`]);
    } else {
      const before = only.item;
      const quantity = roundStock(before.quantity + item.quantity);
      only.item = { ...before, quantity, updatedAt: now };
      only.merged = true;
      remember(source, record, 'merged', before.itemId);
      note(record, 'merge', description, [
        `採購數量 ${roundStock(before.quantity)} + ${roundStock(item.quantity)} = ${amount(quantity, before.unit)}`,
      ]);
    }
  };

  // Products first, so a request can find the item it belongs to.
  for (const source of sources) {
    for (const record of source.inventory) {
      products.set(recordKey(record.surface, record.householdId, record.sourceId), planInventory(source, record));
    }
  }
  for (const source of sources) {
    for (const record of source.shopping) {
      const earlier = findImported(record, shopping);
      if (earlier !== undefined) note(record, 'skip', describeShopping(record.item), [earlier.reason]);
      else if (record.item.status === 'purchased') planPurchase(source, record);
      else planRequest(source, record);
    }
    for (const { kind, surface, sourceId, description, reason } of source.rejected) {
      entries.push({ code: '', action: 'skip', kind, surface, sourceId, description, notes: [reason] });
    }
  }

  const unknownCodes = [...itemChoices.keys()].filter(code => !codes.has(code));
  if (unknownCodes.length > 0) {
    throw new LegacyImportError(`找不到編號 ${unknownCodes.join('、')}。請用預覽裡方括號內的編號。`);
  }

  const inserted = <T>(tracked: ReadonlyMap<string, Tracked<T>>): T[] =>
    [...tracked.values()].filter(({ origin }) => origin !== undefined).map(({ item }) => item);
  const updated = <T>(tracked: ReadonlyMap<string, Tracked<T>>): T[] =>
    [...tracked.values()].filter(({ origin, merged }) => origin === undefined && merged).map(({ item }) => item);
  const insertedInventory = inserted(inventory);
  const requested = new Set([...shopping.values()]
    .filter(({ item }) => item.status === 'needed').map(({ item }) => item.inventoryItemId));
  const count = (action: LegacyImportAction): number => entries.filter(entry => entry.action === action).length;

  return {
    targetFilePath,
    targetHouseholdId: target.householdId,
    targetCounts: {
      inventory: target.inventory.filter(item => item.deletedAt === undefined).length,
      openRequests: target.shopping.filter(item => item.status === 'needed').length,
    },
    otherTargetHouseholds: target.otherHouseholds,
    sources,
    entries,
    counts: { add: count('add'), merge: count('merge'), skip: count('skip'), undecided: count('undecided') },
    autoRequests: insertedInventory
      .filter(item => item.onHand <= item.lowStockAt && !requested.has(item.itemId))
      .map(item => ({ name: item.name, unit: item.unit, quantity: item.restockTo - item.onHand })),
    previewCode: createHash('sha256').update(JSON.stringify([target.householdId, unit, entries])).digest('hex').slice(0, 12),
    insertedInventory,
    updatedInventory: updated(inventory),
    insertedShopping: inserted(shopping),
    updatedShopping: updated(shopping),
    importRecords,
  };
};

const readSources = ({ sources, unit, sourceHouseholdId, targetFilePath }: LegacyImportOptions): LegacySource[] => {
  if (sources.length === 0) throw new LegacyImportError('沒有指定任何舊資料庫。');
  const isTarget = (filePath: string): boolean => {
    const [source, target] = [filePath, targetFilePath].map(path => statSync(path, { throwIfNoEntry: false }));
    return source !== undefined && target !== undefined && source.dev === target.dev && source.ino === target.ino;
  };
  return sources.map(({ kind, filePath }) => {
    if (isTarget(filePath)) {
      throw new LegacyImportError(`${LEGACY_SOURCE_LABELS[kind]}和主頁是同一個檔案，不能搬給自己：${filePath}`);
    }
    return readLegacySource(kind, filePath, { unit, householdId: sourceHouseholdId });
  });
};

const toPreview = ({
  insertedInventory: _a, updatedInventory: _b, insertedShopping: _c, updatedShopping: _d, importRecords: _e, ...preview
}: Plan): LegacyImportPreview => preview;

/** Opens every file read-only and reports what an import would do. */
export const previewLegacyImport = (options: LegacyImportOptions): LegacyImportPreview => {
  const sources = readSources(options);
  const target = readDatabase(options.targetFilePath, TARGET_LABEL, database => readTarget(database, options.targetHouseholdId));
  return toPreview(planLegacyImport({ ...options, sources }, target, (options.now ?? (() => new Date()))().getTime()));
};

/** Kept apart from the regular backups, whose retention would remove it after a week. */
export const importBackupDirectory = (targetFilePath: string): string => join(dirname(targetFilePath), 'before-import');

const writePlan = (database: DatabaseSync, plan: Plan, now: number): void => {
  upgradeSchema(database);
  database.exec(CREATE_IMPORT_RECORDS);
  // Plain inserts: an id that is somehow taken fails the import instead of replacing a row.
  const insertInventory = database.prepare('INSERT INTO pantry_inventory_items (household_id, item_id, payload) VALUES (?, ?, ?)');
  for (const item of plan.insertedInventory) insertInventory.run(item.householdId, item.itemId, JSON.stringify(item));
  const updateInventory = database.prepare('UPDATE pantry_inventory_items SET payload = ? WHERE household_id = ? AND item_id = ?');
  for (const item of plan.updatedInventory) updateInventory.run(JSON.stringify(item), item.householdId, item.itemId);
  const insertShopping = database.prepare([
    'INSERT INTO shopping_list_items (household_id, item_id, source, inventory_item_id, status, payload)',
    'VALUES (?, ?, ?, ?, ?, ?)',
  ].join(' '));
  for (const item of plan.insertedShopping) {
    insertShopping.run(item.householdId, item.itemId, item.source, item.inventoryItemId ?? null, item.status, JSON.stringify(item));
  }
  const updateShopping = database.prepare('UPDATE shopping_list_items SET payload = ? WHERE household_id = ? AND item_id = ?');
  for (const item of plan.updatedShopping) updateShopping.run(JSON.stringify(item), item.householdId, item.itemId);
  const insertRecord = database.prepare([
    'INSERT INTO legacy_import_records (household_id, source_surface, source_household_id, source_item_id,',
    'action, item_id, source_file, source_payload, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ].join(' '));
  for (const row of plan.importRecords) {
    insertRecord.run(
      plan.targetHouseholdId, row.surface, row.sourceHouseholdId, row.sourceId,
      row.action, row.itemId, row.sourceFile, row.sourcePayload, now,
    );
  }
};

/** Writes what `previewLegacyImport` showed, or nothing at all. */
export const applyLegacyImport = (
  options: LegacyImportOptions & { readonly previewCode: string },
): LegacyImportResult => {
  // Same refusals as the preview, before anything is opened for writing.
  previewLegacyImport(options);
  const now = (options.now ?? (() => new Date()))();
  const database = new DatabaseSync(options.targetFilePath, { allowExtension: false, defensive: true, timeout: LOCK_TIMEOUT_MS });
  try {
    // Holding the write lock from here on makes the backup exactly the state the import starts from.
    database.exec('BEGIN IMMEDIATE');
    const plan = planLegacyImport(
      { ...options, sources: readSources(options) }, readTarget(database, options.targetHouseholdId), now.getTime(),
    );
    const preview = toPreview(plan);
    if (plan.importRecords.length === 0) {
      database.exec('ROLLBACK');
      return preview;
    }
    if (plan.previewCode !== options.previewCode) {
      throw new LegacyImportError('預覽之後資料或選項變了，沒有寫入任何東西。請重新預覽，再用新的執行指令。');
    }
    const { snapshotPath: backupPath } = backupInventoryShoppingStore(
      options.targetFilePath,
      importBackupDirectory(options.targetFilePath),
      { keep: Number.MAX_SAFE_INTEGER, now: () => now },
    );
    writePlan(database, plan, now.getTime());
    database.exec('COMMIT');
    return { ...preview, backupPath };
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    if (error instanceof LegacyImportError) throw error;
    throw new LegacyImportError(isDatabaseLocked(error)
      ? '主頁資料庫正被其他程式鎖住，沒有寫入任何東西。請先關掉主頁的伺服器再試。'
      : '搬移沒有完成，主頁資料庫維持原樣。請檢查磁碟空間和檔案權限後再試。');
  } finally {
    database.close();
  }
};
