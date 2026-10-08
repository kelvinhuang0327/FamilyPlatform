# Bank CSV reconciliation

Open **Accounting → Import CSV/XLSX/PDF Statement**, choose a bank CSV, enter its transaction currency and the reconciliation fields, then preview. The preview shows opening balance, total deposits/withdrawals, expected closing balance, source closing balance, and `source - expected` difference.

Bank CSV imports now require a matching trusted reconciliation before committing. Both `mismatch` and `insufficient_data` block the server-side plan, including callers using the generic Accounting plan/commit path. The client cannot supply a computed status or replace the saved preview with a commit request. Changing currency or reconciliation fields in the UI clears the preview and requires a new one.

## Scope and source evidence

- Enter one local account identifier, one uppercase three-letter currency, an inclusive `YYYY-MM-DD` transaction period, opening balance before the first transaction, and closing balance after the last transaction. No account identity is guessed from the bank label.
- Bank CSV requires date, summary, withdrawal, and deposit headers (`交易日期`, `摘要`, `提款`, `存款`). Optional `餘額` values are retained and checked against the cumulative expected balance. The first inconsistent row is reported at its physical source starting line, including blank lines and quoted multiline records.
- Optional account columns `帳戶`, `帳號`, or `accountId`, and currency columns `幣別` or `currency`, must agree with the declared scope. When absent, the explicit scope declaration binds the entire CSV. Mixed or out-of-scope rows block import; their amounts are not reported as a valid scoped total.
- Transactions must appear in ascending date order and lie inside the declared period. A rejected or unparsed row prevents a successful reconciliation. A row cannot have both a positive deposit and a positive withdrawal.
- Money accepts complete decimal values with at most two decimal places and conventional grouped thousands. Arithmetic uses integer hundredths; values or intermediate results that cannot survive the canonical numeric representation exactly are rejected. No rounding or currency conversion occurs.
- Missing scope or endpoints produces `insufficient_data`, never `matched`. A nonzero closing difference or any inconsistent available row balance produces `mismatch`.
- Standard CSV, XLSX, PDF and Backup v2 imports retain their existing import paths. Their statement preview explicitly reports that this bank CSV reconciliation slice has not verified them.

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

Bank CSV file fingerprints include the declared account/currency/period scope so new scoped imports do not share an import run across different declarations. A replay with the same file and scope remains idempotent. Commit also checks the original bytes-only fingerprint: a historical unscoped import of that same file returns `existing` with zero new rows. It keeps the historical metadata and does not assign or rewrite its scope. Cross-file transaction duplicate detection is outside this phase.

## Candidate verification boundary

Focused tests use generated CSV and isolated in-memory/temporary SQLite repositories. They cover arithmetic, missing evidence, physical row diagnosis, scope isolation, HTTP tampering, generic plan bypass, zero ledger writes during preview, replay, SQLite reopen, and inline script syntax.

The approved candidate passed 17 new focused cases and 85 focused/adjacent regression cases. Formal build and typecheck passed in all three workspaces. Actual Chrome/Playwright verification passed 14 separately recorded cases using desktop and 390px mobile viewports: file upload and explicit commit, mismatch/insufficient states, physical row diagnosis, scope isolation, client tampering, zero ledger writes during preview, reload, full surface/repository/server restart, and same-file replay. Browser-origin attack requests are labelled separately from UI interactions in the evidence report.

Verification used only synthetic fixtures and an isolated browser profile. Test servers, browsers and generated SQLite fixtures were closed and removed; the candidate and evidence are retained. This candidate is not merged, pushed or deployed.
