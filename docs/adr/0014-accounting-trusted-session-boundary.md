# ADR 0014: Accounting trusted-session boundary

- Status: accepted
- Date: 2026-07-29

## Context

ADR 0011 established the B009 Node HTTP server bridge and its injected
`AccountingTrustedContextResolver`. The bridge deliberately assigns no identity
semantics: after collecting an under-limit request body, it gives the resolver
only `{ method, path, headers }`, then passes the resulting
`AccountingRequestContext` to B008. Existing demos construct that context
directly, so a host-facing boundary is still needed between an already verified
session and B009.

This boundary is downstream of authentication and household authorization. It
must not become a login, token, cookie, password, OAuth, identity-provider, or
database adapter, and client-controlled HTTP data must not select the Accounting
actor or household.

## Decision

`createAccountingTrustedSessionResolver` constructs a function directly
compatible with B009's `AccountingTrustedContextResolver`. It accepts one
injected host dependency, `resolveVerifiedSession(requestInfo)`, and calls that
dependency exactly once for each B009 invocation. The boundary itself never
reads a request body, interprets `authorization` or `cookie` headers, generates a
request ID, accesses an identity provider, or performs authentication.

The host dependency returns a normalized provider-neutral verified-session
record with exactly:

- the authenticated `subjectId`;
- the resolved existing `AccountingActorContext`;
- the single `authorizedHouseholdId`;
- literal `active: true` and `revoked: false` lifecycle facts; and
- an optional non-empty server-trusted outer `requestId`.

The boundary validates that the record and actor are exact plain objects, all
identifiers are non-empty, the authenticated subject equals the actor subject,
the authorized household equals the actor household, and the session is active
and non-revoked. Missing, malformed, inactive, revoked, subject-mismatched, or
household-mismatched results are rejected before B008. A throwing or rejecting
host dependency is collapsed to the same frozen
`{ code: "trusted_session_unavailable" }` rejection, with no provider error,
message, or stack retained.

On success, the boundary creates a fresh actor object and returns only B009's
exact `{ actor, requestId? }` context. It does not return session lifecycle or
authorization metadata. The optional outer request ID comes only from the host
session and follows the existing B008 echo behavior; it is never generated from
headers or payload data. Each call uses only local variables, so sequential and
concurrent requests retain no shared session or request state.

B009 already defines the sanitized transport semantics for resolver rejection:
it does not call B008 and returns HTTP 500
`{ "ok": false, "error": { "code": "internal_error" } }` without exposing the
rejection. No B009 contract change is required.

## Deferred

Provider-specific session lookup, login, token or password verification, cookie
parsing, OAuth, roles, membership persistence, session revocation storage,
database or ORM integration, environment configuration, telemetry, public
network listeners, deployment, and publication remain deferred to the host.
