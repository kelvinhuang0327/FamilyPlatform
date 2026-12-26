# Family Platform

This repository is the new-system workspace for Family Platform. Its first bounded
capability reads the Accounting portion of a legacy Family Platform Backup v2
object and produces a deterministic, household-scoped migration preview.

The preview is deliberately side-effect free. It does not write business data,
open browser storage, call a network, create a database, or import records.

## Commands

Requires Node 24 (see `.nvmrc`; `engines` in `package.json` is `>=24 <25`).

```sh
npm ci
npm test
npm run typecheck
npm run build
```

CI runs the same typecheck, test, and build commands on pushes to `main` and
on pull requests (`.github/workflows/ci.yml`).

See the [documentation index](docs/README.md) for package roles, architecture
decisions (ADR), and runbooks.

## Accounting preview

`previewAccountingBackup(input, householdId)` validates an in-memory Backup v2
object, accepts valid accounting records, reports invalid and duplicate records,
and flags every accepted transaction as needing a future currency mapping.

Idempotency keys use:

```text
family-platform:v2:<householdId>:<entityType>:<legacyId>
```

Only stable identifiers and scope appear in the key. Descriptions, account
numbers, and other source content are excluded.

## Inventory and shopping list

Run the local inventory and shopping workflow with:

```sh
npm run demo:inventory-shopping
```

Open `http://127.0.0.1:4174/inventory-shopping`. Inventory at or below its
low-stock threshold is added to the shopping list automatically. Purchasing
that entry raises stock to its restock target. Items can carry a storage
location and an expiry date; the top of the page lists what has expired or
expires within 5 days, and one press takes used stock off. Manual shopping
items can be created, searched, edited, purchased, and removed. A purchase or a
use can be undone for 10 minutes, and a deleted item can be brought back for 30
days. The list shows the last 30 days of purchases, 20 to a page. The local demo
stores data in an ignored SQLite file under `.runtime/inventory-shopping/`.

### 把舊頁的資料搬到主頁

舊的 `/inventory` 和 `/shopping-list` 各有自己的資料庫。三個步驟搬進主頁：

1. **預覽**（不會寫入任何東西）：

   ```sh
   npm run import:legacy-inventory
   ```

   會列出要新增、合併、略過、要你決定的每一筆和原因。主頁已有同名同單位的品項時
   預設不搬，用 `--same-name skip|merge|both` 全部一起決定，或用
   `--item <編號>=<做法>` 逐筆決定，再預覽一次。
2. **執行**：關掉正在執行的伺服器，貼上預覽最後印出的指令。它會先備份主頁資料庫，
   再一次寫完；中途失敗就完全不變。預覽後資料有變動會拒絕執行。
3. **檢查**：打開主頁看結果。不對的話，貼上執行後印出的還原指令。

舊資料庫只會讀取，不會改也不會刪。重複執行不會多出資料。所有選項：
`npm run import:legacy-inventory -- --help`；規則說明：
[搬移規則](docs/runbooks/canonical-inventory-migration.md#搬移指令)。

To let family members sign in from their phones, see
[the family login runbook](docs/runbooks/inventory-shopping-family-login.md).
