# ADR 0003: Accounting authorization service boundary

- Status: accepted
- Date: 2026-07-23

## Context

ADR 0001 and ADR 0002 established household-scoped, transport-neutral Accounting
migration operations. Those application-core functions deliberately had no
caller authorization boundary.

## Decision

Accounting migration callers use a transport-neutral service facade. The facade
accepts a non-sensitive actor context and asks an injected authorization port
for one exact capability before each preview, plan, commit, ledger-read, or
rollback operation. Authorization decisions are per request and are not cached
or reused across subjects, households, or capabilities.

The boundary is capability based. Product roles, role-to-capability mappings,
membership persistence, identity providers, tokens, cookies, sessions, and
provider-specific claims remain outside this package.

Authorization denial and authorization-adapter failure are fail closed. The
service returns stable, non-sensitive errors and invokes no application-core or
repository behavior after either failure. Authorization occurs before household
scope validation so denial does not reveal whether a requested household,
migration run, or ledger resource exists. An allowed request must still match
the actor household before the application core is invoked.

The service is independent of HTTP and UI frameworks. It directly accesses no
filesystem, network, database, browser storage, process environment, or wall
clock. Time and persistence continue to enter only through the existing injected
application-core ports.

## Consequences

Future Auth and API adapters may construct actor context and implement the
authorization port without changing Accounting migration invariants. They must
map product roles to capabilities outside this boundary and preserve the
fail-closed and no-resource-existence-leak behavior.
