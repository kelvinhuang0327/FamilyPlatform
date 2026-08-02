# ADR 0019: Accounting SQLite session persistence

- Status: accepted
- Date: 2026-08-02

## Context

ADR 0018 wired the SQLite-backed Accounting migration repository into the HTTP
service composition but left preview and plan sessions in the process-local,
in-memory session repository: they never survived stopping and restarting the
service. This meant an in-progress migration was lost on any restart, and
nothing bound a persisted session to the caller's current authorization state,
so a later restart, revocation, or capability downgrade had no way to
invalidate a session that had already been created.

## Decision

Five owner-approved policies govern durable Accounting sessions:

1. **Restart policy** — only a session whose original `expiresAt` is still in
   the future is restored. Restart, reopen, resume, or replay never refreshes
   or extends that expiry.
2. **Storage-at-rest policy** — session rows live in the same explicit ADR
   0017 SQLite database file, through the same repository connection, as
   migration rows. There is no second session database and no
   environment-derived path.
3. **Retention and deletion policy** — after a plan is created the consumed
   preview keeps only its identity/lineage columns until its original expiry;
   after a commit the plan keeps only a sanitized replay result until its
   original expiry. Expired active rows and expired tombstones are purged.
   This is ordinary `DELETE` against a local SQLite file, not a secure-erasure
   claim.
4. **Identity and revocation policy** — every persisted preview and plan binds
   to a trusted `subjectId`, `householdId`, and non-empty `authorizationEpoch`
   supplied only by the host-side trusted-session resolver (ADR 0014). A
   changed epoch, revoked membership, or a denied/unavailable current
   authorization check prevents resume and prevents replaying an already
   committed result.
5. **Atomicity policy** — plan creation (which consumes/minimizes the
   preview) and migration commit (which transitions/minimizes the plan) each
   happen inside one `BEGIN IMMEDIATE` transaction, so a competing claim or an
   injected failure can produce at most one successful outcome and never a
   partial one.

### Schema and repository

`SqliteAccountingMigrationRepository` now owns the migration tables from ADR
0017 and two new STRICT tables, `accounting_preview_sessions` and
`accounting_plan_sessions`, on the same private `DatabaseSync`. `PRAGMA
user_version` moves from 1 to 2: version 0 creates every table and sets
version 2 directly; version 1 (an existing ADR 0017 database) adds only the
session tables, upgrades to version 2, and never touches existing migration
rows; version 2 reopens idempotently after validating column shape; any other
version fails closed as an incompatible schema, before the HTTP listener
starts accepting requests. Every "closed" write path routes back to the same
private connection, so `AccountingSessionRepository`'s conditional
`claimPreviewSessionForPlan` and the SQLite-only `runAtomicPlanCommit`
capability can each open one `BEGIN IMMEDIATE` spanning both the session
transition and, for a commit, the underlying migration write via a
transaction-owned helper factored out of `commit.ts`
(`runAccountingMigrationCommitInTransaction`). A repository that cannot share
a transaction with a separate migration store (the pre-existing in-memory
session repository used by the B006-era headless demos) simply does not
implement the atomic-commit capability; the session workflow feature-detects
it and falls back to its original non-atomic sequence for those unrelated,
non-durable callers.

### Trusted epoch threading

`authorizationEpoch` is a new required field on the host-provided
`AccountingVerifiedSession` (ADR 0014) and on `AccountingRequestContext`
(rather than on the narrower `AccountingActorContext`, which several
call sites outside this feature's write scope construct directly). The
trusted-session resolver copies it straight through; the request adapter
passes it to the session workflow's `startPreview`/`preparePlan`/`commitPlan`
as a trailing, optional parameter — trailing and optional only so pre-existing
non-HTTP callers (direct workflow tests, the B007/B010 headless demos) that
predate this feature keep compiling unchanged, never because the trusted HTTP
path treats it as optional: `AccountingRequestContext`'s exact-key validation
rejects any request context missing it, and no client header, URL value, or
request body field can supply or override it.

On every resume of an existing preview or plan, the workflow compares the
stored epoch to the current one and rejects a mismatch before touching the
underlying service. On a cached committed replay it additionally re-runs the
current Accounting authorization check (deny or authorization-service
outage both block the replay) before returning the sanitized cached result,
without repeating the migration write.

## Consequences

An unexpired preview or plan now survives a service restart with its original
`expiresAt` unchanged, and a changed epoch, revoked membership, or denied
authorization stops it from being resumed or replayed. Consumed previews and
committed plans retain no raw payload, only enough to serve one sanitized,
write-free replay until their original expiry, after which they are purged
along with any other expired row. The existing B006B/B008/B009/B012/B015 HTTP
wire contract, sanitized error mapping, and cache-control behavior are
unchanged.

Multi-process or distributed coordination across more than one service
process per database file, application-level encryption, and a
secure-erasure claim for the SQLite `DELETE`/WAL/filesystem lifecycle remain
explicitly out of scope.
