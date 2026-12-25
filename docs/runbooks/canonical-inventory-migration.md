# Canonical inventory/shopping migration: design + synthetic rehearsal (F2)

Status: **design and rehearsal only.** F1 — which of the three surfaces is
canonical (`/inventory-shopping`, `/inventory`, `/shopping-list`; see
`inventory-shopping-product-boundary.md`) — defaults to `/inventory-shopping`
and can still be changed. Nothing here reads or writes real household data or
deletes a surface. Implementation:
`packages/inventory-shopping/src/canonical-migration.ts`, covered by
`packages/inventory-shopping/test/canonical-migration-csrf.test.ts` and, from
a real `/inventory` store to the page, by
`packages/migration/test/inventory-shopping-shell-integration.test.ts`.

## Design

Migration is split into a pure **plan** and an **apply** step so the whole
change can be reviewed before anything is written:

1. `planCanonicalMigration(input)` takes source records from the
   non-canonical surface(s), a target household, and an explicit policy. It
   returns deterministic target records, a `planDigest` (equal plans hash
   equal regardless of source order), and an issue list. It performs no I/O.
2. `rehearseCanonicalMigration(plan, sink)` applies a plan to a
   caller-supplied sink. For rehearsals the sink is in-memory or a synthetic
   (`:memory:` / throwaway) inventory-shopping repository. Target ids are
   `mig-<sha256(sourceSurface, householdId, sourceId)>`, so re-running the
   same plan inserts nothing the second time (**idempotent**), identical
   records are skipped, and a different record already sitting under a
   planned id is reported as a conflict and **never overwritten**.

Both directions stay supported while the default can still be changed:

| Direction | Inventory mapping | Shopping mapping | Lossy fields (blocking unless acknowledged) |
| --- | --- | --- | --- |
| household surfaces → inventory-shopping | `quantity→onHand`, `minimumQuantity→lowStockAt`, unit from `policy.defaultUnit`, `restockTo` from `policy.deriveRestockTo` | `itemName→name`, `requestedQuantity→quantity`, link remapped to the migrated inventory id, status `needed` | none; `location` and `expiresOn` are carried over |
| inventory-shopping → household surfaces | `onHand→quantity`, `lowStockAt→minimumQuantity`, `location` and `expiresOn` carried over | `name→itemName`, `quantity→requestedQuantity`, link remapped | `unit`, `restockTo`, non-`needed` `status`, `purchasedAt` |

Rules that keep the rehearsal honest:

- **No silent defaults.** The household surfaces have no unit or restock
  target; migrating into inventory-shopping requires `policy.defaultUnit`
  and `policy.deriveRestockTo` (which must yield a value above
  `minimumQuantity`), otherwise the plan is blocked with `missing_policy`.
- **Lossy drops are blocking** (`unacknowledged_lossy_field`) until the
  caller lists the field in `policy.acknowledgedLossyFields`. Only the
  direction away from `/inventory-shopping` still loses anything (`unit`,
  `restockTo`, purchase history).
- **Unsafe input is refused, not guessed:** duplicate source ids, records
  from another household, empty names, invalid quantities or expiry dates,
  blank locations, and shopping records linked to inventory outside the plan
  all block the plan.
- **Same name on two surfaces** (case/whitespace-insensitive) produces a
  non-blocking `possible_duplicate_name` warning and keeps both records;
  merging duplicates is a human decision, not a migration side effect.

## Synthetic rehearsal (what is verified today)

Table-driven tests rehearse both directions on synthetic records only:

- first apply inserts, second apply inserts 0 and skips all as identical,
  with an unchanged state snapshot;
- the same holds against a synthetic SQLite repository, including its
  unique open-linked-product index;
- a squatted/conflicting target id is reported and left untouched;
- every blocking-issue class above refuses to apply.

## Before any real migration (post-F1 checklist)

1. Confirm that `/inventory-shopping` stays the main surface; if it changes,
   update the product-boundary note in the same change.
2. Decide the `defaultUnit` / `deriveRestockTo` policy with real data in
   view.
3. Back up every source database (`npm run backup:inventory-shopping` and
   the household-surface equivalents), then run the plan against a copy and
   review `issues` + `planDigest` before applying.
4. Apply while the surfaces are not serving writes, so low-stock
   synchronisation cannot race the migrated linked shopping items; verify
   counts and spot-check records, then re-run the plan to confirm the
   second run inserts 0.
5. Keep the non-canonical surfaces read-only until verification passes;
   deletion is a separate, later decision.

## F4 note: CSRF token

The inventory-shopping surface now requires a CSRF token on every POST
(promotion-checklist item 3, token half; TLS is still outstanding before
any non-loopback binding). One synchronizer token per surface instance is
embedded as a hidden `csrfToken` field in every POST form and mirrored in
an `HttpOnly; SameSite=Strict` cookie scoped to `/inventory-shopping`; a
POST whose form token or cookie is missing or wrong is rejected with 403
before any mutation, in addition to the existing cross-site/origin checks.
This supersedes the "No CSRF token" bullet in
`inventory-shopping-product-boundary.md`, which should be updated when that
note is next touched.
