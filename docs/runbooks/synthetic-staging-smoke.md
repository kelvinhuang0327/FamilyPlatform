# Local Synthetic Staging Smoke

This focused smoke starts the existing Mission service on `127.0.0.1` with an ephemeral port and a temporary SQLite database. It checks a real HTTP response, verifies two synthetic household scopes stay isolated, then exercises the existing SQLite backup and restore APIs. A restore with the wrong backup hash must fail without changing the source database.

Set `FP2_SYNTHETIC_STAGING_ROOT` to an existing private temporary directory owned by the task, then run this single targeted command from the repository root:

```sh
FP2_SYNTHETIC_STAGING_ROOT=/absolute/path/to/private-temp \
  node_modules/.bin/tsx --test packages/migration/test/synthetic-staging-smoke.test.ts
```

Expected output includes one passing test named `local synthetic staging smoke keeps household data isolated and SQLite recovery safe`, plus a `SYNTHETIC_STAGING_TEMP_PATHS` line listing the test-owned paths removed by the test.

This verifies local synthetic behavior only. It does not contact remote staging, use real household data or credentials, or deploy anything. The `/mission` response is an observed healthy HTTP route; this service does not expose a dedicated readiness endpoint.
