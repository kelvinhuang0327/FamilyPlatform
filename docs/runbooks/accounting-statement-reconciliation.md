# Statement reconciliation (bank CSV/XLSX/PDF, declared standard, Backup v2)

Open **Accounting → Import CSV/XLSX/PDF Statement**, choose a statement file, enter its transaction currency and the reconciliation fields, then preview. The preview shows opening balance, total deposits/withdrawals, expected closing balance, source closing balance, and `source - expected` difference.

Bank-header statement imports (CSV, XLSX, or PDF) require a matching trusted reconciliation before committing. Standard-format statements and Backup v2 imports reconcile the same way when the caller declares a scope and opening/closing balances; without a declaration they report `reconciliation_not_requested` and claim no verification. Both `mismatch` and `insufficient_data` block the server-side plan, including callers using the generic Accounting plan/commit path. The client cannot supply a computed status or replace the saved preview with a commit request. Changing currency or reconciliation fields in the UI clears the preview and requires a new one.

## Scope and source evidence

- Enter one local account identifier, one uppercase three-letter currency, an inclusive `YYYY-MM-DD` transaction period, opening balance before the first transaction, and closing balance after the last transaction. No account identity is guessed from the bank label.
- Bank CSV requires date, summary, withdrawal, and deposit headers (`交易日期`, `摘要`, `提款`, `存款`). Optional `餘額` values are retained and checked against the cumulative expected balance. The first inconsistent row is reported at its physical source starting line, including blank lines and quoted multiline records.
- Optional account columns `帳戶`, `帳號`, or `accountId`, and currency columns `幣別` or `currency`, must agree with the declared scope. When absent, the explicit scope declaration binds the entire CSV. Mixed or out-of-scope rows block import; their amounts are not reported as a valid scoped total.
- Transactions must appear in ascending date order and lie inside the declared period. A rejected or unparsed row prevents a successful reconciliation. A row cannot have both a positive deposit and a positive withdrawal.
- Money accepts complete decimal values with at most two decimal places and conventional grouped thousands. Arithmetic uses integer hundredths; values or intermediate results that cannot survive the canonical numeric representation exactly are rejected. No rounding or currency conversion occurs.
- Missing scope or endpoints produces `insufficient_data`, never `matched`. A nonzero closing difference or any inconsistent available row balance produces `mismatch`.
- Bank-header XLSX/PDF rows are parsed as strictly as bank CSV (exact hundredths, one positive side, retained running balance/account/currency/reference). Standard CSV/XLSX/PDF and Backup v2 keep their existing import paths and reconcile only under a declared scope; Backup v2 transactions carry no per-row account/currency, so the declared scope binds every accepted transaction.

An opening balance is reconciliation evidence, not a new income transaction. The existing ledger net total remains a total of committed transactions. Available source running balances and the declared statement scope are retained with the canonical imported transactions.

## API example

`POST /accounting/statement/preview` accepts the existing `fileName` and `contentBase64`, plus an optional input object:

```json
{
  "accountId": "synthetic-account-a",
  "currency": "TWD",
  "periodStart": "2025-10-01",
  "periodEnd": "2025-10-31",
  "openingBalance": "1000",
  "closingBalance": "1150"
}
```

Put that object in the request's `reconciliation` field. The synthetic source may be:

```csv
交易日期,摘要,提款,存款,餘額,帳戶,幣別
114/10/03,synthetic deposit,,200,1200,synthetic-account-a,TWD
114/10/04,synthetic withdrawal,50,,1150,synthetic-account-a,TWD
```

The response includes a server-computed `reconciliation` object with `required`, `status`, scope, totals, endpoints, difference, checked row count, optional first mismatch, and bounded reason codes. `POST /accounting/statement/commit` still accepts only `previewSessionId` and `currency`. A non-ready plan returns HTTP 409 `plan_not_ready`; injected proof fields return HTTP 400 `invalid_request`.

Bank CSV file fingerprints include the declared account/currency/period scope so new scoped imports do not share an import run across different declarations. A replay with the same file and scope remains idempotent. Commit also checks the original bytes-only fingerprint: a historical unscoped import of that same file returns `existing` with zero new rows. It keeps the historical metadata and does not assign or rewrite its scope.

## Cross-file possible duplicate reminders

A reconciled bank CSV preview compares every accepted transaction with the active household ledger's explicitly scoped imported transactions. It groups by account, currency, date, direction and exact amount, then compares available transaction references and descriptions. Optional reference headers are `交易編號`, `交易序號`, `參考編號`, `referenceId` or `transactionId`; references are retained in canonical transactions and survive SQLite reopen. Different explicit references keep same-date/same-amount transactions separate. Matching references can produce a reminder even if the description changed. Without matching references, different non-empty descriptions stay separate; matching or incomplete details remain a suspicion requiring human judgment.

The preview reports `duplicateCheck.status`, `possibleDuplicateCount`, and up to 20 representative source-row/previous-source matches. Its match fingerprint includes all matches, including those outside the displayed subset. `no_candidates` means no suspicion was found in comparable scoped records; it does not claim that historical unscoped or manual transactions were checked. Bank/account labels are never guessed to be account identifiers. Unsupported or unreconciled sources report `not_checked`.

Possible duplicates leave every source row intact and disable commit until the user checks **已核對疑似重複提醒，仍匯入全部交易**. The user can cancel the preview or correct the file and preview again. Cancellation clears the client preview and does not submit transactions; saved unused preview sessions keep their existing expiry. Confirmation imports every accepted row, including the warned rows. Nothing is silently dropped or merged.

`POST /accounting/statement/commit` additionally accepts the optional boolean `acknowledgePossibleDuplicates`. Missing or false confirmation returns HTTP 409 `duplicate_confirmation_required` without consuming the preview, allowing an explicit retry. Strings or injected duplicate proofs return HTTP 400. A generic plan path without confirmation is also blocked. Confirmation does not bypass reconciliation, currency binding or household authorization.

The server refreshes ledger comparisons before planning and binds acknowledgement to the saved match set. New matches require a new preview. Commit repeats the comparison inside the repository transaction; a changed match set aborts all writes. Exact same-file/same-scope replay keeps its existing zero-new-row behavior, including renamed uploads. Changes to file bytes that retain the same transactions produce cross-file reminders. The feature performs no automatic transaction deletion or cross-file merge.

## Phase 1 acceptance (merged baseline)

Focused tests use generated CSV and isolated in-memory/temporary SQLite repositories. They cover arithmetic, missing evidence, physical row diagnosis, scope isolation, HTTP tampering, generic plan bypass, zero ledger writes during preview, replay, SQLite reopen, and inline script syntax.

The approved candidate passed 17 new focused cases and 85 focused/adjacent regression cases. Formal build and typecheck passed in all three workspaces. Actual Chrome/Playwright verification passed 14 separately recorded cases using desktop and 390px mobile viewports: file upload and explicit commit, mismatch/insufficient states, physical row diagnosis, scope isolation, client tampering, zero ledger writes during preview, reload, full surface/repository/server restart, and same-file replay. Browser-origin attack requests are labelled separately from UI interactions in the evidence report.

Verification used only synthetic fixtures and an isolated browser profile. Test servers, browsers and generated SQLite fixtures were closed and removed; the candidate and evidence are retained. Phase 1 was subsequently fast-forwarded to local main at `ea7b94d` after explicit approval; its exact merged tree passed 85/85 focused regression cases. It was not pushed or deployed.

## Phase 2 candidate verification

The isolated cross-file reminder implementation passes 17 new synthetic focused cases and 163 focused/adjacent regression cases, including the request adapter. Direct in-memory and SQLite atomic-commit tests prove that a changed match set aborts all writes; persisted references and saved warning sessions survive repository reopen. Formal build and typecheck passed in all three workspaces. Actual Chrome/Playwright verification passed 17 separately recorded cases on desktop and 390px mobile, including real uploads/clicks, cancellation/retry, explicit all-row confirmation, same-amount/different-reference transactions, account/currency isolation, forged client proof, two-page stale-preview rejection, SQLite/surface/server restart, reload and exact-file replay. Browser-origin attack requests are separately labelled from UI interactions.

The browser and HTTP server were closed, and their owned process/port checks passed. Worktrees, evidence and owned directories are retained. Phase 2 remains an isolated candidate and is not merged, pushed or deployed.
