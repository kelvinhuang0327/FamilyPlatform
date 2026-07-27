# ADR 0012: Accounting Node HTTP loopback end-to-end demo

- Status: accepted
- Date: 2026-07-27

## Context

ADR 0011 established `createAccountingNodeHttpServer` as the framework-free Node
HTTP server bridge that exposes the B008 `handleAccountingHttpRequest` contract
adapter over real loopback HTTP sockets.

This ADR defines the end-to-end loopback HTTP demo for Accounting migration.
It verifies the full socket-to-core vertical slice over real loopback HTTP
without third-party HTTP frameworks, external networks, fixed ports, persistent
storage, or credential exposure.

## Decision

`runAccountingNodeHttpDemo` in `packages/migration/src/accounting/node-http-demo.ts`
implements the end-to-end loopback HTTP demo:

1. It constructs the Accounting migration composition dependencies in memory:
   in-memory migration repository, in-memory session repository, fixed clock,
   deterministic session ID generator, allow-only authorization adapter, and a
   fixed trusted context (`actor` and `requestId`).
2. It constructs the B009 `createAccountingNodeHttpServer` with `maxBodyBytes`
   set to exactly `32768` (32 KB), a trusted-context resolver that returns the
   fixed trusted context, and the B008 HTTP handler (`handleAccountingHttpRequest`).
3. It binds the server to `127.0.0.1` on an OS-assigned ephemeral port (port `0`)
   and guarantees server shutdown in a `finally` block.
4. Using Node standard-library `node:http.request`, it executes a sequence of real
   HTTP loopback requests:
   - Oversized request (`Content-Length` > 32768): verifies HTTP 413 response and
     confirms zero resolver or workflow side effects.
   - Spoofed request (extra untrusted `householdId` or actor field in request body):
     verifies HTTP 400 `invalid_request` response and confirms zero session or
     migration state mutation.
   - Valid `start_preview`: extracts opaque preview-session ID over HTTP.
   - Valid `prepare_plan`: sends explicit currency mapping and extracts opaque
     plan-session ID over HTTP.
   - Valid `commit_plan`: commits migration over HTTP and receives `migrationRunId`.
   - Valid `read_ledger`: reads active ledger state before rollback over HTTP.
   - Valid `rollback_migration`: rolls back migration run over HTTP.
   - Valid post-rollback `read_ledger`: verifies zero active transaction and balance
     rows while confirming rolled-back audit visibility in `migrationRuns`.
   - Verified echo of trusted `requestId` across all responses.
5. All business operations cross Node HTTP client -> B009 server -> B008 HTTP
   adapter -> B006B request adapter. The demo does not invoke preview, plan,
   commit, ledger, or rollback business logic directly.
6. `runAccountingNodeHttpDemo` returns an `AccountingNodeHttpDemoResult` object
   containing exactly the 20 approved keys:
   `status`, `oversizedHttpStatus`, `oversizedRejectedBeforeTrustedContext`,
   `spoofHttpStatus`, `spoofRejected`, `spoofSideEffectsPrevented`,
   `previewHttpStatus`, `planHttpStatus`, `commitHttpStatus`,
   `ledgerBeforeRollbackHttpStatus`, `rollbackHttpStatus`,
   `ledgerAfterRollbackHttpStatus`, `ledgerTransactionCountBeforeRollback`,
   `ledgerBalanceCountBeforeRollback`, `removedTransactionCount`,
   `removedBalanceCount`, `ledgerTransactionCountAfterRollback`,
   `ledgerBalanceCountAfterRollback`, `rolledBackAuditVisible`, and
   `trustedRequestIdEchoed`.
7. The executable package script `npm run demo:accounting-node-http` prints
   exactly one JSON line to stdout containing these 20 keys with `status: "pass"`.
   On any invariant failure, it exits nonzero and prints a single sanitized error
   code to stderr without producing JSON success output.

## Deferred

External network calls, public/fixed port bindings, third-party HTTP frameworks,
identity providers, cookie/credential parsing, persistent database storage, real
backup or financial data, file output, environment variable access, and remote
deployment or publication remain deferred.
