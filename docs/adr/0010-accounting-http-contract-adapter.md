# ADR 0010: Accounting HTTP contract adapter

- Status: accepted
- Date: 2026-07-24

## Context

ADR 0008 established `handleAccountingRequest` as the transport-neutral
request boundary in front of the authorized Accounting session workflow.
No transport yet shapes an untrusted HTTP-like request into that boundary
or maps its result to HTTP-like status codes and headers.

## Decision

`handleAccountingHttpRequest` is a pure, framework-free HTTP contract
adapter over `handleAccountingRequest`. It accepts an injected Accounting
workflow facade, the same trusted `AccountingRequestContext` used by B006B,
and an untrusted HTTP-like request value of type `unknown`.

The untrusted request is validated against an exact plain-object shape —
`{ method, path, headers, bodyText }` — before anything else runs. Null
values, arrays, functions, class instances, unknown or symbol keys,
non-string `method`/`path`/`bodyText`, a non-plain `headers` object, and any
header value that is not a string, a read-only string array, or `undefined`
are rejected as `invalid_request` with HTTP 400, before any workflow call.

Only an exact-uppercase `POST` to the exact path `/v1/accounting/migration`
is accepted; a mismatched path (including a trailing slash or a query
string) returns HTTP 404 `resource_unavailable`, and a mismatched method on
the correct path returns HTTP 405 `invalid_request` with an `allow: POST`
header. Exactly one case-insensitive `content-type` header matching
`application/json` or `application/json; charset=utf-8`, with optional
surrounding whitespace, is required; a missing, ambiguous (duplicate
differently-cased keys), array-valued, or otherwise unsupported media type
returns HTTP 415 `invalid_request`. `bodyText` is parsed as JSON; a parse
failure returns HTTP 400 `invalid_request` without calling B006B. The parsed
value, whatever its shape, is passed unchanged to `handleAccountingRequest`,
which applies its own strict envelope validation.

The adapter calls only the injected B006B request adapter — never the
session workflow, repositories, or the authorization port directly. Every
B006B success or failure envelope is returned unchanged as the response
body; each B006B error code maps to one fixed HTTP status
(`invalid_request` 400, `access_denied` 403, `resource_unavailable` 404,
`operation_conflict` 409, `service_unavailable` 503, `internal_error` 500).
An unexpected exception anywhere in the adapter is caught and returned as a
sanitized HTTP 500 `internal_error` with no exception message or stack.

The trusted actor and trusted request ID come only from the injected
context, never from the untrusted request's headers or body; an
`authorization` or `cookie` header, or any header/body request-ID-shaped
field, is never inspected and can never override the trusted request ID,
which is echoed on both success and every transport-level failure. Every
response includes exactly `content-type: application/json; charset=utf-8`
and `cache-control: no-store` (plus `allow: POST` on a 405), and its body is
one deterministic single-line JSON string with no trailing newline, no raw
request text, and no undefined fields. Neither the untrusted request object
and its headers, the parsed JSON value, nor the trusted context are mutated.

The adapter has no socket, port, network, filesystem, environment, browser,
child-process, database, or timer access, and holds no module-level mutable
state.

## Deferred

An HTTP server or listener, an HTTP framework, authentication and identity
adapters (including any interpretation of `authorization` or `cookie`
headers), roles, CORS, streaming, file upload, request logging or
telemetry, pagination, database persistence, remote configuration, real
Backup or financial data, deployment, and publication remain deferred. A
future network server built on this adapter must enforce its own
pre-materialization request-body size limit; this contract does not.
