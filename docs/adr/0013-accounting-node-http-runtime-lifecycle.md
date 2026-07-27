# ADR 0013: Accounting Node HTTP runtime lifecycle controller

- Status: accepted
- Date: 2026-07-27

## Context

ADR 0011 established `createAccountingNodeHttpServer` as the framework-free Node
HTTP server bridge for Accounting migration. ADR 0012 verified end-to-end loopback HTTP
request handling against B009 over ephemeral local loopback listeners.

This ADR defines `createAccountingNodeHttpRuntime`, the lifecycle controller for the
Accounting Node HTTP server. It provides explicit single-instance runtime state transitions
(`idle`, `starting`, `listening`, `stopping`, `stopped`), deterministic concurrent start and stop
handling, portable connection tracking, bounded shutdown with forced socket termination,
result sanitization, and strict side-effect isolation.

## Decision

`createAccountingNodeHttpRuntime` in `packages/migration/src/accounting/node-http-runtime.ts`:

1. Accepts options: `{ createServer, host, port, shutdownTimeoutMs }`. Validates all fields
   synchronously. `createServer` is invoked exactly once during runtime factory execution.
2. Manages standard Node `http.Server` instance using explicit state transitions:
   - Initial state is `idle`. Import and construction do not listen, open sockets, or read
     environment variables.
   - `start()`: transitions `idle -> starting -> listening`. Binds to host and port. Concurrent
     start calls share a single in-flight start promise and call `.listen()` once. Repeat start while
     listening returns `{ status: 'already_started', host, port }`. Listen failure transitions permanently
     to `stopped` and returns `{ status: 'start_failed' }` without leaking error details.
   - `stop()`: transitions `listening -> stopping -> stopped`. Calls `server.close()` once and stops
     accepting new connections. Waits up to `shutdownTimeoutMs` for active sockets to drain naturally.
     Remaining sockets after timeout are destroyed and counted as `forcedSocketCount`. Concurrent stop
     calls share a single in-flight stop promise. Stop while idle returns `{ status: 'stopped', forcedSocketCount: 0 }`.
     Stop while starting waits for start completion before performing stop. Stop while stopped returns
     `{ status: 'already_stopped', forcedSocketCount: 0 }`.
   - `getState()`: returns the current state string.
3. Socket tracking is isolated per runtime instance. Connected sockets are registered via server
   `'connection'` events and removed on `'close'`. Socket references are cleared upon transition to `stopped`.
4. The runtime is one-shot: calling `start()` after `stopped` returns `{ status: 'lifecycle_closed' }`.
5. Sanitized result objects expose only approved status, bound host/port, or forced socket count
   without leaking raw Node errors, stack traces, or request/context payload details.

## Deferred

Process signal handlers (`SIGTERM`, `SIGINT`), `process.exit`, environment variable configuration,
persistent session/socket storage, external network calls, fixed/public port bindings, third-party
framework integration, and automated startup on import remain deferred.
