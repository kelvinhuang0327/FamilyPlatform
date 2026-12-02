# Mission rewards demo boundary

`packages/migration/src/mission-flow/mission-rewards.ts` adds the first
testable mission review and XP ledger for the existing Mission flow. It does
not add a game screen or connect to the page's session-only checklist.

The reward ledger is the source of truth for XP. Each reward records a child,
mission, family-local date, approved submission, and XP amount. The daily key
is the tuple `(childId, missionId, localDate)`, and a child's balance is
calculated from that child's reward records. Submission creates a `pending`
record without XP. Demo review can transition a pending record to `approved`
or `needs_retry`; a retry does not alter prior rewards.

The local storage adapter uses the existing `kids-mission-storage` key and
Zustand-compatible `{ state, version }` envelope. During a version 0 upgrade it
copies all existing `state` fields unchanged and adds `missionRewardState`.
Malformed or newer-version data is not rewritten. The household time zone is a
required input; the host must supply it from family settings.

This is demo-only data flow. `reviewerId` is an audit label supplied by the
caller, and `reviewMode: "demo-only"` is a scope marker, not authentication.
Browser local storage can be edited and does not provide cross-device or
multi-tab transaction guarantees. A production integration needs a trusted
parent session plus a transactional server repository with a unique constraint
on `(childId, missionId, localDate)` before it can grant authoritative XP.

## Run the local SQLite demo

Create a private Host JSON file with the required household, time zone, child,
and `localParentCredentialConfig` values. Generate `passwordHash` with
`createLocalParentPasswordHash` from
`packages/migration/src/mission-flow/local-parent-verifier.ts`. Store only the
scrypt hash, set the JSON file permissions to `0600`, and create the SQLite
parent directory before launch.

Run the launcher from the repository root with explicit paths:

```bash
npm run demo:mission-rewards -- --config-file /absolute/private/path/mission-host.json --database-file /absolute/private/path/mission.sqlite --port 4173
```

Open `http://127.0.0.1:4173/mission`. Use `--port 0` to let the operating
system select an available loopback port and read the selected URL from the
launcher output. Press Ctrl+C to stop the server. The launcher does not bind
to a network interface, choose a default database, or enable demo-only review.
Run `npm run demo:mission-rewards -- --help` for the supported options.
