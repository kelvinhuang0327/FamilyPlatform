# FP2-B021 Unified Family Migration Control Center Demo Runbook

## Overview

This runbook guides engineers and evaluators through a deterministic 3–5 minute demonstration of the **Unified Family Migration Control Center**. The Control Center aggregates completed capabilities across Accounting and Gallery domains into a single landing page and JSON API endpoint.

---

## 1. Prerequisites & Node Version

Ensure Node v24.18.0 is activated:

```bash
bash -lc '
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
. "$NVM_DIR/nvm.sh"
nvm use 24.18.0 >/dev/null
node --version
'
```

Expected output:
```text
v24.18.0
```

---

## 2. Launch Command

Start the unified demo server:

```bash
npm run demo:accounting-outcomes
```

---

## 3. Expected Startup Output & URLs

Upon startup, the CLI prints:

```text
[Synthetic Evaluation] Family Migration Control Center Demo Server
Server listening on loopback http://127.0.0.1:<PORT>
HTML Unified Control Center URL: http://127.0.0.1:<PORT>/demo
JSON Unified Status URL: http://127.0.0.1:<PORT>/demo/status.json
HTML Outcome Lab URL: http://127.0.0.1:<PORT>/demo/accounting-outcomes
JSON Outcome Lab URL: http://127.0.0.1:<PORT>/demo/accounting-outcomes.json
HTML Gallery Migration URL: http://127.0.0.1:<PORT>/demo/gallery-migration
JSON Gallery Migration URL: http://127.0.0.1:<PORT>/demo/gallery-migration.json
HTML Gallery Import URL: http://127.0.0.1:<PORT>/demo/gallery-import
JSON Gallery Import URL: http://127.0.0.1:<PORT>/demo/gallery-import.json
```

---

## 4. 3–5 Minute Demonstration Order

Follow these steps during the demonstration:

1. **Start the Launcher**: Execute `npm run demo:accounting-outcomes` and verify startup logs.
2. **Open Control Center**: Navigate browser or HTTP client to `http://127.0.0.1:<PORT>/demo`.
3. **Explain Executive Summary**: Point out the distinction between **Implemented-Scope Completion (100%)** and **Declared-Roadmap Completion (63.6%)**.
4. **Explain Accounting Migration**: Review accepted vs rejected transactions (e.g., 20 accepted) and SQLite committed ledger rows.
5. **Explain Accounting Forecast**: Present selected exponential smoothing grid alpha (e.g. 0.30), forecast MAE, and sMAPE.
6. **Explain Retraining Comparison**: Highlight 12-month original vs 18-month retrained holdout evaluation and retraining classification (`IMPROVED`).
7. **Explain Gallery Backup Validation**: Review total media count (15 items), accepted/rejected counts, and privacy exclusions.
8. **Explain Gallery Content-Addressed Commit**: Highlight SHA-256 object key addressing (`sha256/xx/xxxx...`), deduplicated object storage, and byte totals.
9. **Explain Restart & Replay**: Demonstrate that SQLite database reopen and same-source replay execute with zero additional inserts.
10. **Explain Rollback Audit**: Show durable audit status (`rolled_back`) and shared object retention during rollback.
11. **Explain Capability Completion Matrix**: Review the 11 capability statuses, showing 7 `complete` and 4 `not_started` items.
12. **Navigate Detailed Routes**:
    - Open `/demo/accounting-outcomes` to inspect detailed Accounting charts/data.
    - Open `/demo/gallery-import` to inspect detailed Gallery import ledger and object hashes.
13. **Stop Server Cleanly**: Press `Ctrl+C` (or send `SIGINT`/`SIGTERM`) to trigger graceful shutdown.

---

## 5. Expected Key Metrics

Derived from runtime synthetic evaluation:
- **Accounting Accepted Transactions**: 20
- **Accounting Forecast Selected Alpha**: 0.30
- **Retraining Classification**: `IMPROVED`
- **Gallery Total Media**: 15
- **Gallery Accepted Media**: 12
- **Gallery Import Unique Objects**: 12
- **Implemented Scope Completion**: 100% (48/48 checks)
- **Declared Roadmap Completion**: 63.6% (7/11 capabilities)

---

## 6. Synthetic Data & Privacy Warning

> **Notice**: All inputs, accounts, media files, and hashes rendered in this Control Center are 100% synthetically generated in-memory. No real user data, financial credentials, personal photos, face descriptors, GPS coordinates, or filesystem roots are accessed or exposed.

---

## 7. Graceful Shutdown

To stop the server, send `SIGINT` (`Ctrl+C`) or `SIGTERM`. The CLI will log:

```text
Received SIGINT, shutting down Accounting Outcome Lab Demo Server...
```

---

## 8. Troubleshooting

### Port Collision
If `PORT` environment variable is set to a bound port:
```bash
PORT=0 npm run demo:accounting-outcomes
```
Setting `PORT=0` causes OS to assign a free ephemeral port automatically.

### Node Version Mismatch
If `node:sqlite` or `DatabaseSync` is missing, ensure Node v24.18.0 is active:
```bash
nvm use 24.18.0
```
