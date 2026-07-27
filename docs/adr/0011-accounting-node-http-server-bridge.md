# ADR 0011: Accounting Node HTTP server bridge

- Status: accepted
- Date: 2026-07-27

## Context

ADR 0010 established `handleAccountingHttpRequest` as the framework-free HTTP
contract adapter for Accounting requests, deferring an actual network server
and its own pre-materialization request-body size limit to a future ADR.
This ADR is that future server: a Node standard-library bridge that exposes
the B008 contract adapter over real loopback HTTP sockets without adding a
third-party framework or any new trust semantics.

## Decision

`createAccountingNodeHttpServer` is a `node:http`-only server factory. It
accepts exactly three required options — `resolveTrustedContext`,
`handleHttpRequest`, and `maxBodyBytes` — validates them synchronously, and
returns a `node:http.Server`. It never calls `.listen()`; binding a port is
the caller's (or a test's) responsibility.

`handleHttpRequest` is the existing B008 `handleAccountingHttpRequest`,
already bound to a trusted workflow by the caller's own composition root
(`(context, request) => handleAccountingHttpRequest(workflow, context,
request)`). The bridge module itself has no import of, or dependency on, the
Accounting session workflow, any repository, or the authorization port — it
only ever calls the injected trusted-context resolver and the injected B008
handler, never anything downstream of either. `maxBodyBytes` has no default;
a missing or non-positive-safe-integer value is a construction-time
`TypeError`.

For every request, the bridge:

1. Reconstructs a fresh plain headers object from `req.rawHeaders`,
   preserving original header names, differently-cased duplicate names as
   distinct own keys, and repeated same-name values as a read-only string
   array — so B008 continues to see, and reject, ambiguous `Content-Type`
   input exactly as ADR 0010 specifies. Node's own normalized
   `request.headers` is never used for this reconstruction, since it would
   erase the case-sensitive ambiguity B008 depends on.
2. Enforces `maxBodyBytes` before materializing the body: a `Content-Length`
   already over the limit is rejected immediately, without registering a
   body listener; bytes are otherwise counted as they arrive (independent of
   `Transfer-Encoding`) and the moment the running total exceeds the limit,
   already-buffered chunks are discarded and no further chunk is retained.
   In both cases the resolver and B008 are never called, and the request
   stream is left alone rather than destroyed — destroying it was found to
   also tear down the shared response socket before the sanitized envelope
   could be written, so the bridge instead finishes the response with
   `Connection: close` to safely retire a socket that still has undrained
   client bytes on it.
3. On an under-limit, fully collected request, calls `resolveTrustedContext`
   exactly once with `{ method, path, headers }` — never the body. A
   throwing or rejecting resolver, or a request aborted before completion, a
   request-stream error, or a `handleHttpRequest` throw/rejection all
   collapse to the same outcome: no B008 call (for the first three, no
   resolver call either), and a sanitized envelope (nothing for an already-
   destroyed connection; HTTP 500 `internal_error` when the response is
   still writable), with no exception message, stack, header, or trusted
   context ever included.
4. On a resolved context, delegates to `handleHttpRequest` and writes back
   its exact status, its declared headers verbatim, and its exact UTF-8
   `bodyText`, with `Content-Length` recomputed from the actual byte length
   and the automatic `Date` header disabled via `res.sendDate = false`.

A per-request closure (`settled`, a byte counter, and a chunk array) holds
all mutable state; the module itself has no module-level mutable state, no
filesystem/environment/database/browser/child-process access, and no timers.
Tests bind only to `127.0.0.1` with an OS-assigned ephemeral port and close
every server they open.

## Deferred

A third-party HTTP framework, fixed or public port bindings, CORS, cookie or
`authorization` header interpretation, identity/session semantics, request
logging or telemetry, database persistence, remote configuration, real
Backup or financial data, and deployment or publication remain deferred.
