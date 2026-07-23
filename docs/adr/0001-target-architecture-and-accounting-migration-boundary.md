# ADR 0001: Target architecture and Accounting migration boundary

- Status: accepted
- Date: 2026-07-23

## Context

The existing Family Platform repository remains the source-only authority for
Backup v2 and its Accounting data contract. It is not a target for new-system
writes.

## Decision

The future target is a server-backed modular monolith. This bootstrap creates
only separate domain and migration packages and implements an in-memory parser
and preview for the Accounting portion of Backup v2.

The preview validates the source envelope and Accounting records, attaches an
explicit household scope, calculates deterministic idempotency keys, and reports
accepted, duplicate, rejected, and unmapped records. It performs no persistence.

Transaction currency is absent from the pinned legacy `Transaction` type. The
preview must report that field as unresolved for every accepted transaction and
must never infer or default a currency.

## Deferred

Database storage, authentication, authorization, API endpoints, UI, rollback,
deployment, and real-data import are deferred. Legacy passwords, sessions, API
keys, FileSystem handles, biometric data, and all non-Accounting Backup domains
are excluded from this migration output.
