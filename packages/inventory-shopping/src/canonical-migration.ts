import { createHash } from 'node:crypto';
import { isValidHouseholdInventoryDate } from '@family-platform/domain';
import type { PantryInventoryItem, ShoppingListItem } from '@family-platform/domain';
import type { InventoryShoppingRepository } from './repository.js';

/**
 * F2: canonical-surface data migration design + synthetic rehearsal.
 *
 * F1 default: `/inventory-shopping` is the main surface. That default can
 * still be reversed, so this module keeps both directions and never touches
 * a real database on its own:
 *
 * - `planCanonicalMigration` is pure: it turns source records from the
 *   non-canonical surface(s) into deterministic target records plus an
 *   explicit issue list. Lossy field drops are blocking issues unless the
 *   caller acknowledges them in the policy; nothing is silently defaulted.
 * - `rehearseCanonicalMigration` applies a plan to a caller-supplied sink
 *   (an in-memory store, or a synthetic inventory-shopping repository).
 *   Target ids are derived deterministically from the source identity, so
 *   re-running the same plan inserts nothing the second time (idempotent),
 *   and a pre-existing different record under the same id is reported as a
 *   conflict instead of being overwritten.
 *
 * Running this against production data needs a separate, approved migration
 * run. See
 * docs/runbooks/canonical-inventory-migration.md.
 */

export type CanonicalMigrationDirection =
  | 'household-surfaces-to-inventory-shopping'
  | 'inventory-shopping-to-household-surfaces';

/** Structural mirror of the household-inventory record (packages/migration). */
export interface HouseholdInventorySourceRecord {
  readonly id: string;
  readonly householdId: string;
  readonly name: string;
  readonly location?: string;
  readonly quantity: number;
  readonly minimumQuantity: number;
  readonly expiresOn?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Structural mirror of the household-shopping-list record (packages/migration). */
export interface HouseholdShoppingSourceRecord {
  readonly id: string;
  readonly householdId: string;
  readonly sourceInventoryItemId: string | null;
  readonly itemName: string;
  readonly requestedQuantity: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CanonicalMigrationPolicy {
  /**
   * Unit assigned to records whose source surface has no unit concept.
   * Required (no silent default) when migrating household surfaces into
   * inventory-shopping.
   */
  readonly defaultUnit?: string;
  /**
   * How the inventory-shopping restock target is derived from a household
   * inventory record, which only knows quantity/minimumQuantity. Required
   * in that direction; must yield a value above minimumQuantity.
   */
  readonly deriveRestockTo?: (record: HouseholdInventorySourceRecord) => number;
  /**
   * Field names the caller accepts losing: 'unit'/'restockTo'/'status'/
   * 'purchasedAt'/'deletedAt' towards household surfaces ('deletedAt' leaves
   * deleted items behind). Nothing is lost towards inventory-shopping.
   * Unacknowledged lossy fields block the plan.
   */
  readonly acknowledgedLossyFields?: readonly string[];
}

export interface CanonicalMigrationInput {
  readonly direction: CanonicalMigrationDirection;
  readonly householdId: string;
  readonly policy?: CanonicalMigrationPolicy;
  readonly householdInventory?: readonly HouseholdInventorySourceRecord[];
  readonly householdShopping?: readonly HouseholdShoppingSourceRecord[];
  readonly inventoryShoppingInventory?: readonly PantryInventoryItem[];
  readonly inventoryShoppingShopping?: readonly ShoppingListItem[];
}

export type CanonicalMigrationIssueCode =
  | 'invalid_record'
  | 'duplicate_source_id'
  | 'unknown_linked_inventory'
  | 'unacknowledged_lossy_field'
  | 'missing_policy'
  | 'possible_duplicate_name';

export interface CanonicalMigrationIssue {
  readonly code: CanonicalMigrationIssueCode;
  /** Blocking issues make the plan non-applyable; warnings do not. */
  readonly blocking: boolean;
  readonly sourceSurface: string;
  readonly sourceId: string;
  readonly detail: string;
}

export interface CanonicalMigrationPlan {
  readonly direction: CanonicalMigrationDirection;
  readonly householdId: string;
  readonly applyable: boolean;
  readonly issues: readonly CanonicalMigrationIssue[];
  /** Target records when the canonical surface is inventory-shopping. */
  readonly inventoryItems: readonly PantryInventoryItem[];
  readonly shoppingItems: readonly ShoppingListItem[];
  /** Target records when the canonical surfaces are the household pair. */
  readonly householdInventoryItems: readonly HouseholdInventorySourceRecord[];
  readonly householdShoppingItems: readonly HouseholdShoppingSourceRecord[];
  /** Deterministic digest of the target records; equal plans hash equal. */
  readonly planDigest: string;
}

/** Deterministic target id for a source record, stable across re-runs. */
export const canonicalMigrationTargetId = (
  sourceSurface: string,
  householdId: string,
  sourceId: string,
): string => `mig-${createHash('sha256')
  .update(`${sourceSurface}\0${householdId}\0${sourceId}`)
  .digest('hex')
  .slice(0, 32)}`;

const isFiniteNonNegative = (value: number): boolean =>
  Number.isFinite(value) && value >= 0;

/** `location` and `expiresOn` exist on both sides and are carried over as they are. */
const storageDetails = (
  { location, expiresOn }: { readonly location?: string; readonly expiresOn?: string },
): { readonly location?: string; readonly expiresOn?: string } => ({
  ...(location === undefined ? {} : { location }),
  ...(expiresOn === undefined ? {} : { expiresOn }),
});

const hasValidStorageDetails = (
  { location, expiresOn }: { readonly location?: string; readonly expiresOn?: string },
): boolean => (location === undefined || location.trim() !== '')
  && (expiresOn === undefined || isValidHouseholdInventoryDate(expiresOn));

const digestOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

const byId = <T extends { readonly itemId?: string; readonly id?: string }>(a: T, b: T): number =>
  String(a.itemId ?? a.id).localeCompare(String(b.itemId ?? b.id));

export function planCanonicalMigration(input: CanonicalMigrationInput): CanonicalMigrationPlan {
  const issues: CanonicalMigrationIssue[] = [];
  const acknowledged = new Set(input.policy?.acknowledgedLossyFields ?? []);
  const inventoryItems: PantryInventoryItem[] = [];
  const shoppingItems: ShoppingListItem[] = [];
  const householdInventoryItems: HouseholdInventorySourceRecord[] = [];
  const householdShoppingItems: HouseholdShoppingSourceRecord[] = [];

  const issue = (
    code: CanonicalMigrationIssueCode,
    blocking: boolean,
    sourceSurface: string,
    sourceId: string,
    detail: string,
  ): void => {
    issues.push({ code, blocking, sourceSurface, sourceId, detail });
  };

  const lossy = (sourceSurface: string, sourceId: string, field: string): void => {
    if (!acknowledged.has(field)) {
      issue('unacknowledged_lossy_field', true, sourceSurface, sourceId,
        `Field "${field}" has no equivalent on the canonical surface and would be dropped; acknowledge it in the policy to proceed.`);
    }
  };

  const seenSourceIds = new Set<string>();
  const claimSourceId = (sourceSurface: string, sourceId: string): boolean => {
    const key = `${sourceSurface}\0${sourceId}`;
    if (seenSourceIds.has(key)) {
      issue('duplicate_source_id', true, sourceSurface, sourceId,
        'The same source id appears more than once; refusing to guess which record wins.');
      return false;
    }
    seenSourceIds.add(key);
    return true;
  };

  // Same display name on both sides is a possible duplicate a human must
  // resolve; the plan keeps both records and warns instead of merging.
  const warnOnNameCollisions = (
    entries: readonly { surface: string; id: string; name: string }[],
  ): void => {
    const byName = new Map<string, { surface: string; id: string }[]>();
    for (const entry of entries) {
      const key = entry.name.trim().toLowerCase();
      byName.set(key, [...(byName.get(key) ?? []), entry]);
    }
    for (const [name, group] of byName) {
      if (group.length > 1 && new Set(group.map(entry => entry.surface)).size > 1) {
        for (const entry of group) {
          issue('possible_duplicate_name', false, entry.surface, entry.id,
            `"${name}" exists on more than one surface; records are kept separate pending a human merge decision.`);
        }
      }
    }
  };

  if (input.direction === 'household-surfaces-to-inventory-shopping') {
    const { defaultUnit, deriveRestockTo } = input.policy ?? {};
    const inventoryIdBySourceId = new Map<string, string>();

    for (const record of input.householdInventory ?? []) {
      const surface = 'household-inventory';
      if (!claimSourceId(surface, record.id)) continue;
      if (record.householdId !== input.householdId || record.name.trim() === ''
        || !isFiniteNonNegative(record.quantity)
        || !isFiniteNonNegative(record.minimumQuantity)
        || !hasValidStorageDetails(record)) {
        issue('invalid_record', true, surface, record.id,
          'Record is outside the target household or has an empty name / invalid quantity, location, or expiry date.');
        continue;
      }
      if (defaultUnit === undefined || defaultUnit.trim() === '') {
        issue('missing_policy', true, surface, record.id,
          'policy.defaultUnit is required: household inventory has no unit concept.');
        continue;
      }
      const restockTo = deriveRestockTo?.(record);
      if (restockTo === undefined || !Number.isFinite(restockTo)
        || restockTo <= record.minimumQuantity) {
        issue('missing_policy', true, surface, record.id,
          'policy.deriveRestockTo must yield a finite value above minimumQuantity.');
        continue;
      }
      const itemId = canonicalMigrationTargetId(surface, input.householdId, record.id);
      inventoryIdBySourceId.set(record.id, itemId);
      inventoryItems.push({
        householdId: input.householdId,
        itemId,
        name: record.name,
        unit: defaultUnit,
        onHand: record.quantity,
        lowStockAt: record.minimumQuantity,
        restockTo,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        ...storageDetails(record),
      });
    }

    for (const record of input.householdShopping ?? []) {
      const surface = 'household-shopping-list';
      if (!claimSourceId(surface, record.id)) continue;
      if (record.householdId !== input.householdId || record.itemName.trim() === ''
        || !Number.isFinite(record.requestedQuantity) || record.requestedQuantity <= 0) {
        issue('invalid_record', true, surface, record.id,
          'Record is outside the target household or has an empty name / invalid quantity.');
        continue;
      }
      if (defaultUnit === undefined || defaultUnit.trim() === '') {
        issue('missing_policy', true, surface, record.id,
          'policy.defaultUnit is required: household shopping has no unit concept.');
        continue;
      }
      let inventoryItemId: string | undefined;
      if (record.sourceInventoryItemId !== null) {
        inventoryItemId = inventoryIdBySourceId.get(record.sourceInventoryItemId);
        if (inventoryItemId === undefined) {
          issue('unknown_linked_inventory', true, surface, record.id,
            `Linked inventory record "${record.sourceInventoryItemId}" is not part of this plan.`);
          continue;
        }
      }
      shoppingItems.push({
        householdId: input.householdId,
        itemId: canonicalMigrationTargetId(surface, input.householdId, record.id),
        name: record.itemName,
        unit: defaultUnit,
        quantity: record.requestedQuantity,
        source: 'manual',
        ...(inventoryItemId === undefined ? {} : { inventoryItemId }),
        status: 'needed',
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    }

    warnOnNameCollisions([
      ...(input.householdInventory ?? []).map(r => ({ surface: 'household-inventory', id: r.id, name: r.name })),
      ...(input.inventoryShoppingInventory ?? []).map(r => ({ surface: 'inventory-shopping', id: r.itemId, name: r.name })),
    ]);
  } else {
    const inventoryIdBySourceId = new Map<string, string>();
    const deletedSourceIds = new Set<string>();

    for (const record of input.inventoryShoppingInventory ?? []) {
      const surface = 'inventory-shopping';
      if (!claimSourceId(surface, record.itemId)) continue;
      if (record.householdId !== input.householdId || record.name.trim() === ''
        || !isFiniteNonNegative(record.onHand)
        || !isFiniteNonNegative(record.lowStockAt)
        || !hasValidStorageDetails(record)) {
        issue('invalid_record', true, surface, record.itemId,
          'Record is outside the target household or has an empty name / invalid quantity, location, or expiry date.');
        continue;
      }
      if (record.deletedAt !== undefined) {
        lossy(surface, record.itemId, 'deletedAt');
        deletedSourceIds.add(record.itemId);
        continue;
      }
      lossy(surface, record.itemId, 'unit');
      lossy(surface, record.itemId, 'restockTo');
      const id = canonicalMigrationTargetId(surface, input.householdId, record.itemId);
      inventoryIdBySourceId.set(record.itemId, id);
      householdInventoryItems.push({
        id,
        householdId: input.householdId,
        name: record.name,
        quantity: record.onHand,
        minimumQuantity: record.lowStockAt,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        ...storageDetails(record),
      });
    }

    for (const record of input.inventoryShoppingShopping ?? []) {
      const surface = 'inventory-shopping-shopping';
      if (!claimSourceId(surface, record.itemId)) continue;
      if (record.householdId !== input.householdId || record.name.trim() === ''
        || !Number.isFinite(record.quantity) || record.quantity <= 0) {
        issue('invalid_record', true, surface, record.itemId,
          'Record is outside the target household or has an empty name / invalid quantity.');
        continue;
      }
      lossy(surface, record.itemId, 'unit');
      if (record.status !== 'needed') lossy(surface, record.itemId, 'status');
      if (record.purchasedAt !== undefined) lossy(surface, record.itemId, 'purchasedAt');
      let sourceInventoryItemId: string | null = null;
      if (record.inventoryItemId !== undefined) {
        const linked = inventoryIdBySourceId.get(record.inventoryItemId);
        if (linked === undefined && !deletedSourceIds.has(record.inventoryItemId)) {
          issue('unknown_linked_inventory', true, surface, record.itemId,
            `Linked inventory record "${record.inventoryItemId}" is not part of this plan.`);
          continue;
        }
        sourceInventoryItemId = linked ?? null;
      }
      householdShoppingItems.push({
        id: canonicalMigrationTargetId(surface, input.householdId, record.itemId),
        householdId: input.householdId,
        sourceInventoryItemId,
        itemName: record.name,
        requestedQuantity: record.quantity,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    }

    warnOnNameCollisions([
      ...(input.inventoryShoppingInventory ?? []).map(r => ({ surface: 'inventory-shopping', id: r.itemId, name: r.name })),
      ...(input.householdInventory ?? []).map(r => ({ surface: 'household-inventory', id: r.id, name: r.name })),
    ]);
  }

  inventoryItems.sort(byId);
  shoppingItems.sort(byId);
  householdInventoryItems.sort(byId);
  householdShoppingItems.sort(byId);
  issues.sort((a, b) =>
    `${a.sourceSurface}\0${a.sourceId}\0${a.code}\0${a.detail}`
      .localeCompare(`${b.sourceSurface}\0${b.sourceId}\0${b.code}\0${b.detail}`));

  const planDigest = digestOf({
    direction: input.direction,
    householdId: input.householdId,
    inventoryItems,
    shoppingItems,
    householdInventoryItems,
    householdShoppingItems,
  });

  return {
    direction: input.direction,
    householdId: input.householdId,
    applyable: !issues.some(entry => entry.blocking),
    issues,
    inventoryItems,
    shoppingItems,
    householdInventoryItems,
    householdShoppingItems,
    planDigest,
  };
}

export interface CanonicalMigrationRehearsalSink {
  getInventoryItem(householdId: string, itemId: string): PantryInventoryItem | undefined;
  putInventoryItem(item: PantryInventoryItem): void;
  getShoppingItem(householdId: string, itemId: string): ShoppingListItem | undefined;
  putShoppingItem(item: ShoppingListItem): void;
  getHouseholdInventoryItem(id: string): HouseholdInventorySourceRecord | undefined;
  putHouseholdInventoryItem(item: HouseholdInventorySourceRecord): void;
  getHouseholdShoppingItem(id: string): HouseholdShoppingSourceRecord | undefined;
  putHouseholdShoppingItem(item: HouseholdShoppingSourceRecord): void;
}

export interface CanonicalMigrationRehearsalResult {
  readonly inserted: number;
  readonly skippedIdentical: number;
  readonly conflicts: readonly string[];
  readonly planDigest: string;
}

/** In-memory sink for synthetic rehearsals; holds no real data. */
export function createInMemoryCanonicalMigrationSink(): CanonicalMigrationRehearsalSink & {
  snapshot(): string;
} {
  const inventory = new Map<string, PantryInventoryItem>();
  const shopping = new Map<string, ShoppingListItem>();
  const householdInventory = new Map<string, HouseholdInventorySourceRecord>();
  const householdShopping = new Map<string, HouseholdShoppingSourceRecord>();
  return {
    getInventoryItem: (householdId, itemId) => inventory.get(`${householdId}\0${itemId}`),
    putInventoryItem: item => { inventory.set(`${item.householdId}\0${item.itemId}`, item); },
    getShoppingItem: (householdId, itemId) => shopping.get(`${householdId}\0${itemId}`),
    putShoppingItem: item => { shopping.set(`${item.householdId}\0${item.itemId}`, item); },
    getHouseholdInventoryItem: id => householdInventory.get(id),
    putHouseholdInventoryItem: item => { householdInventory.set(item.id, item); },
    getHouseholdShoppingItem: id => householdShopping.get(id),
    putHouseholdShoppingItem: item => { householdShopping.set(item.id, item); },
    snapshot: () => digestOf({
      inventory: [...inventory.values()].sort(byId),
      shopping: [...shopping.values()].sort(byId),
      householdInventory: [...householdInventory.values()].sort(byId),
      householdShopping: [...householdShopping.values()].sort(byId),
    }),
  };
}

/**
 * Sink backed by an inventory-shopping repository. For rehearsals pass a
 * synthetic repository (e.g. `:memory:` or a throwaway file); this adapter
 * exists so the rehearsal exercises the real store shape and its unique
 * open-linked-product index.
 */
export function createRepositoryCanonicalMigrationSink(
  repository: InventoryShoppingRepository,
): CanonicalMigrationRehearsalSink {
  const unsupported = (): never => {
    throw new Error('Household-surface targets have no repository sink; use the in-memory sink for rehearsal.');
  };
  return {
    getInventoryItem: (householdId, itemId) =>
      // A deleted item still holds its id: report it as a conflict instead of bringing it back.
      repository.transaction(tx => tx.findInventoryItem(householdId, itemId)
        ?? tx.findDeletedInventoryItem(householdId, itemId)),
    putInventoryItem: item => repository.transaction(tx => tx.saveInventoryItem(item)),
    getShoppingItem: (householdId, itemId) =>
      repository.transaction(tx => tx.findShoppingItem(householdId, itemId)),
    putShoppingItem: item => repository.transaction(tx => tx.saveShoppingItem(item)),
    getHouseholdInventoryItem: unsupported,
    putHouseholdInventoryItem: unsupported,
    getHouseholdShoppingItem: unsupported,
    putHouseholdShoppingItem: unsupported,
  };
}

/**
 * Apply a plan to a rehearsal sink. Idempotent: identical existing records
 * are skipped, differing records under a planned id are conflicts and are
 * never overwritten. Throws when the plan has blocking issues.
 */
export function rehearseCanonicalMigration(
  plan: CanonicalMigrationPlan,
  sink: CanonicalMigrationRehearsalSink,
): CanonicalMigrationRehearsalResult {
  if (!plan.applyable) {
    const blocking = plan.issues.filter(entry => entry.blocking);
    throw new Error(
      `Canonical migration plan is not applyable (${blocking.length} blocking issue(s)): `
      + blocking.map(entry => `${entry.code} ${entry.sourceSurface}/${entry.sourceId}`).join(', '),
    );
  }

  let inserted = 0;
  let skippedIdentical = 0;
  const conflicts: string[] = [];

  const apply = <T>(
    label: string,
    existing: T | undefined,
    planned: T,
    put: (item: T) => void,
  ): void => {
    if (existing === undefined) {
      put(planned);
      inserted += 1;
    } else if (digestOf(existing) === digestOf(planned)) {
      skippedIdentical += 1;
    } else {
      conflicts.push(label);
    }
  };

  for (const item of plan.inventoryItems) {
    apply(`inventory/${item.itemId}`,
      sink.getInventoryItem(item.householdId, item.itemId), item,
      value => sink.putInventoryItem(value));
  }
  for (const item of plan.shoppingItems) {
    apply(`shopping/${item.itemId}`,
      sink.getShoppingItem(item.householdId, item.itemId), item,
      value => sink.putShoppingItem(value));
  }
  for (const item of plan.householdInventoryItems) {
    apply(`household-inventory/${item.id}`,
      sink.getHouseholdInventoryItem(item.id), item,
      value => sink.putHouseholdInventoryItem(value));
  }
  for (const item of plan.householdShoppingItems) {
    apply(`household-shopping/${item.id}`,
      sink.getHouseholdShoppingItem(item.id), item,
      value => sink.putHouseholdShoppingItem(value));
  }

  return { inserted, skippedIdentical, conflicts, planDigest: plan.planDigest };
}
