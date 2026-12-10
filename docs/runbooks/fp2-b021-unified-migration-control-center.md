# FP2-B021 Unified Family Migration Control Center Demo Runbook

## Overview

This runbook guides engineers and evaluators through a deterministic 3–5 minute demonstration of the **Unified Family Migration Control Center**, including the **B023 Unified Migration Readiness Decision Panel**. The Control Center reports Accounting, Gallery, and Housekeeping capabilities on `/demo` and `/demo/status.json`.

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

## 4. Unified Migration Readiness Decision Panel (B023)

The Control Center contains a deterministic readiness decision surface near the top of `/demo` and within `/demo/status.json`:

The readiness decision evaluates Accounting and Gallery. The capability matrix also reports five Housekeeping checks executed against a temporary synthetic SQLite database. A Housekeeping failure lowers implemented-scope completion and appears in `missingOrFailedChecks`.

### Decision States
- **`READY`**: All implemented-scope automated checks pass. No required data missing; no privacy, safety, restart, or replay boundary failed.
- **`BLOCKED`**: One or more `BLOCKER` findings exist. Migration execution cannot proceed safely.
- **`REVIEW_REQUIRED`**: Zero `BLOCKER` findings exist, but one or more `WARNING` findings require operator review (e.g. unresolved album/tag references or model retraining MAE regression).

### Decision Precedence
```text
1 or more BLOCKER findings       → BLOCKED
0 BLOCKERs, 1+ WARNING findings   → REVIEW_REQUIRED
0 BLOCKERs, 0 WARNING findings    → READY
```

### Readiness Finding Schema (`readiness` in `/demo/status.json`)
```json
{
  "readiness": {
    "decision": "REVIEW_REQUIRED",
    "blockerCount": 0,
    "warningCount": 3,
    "infoCount": 0,
    "findings": [
      {
        "id": "gallery_migration_reference_integrity_album_references_resolved_failed",
        "source": "gallery-migration",
        "severity": "WARNING",
        "title": "Gallery Preview Review Required: Album References Resolved",
        "reason": "Gallery backup v2 preview check 'album_references_resolved' in section 'Reference Integrity' did not pass verification.",
        "nextAction": "Review unresolved gallery album references resolved before executing import.",
        "relatedCheck": "album_references_resolved",
        "detailHtmlPath": "/demo/gallery-migration",
        "detailJsonPath": "/demo/gallery-migration.json"
      }
    ]
  }
}
```

---

## 5. 3–5 Minute Demonstration Order

Follow these steps during the demonstration:

1. **Start the Launcher**: Execute `npm run demo:accounting-outcomes` and verify startup logs.
2. **Open Control Center**: Navigate browser or HTTP client to `http://127.0.0.1:<PORT>/demo`.
3. **Inspect Readiness Panel** to confirm `[READY] READY TO PROCEED` on the default synthetic data and locate findings and next actions for other outcomes.
4. **Explain Executive Summary**: Point out the distinction between **Implemented-Scope Completion** and **Declared-Roadmap Completion**, noting that readiness does not authorize production deployment or imply 100% roadmap completion.
5. **Explain Accounting Migration**: Review accepted vs rejected transactions and SQLite committed ledger rows.
6. **Explain Accounting Forecast**: Present selected exponential smoothing grid alpha, forecast MAE, and sMAPE.
7. **Explain Retraining Comparison**: Highlight 12-month original vs 18-month retrained holdout evaluation and retraining classification.
8. **Explain Gallery Backup Validation**: Review total media count, accepted/rejected counts, and privacy exclusions.
9. **Explain Gallery Content-Addressed Commit**: Highlight SHA-256 object key addressing, deduplicated object storage, and byte totals.
10. **Explain Restart & Replay**: Demonstrate that SQLite database reopen and same-source replay execute with zero additional inserts.
11. **Explain Rollback Audit**: Show durable audit status and shared object retention during rollback.
12. **Explain Capability Completion Matrix**: Review the capability matrix showing completed vs not-started items.
13. **Navigate Detailed Routes**:
    - Open `/demo/accounting-outcomes` to inspect detailed Accounting outcomes.
    - Open `/demo/gallery-import` to inspect detailed Gallery import ledger and object hashes.
14. **Stop Server Cleanly**: Press `Ctrl+C` (or send `SIGINT`/`SIGTERM`) to trigger graceful shutdown.

---

## 6. Expected Key Metrics

The default synthetic evaluation produces these results.

- Readiness is `READY` with 0 blockers and 0 warnings.
- Accounting accepts 3 transactions, selects forecast alpha 0.70, and classifies retraining as `equal`.
- Gallery previews 10 items, accepts 5, and imports 4 unique objects.
- Housekeeping passes 5/5 checks covering preview, commit and readback, restart, replay, and session image exclusion.
- Implemented-scope completion is 100% (63/63 checks).
- Declared roadmap completion is 72.7% (8/11 capabilities).

---

## 7. Synthetic Data & Privacy Warning

> The Control Center uses generated fixtures, including temporary databases and files for persistence checks. The reports exclude real user data, financial credentials, personal photos, face descriptors, GPS coordinates, and filesystem paths.

---

## 8. Graceful Shutdown

Server stops cleanly upon `SIGINT` / `SIGTERM`:

```text
Received SIGINT, shutting down Accounting Outcome Lab Demo Server...
```

---

## 9. Troubleshooting

### Port Collision
If `PORT` environment variable is set to a bound port:
```bash
PORT=0 npm run demo:accounting-outcomes
```

### Node Version Mismatch
If `node:sqlite` or `DatabaseSync` is missing, ensure Node v24.18.0 is active:
```bash
nvm use 24.18.0
```

---

## 10. One-Command Migration Readiness Session (FP2-B024)

### Overview
Operators can run a single command from the repository root to execute runtime preflight, start the Migration Control Center, perform eight-route validation, inspect readiness decisions, and generate an ignored machine-readable snapshot.

### Basic Interactive Command
```bash
npm run migration:readiness
```
Starts the Control Center server on loopback (`127.0.0.1`) with an ephemeral port, verifies all eight demo routes, prints readiness findings and URLs, generates `.runtime/migration-readiness/latest.json`, and keeps the server running until `Ctrl-C` (`SIGINT`) or `SIGTERM`.

### Check-Only Mode (CI / Verification)
```bash
npm run migration:readiness -- --check
```
Executes runtime preflight, route validation, decision evaluation, writes `.runtime/migration-readiness/latest.json`, stops the server cleanly, and exits immediately.

### Strict Check Mode
```bash
npm run migration:readiness -- --check --strict
```
Enforces a non-zero exit code (5) if the readiness decision is `REVIEW_REQUIRED` (in addition to `BLOCKED`).

### JSON Output Mode
```bash
npm run migration:readiness -- --check --json
```
Outputs machine-readable JSON directly to `stdout` with no decorative log text, suitable for automated tooling.

### Output Snapshot
The current readiness session state is saved to:
```text
.runtime/migration-readiness/latest.json
```
This snapshot file is automatically ignored by Git and is written atomically using a temporary file rename process.

### Exit Codes
- `0`: Success / Readiness `READY` or `REVIEW_REQUIRED` (default mode)
- `2`: Runtime preflight failure (Node.js version mismatch, missing `node:sqlite`, or non-loopback host binding)
- `3`: Server startup failure (e.g. occupied port conflict)
- `4`: Route verification failure (one or more of the eight demo routes failed)
- `5`: Readiness `BLOCKED` (or `REVIEW_REQUIRED` under `--strict`)
- `6`: Unexpected internal error or atomic snapshot write failure

### Common Troubleshooting & Error Resolution
1. **Wrong Node Version (Exit Code 2)**:
   Ensure Node `v24.18.0` is active:
   ```bash
   nvm use 24.18.0
   ```
2. **Port Occupied Conflict (Exit Code 3)**:
   Specify an ephemeral or alternate port:
   ```bash
   npm run migration:readiness -- --port 0
   ```
3. **Readiness BLOCKED (Exit Code 5)**:
   Inspect findings in `.runtime/migration-readiness/latest.json` or terminal output to resolve blocker conditions.
4. **Malformed Route Response (Exit Code 4)**:
   Verify that all eight required subsystem endpoints return expected HTTP 200 responses and JSON/HTML structures.

---

## 11. One-Command Isolated Migration Rehearsal (FP2-B027)

### Overview
Operators can run a single command from the repository root to execute a complete, isolated end-to-end migration rehearsal inside a disposable sandbox under `.runtime/migration-rehearsal/work/<RUN_ID>/`.

### Basic Rehearsal Command
```bash
npm run migration:rehearse -- --check
```
Evaluates live readiness (`READY` required), initializes an isolated task-owned sandbox, executes Accounting and Gallery migrations, verifies restart persistence, replay idempotency, rollback restoration, and cleanup. It also runs five Housekeeping migration checks against a synthetic Backup v2 in a private temporary SQLite database. Exit `0` requires every rehearsal stage, source invariance, sandbox cleanup, and atomic `latest.json` publication to pass. Cleanup or report publication failure returns exit `8`. A failed Housekeeping check keeps exit `9` as the primary cause; its cleanup result is reported in a separate stage.

### JSON Output Mode
```bash
npm run migration:rehearse -- --json --check -s
```
Outputs machine-readable JSON directly to `stdout`.

### Rehearsal Summary Snapshot
The summary of the latest rehearsal is written atomically to:
```text
.runtime/migration-rehearsal/latest.json
```

The result and CLI output include an `exitCode` and named stages for source invariance, sandbox cleanup, and report publication. `sourceInvariantPassed` is true only after the invariant has run and passed; the stage is `skipped` when an earlier failure prevents that check. A failed report write or rename removes the current run's temporary report and preserves the previous `latest.json`.

### Exit Codes
- `0`: Rehearsal complete (all checks passed)
- `2`: Runtime or readiness preflight failure (e.g. readiness decision is not READY)
- `3`: Sandbox boundary or setup failure (path traversal or symlink escape)
- `4`: Accounting rehearsal failure
- `5`: Gallery rehearsal failure
- `6`: Replay / idempotency failure
- `7`: Rollback / restart persistence failure
- `8`: Cleanup / report / internal failure
- `9`: Housekeeping rehearsal failure
