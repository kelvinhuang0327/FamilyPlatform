# ADR 0016: Node 24 runtime baseline

- Status: accepted
- Date: 2026-07-29

## Context

The FP2-B014 SQLite repository work could not start under the previous Node
20.19.5 runtime because importing the built-in `node:sqlite` module failed with
`ERR_UNKNOWN_BUILTIN_MODULE`. The repository therefore needs an explicit
runtime baseline before SQLite persistence is introduced.

## Decision

The repository now targets Node 24 only. `.nvmrc` pins the local runtime to
Node 24.18.0, and the root package declares the compatible engine range
`>=24 <25`.

Node 24.18.0 provides the built-in `node:sqlite` module and its synchronous
`DatabaseSync` API. SQLite persistence will use that platform capability, so
this decision adds no third-party SQLite dependency.

## Deferred

The FP2-B014 SQLite repository implementation, repository schema, migrations,
production configuration, deployment, and all other persistence behavior
remain deferred to a later task.
