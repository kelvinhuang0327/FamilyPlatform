# Canonical inventory/shopping migration

Status: **the import command exists; no real data has been moved.** The
command (FP-I4) is described first, the design and rehearsal it builds on (F2)
after it. F1 — which of the three surfaces is
canonical (`/inventory-shopping`, `/inventory`, `/shopping-list`; see
`inventory-shopping-product-boundary.md`) — defaults to `/inventory-shopping`
and can still be changed. Nothing here deletes a surface. Implementation of
the design:
`packages/inventory-shopping/src/canonical-migration.ts`, covered by
`packages/inventory-shopping/test/canonical-migration-csrf.test.ts` and, from
a real `/inventory` store to the page, by
`packages/migration/test/inventory-shopping-shell-integration.test.ts`.

## 搬移指令

`npm run import:legacy-inventory` 把舊頁的資料搬進主頁，三個步驟寫在
[README](../../README.md#把舊頁的資料搬到主頁)。不加 `--apply` 只會預覽。
程式在 `packages/inventory-shopping/src/legacy-import*.ts`。

| 來源 | 預設位置 | 認得的版本 |
| --- | --- | --- |
| `/inventory` | `packages/migration/.runtime/fp2-b096-household-inventory/household-inventory.sqlite` | 1 |
| `/shopping-list` | `packages/migration/.runtime/fp2-b097-household-shopping-list/household-shopping-list.sqlite` | 1、2 |
| 另一份主頁資料庫，例如別的資料夾或備份檔 | 沒有，要用 `--main-page-db` 指定 | 1 到 4 |

前兩個也會找 repo 根目錄的 `.runtime/`。只要指定了任何一個檔案，就只搬指定的。

每一筆的處理規則：

- **新增**：主頁沒有同名同單位的品項。舊頁沒有單位，一律用 `--unit`（預設「個」）；
  補貨目標用最低數量加 1。同名不同單位會變成另一筆，預覽會提醒。
- **要你決定**：主頁已有同名同單位的（不分大小寫、忽略前後空白）。預設不搬，其他筆
  照樣可以先搬。`skip` 只留主頁的；`merge` 把舊數量加進主頁那筆，存放位置和到期日以主頁
  為準，主頁空白才補上；`both` 兩筆都留。主頁有好幾筆同名時不能 `merge`。
- **同一個舊頁裡的同名品項**本來就是分開的（例如兩個到期日），會照樣分開搬。
- **略過**：之前搬過的（就算後來在主頁改過或刪除），以及缺少必要欄位、數量或日期不正確、
  文字太長的。原因會逐筆列出，需要的話請在主頁手動新增。
- **待買項目**跟著它的庫存品項走，買到後會加回庫存。庫存品項還沒決定時，它也會等。
- 整個檔案的版本或欄位不認得、檔案被鎖住，或主頁資料庫的版本較新時，什麼都不做。

搬進來的品項低於或等於低庫存門檻時，打開主頁會自動加入採購清單，預覽會先列出。舊頁是
「低於」才算，所以剛好等於最低數量的品項，搬完會多出一筆採購。

執行時先鎖住主頁資料庫，確認結果和預覽相同，再備份到同資料夾的 `before-import/`（不會被
平常的備份輪替刪掉），最後在一個交易裡寫完，版本升級也在同一個交易。每筆的來源（檔案、
原編號、原始內容、時間）記在主頁資料庫的 `legacy_import_records`。JSON 匯出不含這個表：
從匯出檔重建之後，新增過的仍然認得，合併過的會再列為要你決定，請選 `skip`。

家庭代號：Family Home 用 `household-1`，一般啟動的主頁用 `local-household`。主頁資料庫只有
一個家庭時就搬進那個家庭，空的用 `local-household`，有好幾個時要用 `--household` 指定。

由 `packages/inventory-shopping/test/legacy-import.test.ts` 和
`packages/migration/test/legacy-inventory-import.test.ts` 驗證，只用合成資料。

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

The import command covers steps 2 to 4 for the inventory-shopping direction.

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
