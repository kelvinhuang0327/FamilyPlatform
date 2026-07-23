# ADR 0005: Accounting migration session workflow

- Status: accepted
- Date: 2026-07-23

## Context

ADRs 0001 through 0004 established a side-effect-free Backup v2 preview, an
in-memory Accounting migration application core, a fail-closed authorized
service facade, and an explicit composition root with a synthetic headless
demo. A future transport adapter cannot hold the authorized service's
trusted intermediate results—an `AccountingMigrationPreview` or a
`ResolvedAccountingMigrationPlan`—across separate requests without either
trusting a client-supplied domain object or re-deriving it from raw input on
every call. Both are unacceptable: the former lets a client forge or replay
a migration plan; the latter re-parses raw Backup v2 input on every request.

## Decision

`createAccountingMigrationSessionWorkflow` adds a subject-and-household-bound
session boundary in front of the existing authorized `AccountingMigrationService`.
It never accepts a trusted preview or plan object from a caller.

`startPreview` calls the authorized preview and stores the trusted preview
result in an injected `AccountingSessionRepository`, returning only an opaque
preview session ID, an expiry timestamp, and sanitized counts.

`preparePlan` resolves the caller's own active preview session, calls
authorized planning with the caller's explicit currency mapping, stores the
trusted plan result, marks the preview session consumed, and returns only an
opaque plan session ID, an expiry timestamp, and a sanitized plan summary.

`commitPlan` resolves the caller's own active plan session, calls authorized
commit, marks the plan session committed, and stores the sanitized commit
result so an exact same-subject retry replays it without a second migration
write. Committing a plan session whose plan was never ready fails with
`plan_not_ready` and touches neither the core nor the repository.

`readLedger` and `rollbackMigration` continue to call the authorized service
directly; they require no session.

Every session is bound to the exact `subjectId` and `householdId` that
created it and is evaluated for expiry, on every access, through an injected
clock. An unknown session ID, an expired session, a cross-subject or
cross-household access, and a consumed preview session are all
indistinguishable to the caller: each returns the same `session_unavailable`
error and performs zero core or repository mutation. Session IDs are opaque
strings from an injected generator; an empty or colliding generated ID is
rejected without overwriting existing state. Clock, TTL, session-ID
generation, authorization, and the session repository all remain explicit
constructor dependencies with no hidden default—mirroring the existing
composition root's refusal to select a default authorization policy.

`InMemoryAccountingSessionRepository` is the synthetic reference adapter: two
private, per-instance maps with no module-level or global state, so two
workflow instances never share a session.

## Deferred

Cross-subject delegation, household-member session sharing, session
refresh, production session-ID entropy and cryptographic guessability
guarantees, durable or distributed session storage, database and remote
repository adapters, HTTP and UI adapters, authentication, identity, roles,
membership persistence, and real Backup v2 input remain deferred.
