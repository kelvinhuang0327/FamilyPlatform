# Documentation index

Start with the repository [README](../README.md) for the Accounting Backup v2
preview boundary and the local inventory/shopping workflow. This page indexes
the architecture decisions and runbooks that already live in this repository;
it does not replace them.

## Packages

| Package | Role |
| --- | --- |
| `packages/domain` | Shared domain types and rules (accounting, household, inventory, shopping list, authorization). |
| `packages/inventory-shopping` | Local inventory and shopping-list workflow (service, repository, HTTP demo). |
| `packages/migration` | Migration previews, demos, and surface workflows built on the domain package. |

## Verify locally

Requires Node 24 (see `.nvmrc` and `engines` in the root `package.json`).

```sh
npm ci
npm run typecheck
npm test
npm run build
```

The same commands run in CI (`.github/workflows/ci.yml`) on pushes to `main`
and on pull requests.

## Architecture decisions (ADR)

- [0001: Target architecture and Accounting migration boundary](adr/0001-target-architecture-and-accounting-migration-boundary.md)
- [0002: Accounting migration application core](adr/0002-accounting-migration-application-core.md)
- [0003: Accounting authorization service boundary](adr/0003-accounting-authorization-service-boundary.md)
- [0004: Accounting composition root and synthetic headless demo](adr/0004-accounting-composition-root-and-headless-demo.md)
- [0005: Accounting migration session workflow](adr/0005-accounting-migration-session-workflow.md)
- [0006: Accounting sanitized ledger view](adr/0006-accounting-sanitized-ledger-view.md)
- [0007: Accounting sanitized rollback result](adr/0007-accounting-sanitized-rollback-result.md)
- [0008: Accounting request adapter contract](adr/0008-accounting-request-adapter-contract.md)
- [0009: Accounting request-boundary headless demo](adr/0009-accounting-request-headless-demo.md)
- [0010: Accounting HTTP contract adapter](adr/0010-accounting-http-contract-adapter.md)
- [0011: Accounting Node HTTP server bridge](adr/0011-accounting-node-http-server-bridge.md)
- [0012: Accounting Node HTTP loopback end-to-end demo](adr/0012-accounting-node-http-loopback-demo.md)
- [0013: Accounting Node HTTP runtime lifecycle controller](adr/0013-accounting-node-http-runtime-lifecycle.md)
- [0014: Accounting trusted-session boundary](adr/0014-accounting-trusted-session-boundary.md)
- [0015: Accounting trusted-session loopback integration](adr/0015-accounting-trusted-session-loopback-integration.md)
- [0016: Node 24 runtime baseline](adr/0016-node24-runtime-baseline.md)
- [0017: Accounting SQLite migration repository](adr/0017-accounting-sqlite-migration-repository.md)
- [0018: Accounting SQLite HTTP service composition](adr/0018-accounting-sqlite-http-service-composition.md)
- [0019: Accounting SQLite session persistence](adr/0019-accounting-sqlite-session-persistence.md)
- [0020: Accounting money representation and currency mapping](adr/0020-accounting-money-representation-and-currency-mapping.md)
- [0021: Encrypted backups with dual key custody (Keychain + passphrase)](adr/0021-encrypted-backup-dual-key-custody.md)

## Runbooks

- [Accounting Outcome Lab demo](runbooks/accounting-outcome-lab-demo.md)
- [Bank CSV reconciliation](runbooks/accounting-statement-reconciliation.md)
- [FP2-B021 Unified Family Migration Control Center demo](runbooks/fp2-b021-unified-migration-control-center.md)
- [Gallery migration preview](runbooks/gallery-migration-demo.md)
- [Gallery tags and rules](runbooks/gallery-tags-and-rules.md)
- [Inventory & shopping: demo-to-product boundary](runbooks/inventory-shopping-product-boundary.md)
- [庫存與採購清單：家人登入和手機連線](runbooks/inventory-shopping-family-login.md)
- [Inventory & shopping: synthetic key-rotation drill](runbooks/inventory-shopping-key-rotation-drill.md)
- [Mission rewards demo boundary](runbooks/mission-rewards-demo.md)

## Known open item

Accepted Accounting transactions are still flagged as needing a future
currency mapping (see the repository README). That mapping is intentionally
not implemented yet; do not treat preview output as imported records.
