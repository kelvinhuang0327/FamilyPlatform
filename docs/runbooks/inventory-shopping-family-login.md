# 庫存與採購清單：家人登入和手機連線

這份說明讓家人用自己的帳號，在家裡的手機上開啟 `/inventory-shopping`。
所有指令都在 repo 根目錄執行。

不需要登入的本機示範不受影響：`npm run demo:inventory-shopping` 仍然只有
這台電腦能開，也不用設定任何東西。

## 1. 建立成員

```sh
npm run members:inventory-shopping -- add --members-file .runtime/inventory-shopping/members.json
```

指令會逐項詢問帳號、顯示名稱、家庭代號、角色和密碼。

- **家庭代號**：直接按 Enter 用 `local-household`，也就是目前示範模式存資料的
  家庭。填別的代號會看到另一份空的清單。
- **角色**：`editor` 可以修改，也可以幫同一個家庭的人解除登入鎖定；`viewer` 只能查看。
- **密碼**：至少 8 個字，只能在終端機輸入，畫面不會顯示。

設定檔只存 scrypt 雜湊，權限必須剛好是 `0600`，否則伺服器拒絕啟動。
放在 `.runtime/` 底下就不會進版控；請不要複製到 repo 的其他位置或傳給別人。

其他指令（後面都要加 `--members-file <路徑>`）：

| 指令 | 作用 |
| --- | --- |
| `list` | 列出成員，不顯示雜湊 |
| `reset-password <帳號>` | 重設密碼，這個人所有裝置立即要重新登入 |
| `disable <帳號>` | 停用，已登入的裝置立即失效 |
| `enable <帳號>` | 重新啟用，並設定新密碼 |
| `locked` | 列出被鎖住的帳號和剩餘時間 |
| `unlock <帳號>` | 立刻解除鎖定，密碼不變 |

伺服器執行中也可以改，不用重新啟動。改角色請直接編輯設定檔的 `role`
（`editor` 或 `viewer`），存檔後確認權限仍是 `0600`。

## 2. 準備憑證

憑證由你自己準備，程式不會產生或下載。手機要信任這張憑證，而且憑證要包含
手機實際輸入的位址。以 [mkcert](https://github.com/FiloSottile/mkcert) 為例，
假設這台 Mac 在家裡的 IP 是 `192.168.1.20`：

```sh
brew install mkcert
mkcert -install
mkdir -p .runtime/tls
mkcert -cert-file .runtime/tls/cert.pem -key-file .runtime/tls/key.pem 192.168.1.20
chmod 600 .runtime/tls/key.pem
```

- 請在路由器把這台 Mac 的 IP 設成固定，否則 IP 改變後要重做憑證。
- `mkcert -CAROOT` 會顯示根憑證的資料夾。只把其中的 `rootCA.pem` 傳到手機。
  **`rootCA-key.pem` 絕對不可以傳出去**：拿到它的人可以冒充任何網站。
- 私鑰如果其他使用者讀得到，或和憑證不是同一組，伺服器會拒絕啟動。

手機信任根憑證（每支手機一次）：

- **iPhone**：用 AirDrop 傳 `rootCA.pem`，到「設定 > 一般 > VPN 與裝置管理」
  安裝描述檔，再到「設定 > 一般 > 關於本機 > 憑證信任設定」開啟信任。
- **Android**：在系統設定搜尋「CA 憑證」，選擇 `rootCA.pem` 安裝。

## 3. 啟動

更新程式後第一次啟動前，先執行 `npm run backup:inventory-shopping`。

```sh
npm run serve:inventory-shopping -- \
  --host 0.0.0.0 \
  --members-file .runtime/inventory-shopping/members.json \
  --tls-cert .runtime/tls/cert.pem \
  --tls-key .runtime/tls/key.pem
```

只要 `--host` 不是本機位址，缺少成員設定或 TLS 就會拒絕啟動，並列出缺什麼。
同一個連接埠不能同時開示範模式，要先關掉它。

## 4. 手機連線

1. 手機連到和 Mac 同一個 Wi-Fi。
2. 開啟啟動時印出的手機網址，例如
   `https://192.168.1.20:4174/inventory-shopping`。一定要輸入 `https://`。
3. 用自己的帳號登入。登入有效 12 小時，伺服器重新啟動也要重新登入。

連不上時：

| 狀況 | 處理 |
| --- | --- |
| 一直轉圈或無法連線 | 在 macOS 防火牆允許 Node 接收連線；確認手機沒有連到訪客網路 |
| 出現憑證警告 | 不要略過。確認網址的 IP 有寫在憑證裡，而且手機已信任根憑證 |
| 「登入失敗太多次」 | 請家人解除，見下一節；或等 15 分鐘 |
| 「目前無法登入」 | 成員設定檔讀不到、格式錯誤或權限不是 `0600` |

不要在路由器開放或轉送這個連接埠；這個登入只為家裡的網路設計。

## 5. 解除登入鎖定

同一個帳號 15 分鐘內打錯 5 次密碼，會鎖住 15 分鐘。不用重新啟動伺服器，
有兩種方法可以馬上解除。解除前請先確認是本人打錯。

- **網頁**：用 `editor` 帳號登入，頁面上方會出現「登入被鎖住的家人」，按
  「解除鎖定」。只看得到、也只能解除自己家庭的帳號。
- **這台電腦**（所有人都被鎖住時也能用；伺服器要開著）：

  ```sh
  npm run members:inventory-shopping -- locked --members-file .runtime/inventory-shopping/members.json
  npm run members:inventory-shopping -- unlock kid --members-file .runtime/inventory-shopping/members.json
  ```

解除不會改密碼。忘記密碼要用 `reset-password`；重設密碼不會解除鎖定，所以
被鎖住時兩個都要做。

同一台裝置 15 分鐘內累計打錯 20 次（不分帳號），那台裝置也會鎖住 15 分鐘。
這一層不能提早解除，也不會出現在清單上：解除帳號後還是出現「登入失敗太多次」，
就換一台裝置，或等 15 分鐘。

伺服器執行時，成員設定檔旁邊會多一個 `members.json.control.json`（權限 `0600`），
指令靠它連到伺服器。伺服器停止時會自動刪除，不要複製或傳給別人。

## 6. 操作紀錄

預設寫在 `.runtime/inventory-shopping/audit.jsonl`（權限 `0600`，可用
`--audit-log` 改位置）。每行一筆 JSON：時間、帳號、家庭、角色、動作、
允許或拒絕、拒絕原因和品項代號；登入紀錄另有裝置位址。解除鎖定記為
`member.unlock`，`targetMemberId` 是被解除的帳號；用指令解除時 `address` 是
`members-command`。

- 不記密碼、cookie 或表單內容。帳號不存在時，只記成 `null`，不記對方輸入了什麼。
- 寫到 10 MB 就換新檔。寫滿的檔案改名成 `audit.jsonl.000001-3fa9c1` 這種格式，
  數字越大越新，權限不變。最多保留 5 份，更舊的會**永久刪除**，總共約 60 MB。
- 要留更久，啟動時加 `--audit-keep <份數>`（1 到 100）或 `--audit-max-mb <大小>`
  （1 到 1024）。把份數調低，下次啟動就會刪掉多出來的舊檔。
- 從舊到新看全部紀錄：`cat .runtime/inventory-shopping/audit.jsonl.0* .runtime/inventory-shopping/audit.jsonl`

## 尚未驗證

真實手機連線和手機安裝根憑證的步驟還沒有實際測過（NOT RUN）。
