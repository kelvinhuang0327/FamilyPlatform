# ADR 0015: Accounting trusted-session loopback integration

- Status: accepted
- Date: 2026-07-29

## Context

ADR 0012 established the deterministic Accounting Node HTTP loopback demo, ADR
0013 established its explicit runtime lifecycle API, and ADR 0014 established
`createAccountingTrustedSessionResolver` as the only boundary that may map an
already verified host session into B009 trusted request context. The original
ADR 0012 demo predated that boundary and still injected a handcrafted
`AccountingRequestContext`.

This ADR integrates those contracts without defining production
authentication, credential transport, or Identity-provider behavior.

## Decision

`runAccountingNodeHttpDemo` now composes B009 with
`createAccountingTrustedSessionResolver`. The demo supplies an in-memory,
provider-neutral verified-session record containing the synthetic subject,
actor, authorized household, active and non-revoked lifecycle facts, and the
existing trusted request ID. B012 alone validates that record and produces the
B009 trusted context; the demo no longer constructs or returns a trusted
context directly.

The synthetic provider recognizes one fixed opaque handle carried by an
internal demo-only header. The header name and handle are private to the demo
module. They are fixtures for exercising the injected provider over loopback
HTTP, not an authentication convention, credential format, or production
transport contract. Client-supplied authorization, cookie, request-ID, subject,
household, actor, and role-like values do not become trusted identity values.
Every successful provider call returns a fresh synthetic verified-session
record.

Before the established success flow, the demo starts isolated B011-managed
loopback servers for missing, inactive, revoked, unauthorized-household, and
throwing-provider cases. Each request passes through B009 and B012, receives
the existing sanitized HTTP 500 `internal_error` envelope, calls the provider
exactly once, does not call B008, generates no migration session ID, and leaves
the in-memory Accounting repository empty. The providers and server runtimes
are request-local or probe-local; there is no module-level mutable session
state.

The valid session then executes the existing oversized-request check, spoofed
body check, preview, plan, commit, ledger read, rollback, and post-rollback
audit through real `127.0.0.1` sockets. The B010 result and executable stdout
retain the same approved 20 keys, values, order, and deterministic JSON bytes.

## Deferred

Credential extraction, real session lookup, production header or cookie
semantics, login, passwords, OAuth, OIDC, token verification, Identity-provider
integration, roles, membership persistence, revocation storage, database or
ORM integration, environment configuration, public listeners, telemetry,
deployment, and publication remain deferred.
