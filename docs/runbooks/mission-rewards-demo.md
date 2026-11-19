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
