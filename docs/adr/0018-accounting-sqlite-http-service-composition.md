# ADR 0018: Accounting SQLite HTTP service composition

- Status: accepted
- Date: 2026-07-30

## Context

ADR 0017 added the file-backed SQLite Accounting migration repository but
deliberately deferred startup wiring. The trusted-session resolver, HTTP
contract adapter, Node HTTP server bridge, runtime lifecycle controller, and
session workflow already exist as separate components. A service owner would
otherwise need to reproduce their ordering and cleanup rules whenever it
chooses SQLite persistence.

## Decision

`createAccountingSqliteHttpService` is the explicit composition root for one
Accounting migration HTTP service instance. Its options provide the database
file path, authorization port, clock, session-ID generator and lifetime,
verified-session provider, request-body limit, listener host and port, and
shutdown timeout. It reads no environment variables, selects no default
database or listener address, starts no listener during construction, and adds
no dependency.

The composition creates one `SqliteAccountingMigrationRepository`, one
in-memory Accounting session repository, the existing authorized migration
application and session workflow, the trusted-session resolver, the HTTP
contract adapter and server bridge, and one Node HTTP runtime. Trusted identity
still comes only from the injected verified-session provider through ADR 0014;
the composition adds no credential parsing or trust semantics. Preview and
plan sessions remain process-local and are not restored after restart.

The returned service exposes only `start`, `stop`, and `getState`, preserving
the ADR 0013 lifecycle and sanitized results. Concurrent stops share the
runtime's in-flight stop. Shutdown always awaits the HTTP runtime stop before
closing the owned SQLite repository, so accepted requests finish before the
database is closed. Repository close is idempotent, and repeated service stops
retain the runtime's `already_stopped` result. A construction failure after
opening SQLite closes the repository before rethrowing the stable failure.

Committed migration rows and rollback audit survive stopping one service and
constructing another service with the same explicit database file. Session
records do not survive that restart. The owner remains responsible for calling
`stop`; there is no process signal handler, implicit shutdown hook, or
module-level mutable service state.

## Consequences

The service can be exercised over an ephemeral loopback port with a temporary
SQLite file while using the complete production-shaped composition chain.
Persistence, authorization, request validation, body limiting, trusted-session
resolution, and bounded socket shutdown retain their existing contracts rather
than being reimplemented here.

Production database-path selection, credential extraction, durable preview or
plan sessions, public or fixed listener configuration, process supervision,
telemetry, deployment, and publication remain deferred.
