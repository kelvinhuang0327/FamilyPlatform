# AGENTS.md

給 Codex／Claude Code 等 coding agent 的規則。提示詞寫「須使用 /fable-method」時，指的就是下面這一節。

## /fable-method

1. 一個 PR 修掉整類問題，不只修單一案例。
2. 用表格驅動測試涵蓋整類案例。
3. CI 綠燈是唯一的驗收標準。
4. 不開只有文件、只有釘選雜湊或只有逐項 verifier 的 PR。

最小文件治理、最大實作，不新增沒有意義的檢核。

## 指令（與 `.github/workflows/ci.yml` 相同；Node 24，見 `.nvmrc`）

- 安裝：`npm ci`
- 型別檢查：`npm run typecheck`
- 測試：`npm test`（各 workspace 的 `tsx --test test/*.test.ts`）
- Build：`npm run build`
- 沒有 lint、e2e 或測試資料庫。

## 必知事項

- CI 在測試後檢查 `git status --porcelain` 必須為空：測試不可修改或新增任何追蹤中的檔案。
- 執行期資料（SQLite、rehearsal 輸出）寫在 gitignore 的 `.runtime/`，不進版控。
- Workspaces：`packages/domain`、`packages/inventory-shopping`、`packages/migration`；測試放在各 package 的 `test/`。
