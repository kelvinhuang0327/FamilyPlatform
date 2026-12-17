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

The local-storage adapter above is demo-only data flow. `reviewerId` is an
audit label supplied by the caller, and `reviewMode: "demo-only"` is a scope
marker, not authentication. Browser local storage can be edited and does not
provide cross-device or multi-tab transaction guarantees.

Authoritative XP lives in the server SQLite repository
(`mission-sqlite-repository.ts`), reached only through the trusted parent
session; the server derives XP from its own mission definitions and never
accepts a client-supplied XP amount. `mission_rewards` enforces
`UNIQUE (household_id, reward_id)`,
`UNIQUE (household_id, child_id, mission_id, local_date)`, and
`UNIQUE (household_id, submission_id)`, so repeated approvals — including a
direct duplicate insert bypassing the repository — cannot grant XP twice for
one daily key. The demo-only local-storage path grants no authoritative XP.

## Run the local SQLite demo

Run these steps from the repository root in a Bash shell. They create a private
temporary directory and a synthetic Host JSON file. The Host schema is strict
and requires the same household and time zone at the top level and in the
household entry. Every child must refer to one of those households.

```bash
PILOT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/family-platform-mission.XXXXXX")"
chmod 700 "$PILOT_DIR"
export MISSION_PILOT_HOST_CONFIG="$PILOT_DIR/mission-host.json"
read -r -s -p "Synthetic parent password: " MISSION_PILOT_PASSWORD
printf '\n'
export MISSION_PILOT_PASSWORD

node_modules/.bin/tsx --eval '
import { open } from "node:fs/promises";
import { createLocalParentPasswordHash } from "./packages/migration/src/mission-flow/local-parent-verifier.ts";

void (async () => {
  const password = process.env.MISSION_PILOT_PASSWORD;
  const hostPath = process.env.MISSION_PILOT_HOST_CONFIG;
  if (typeof password !== "string" || password.length === 0 || typeof hostPath !== "string") {
    throw new Error("A synthetic password and Host path are required.");
  }
  delete process.env.MISSION_PILOT_PASSWORD;

  const householdId = "synthetic-household";
  const familyTimeZone = "Asia/Taipei";
  const host = {
    householdId,
    familyTimeZone,
    households: [{ householdId, familyTimeZone }],
    children: [{ id: "synthetic-child", name: "Synthetic Child", householdId }],
    localParentCredentialConfig: {
      parentId: "synthetic-parent",
      householdId,
      passwordHash: await createLocalParentPasswordHash(password),
    },
  };

  const file = await open(hostPath, "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(host, null, 2)}\n`);
    await file.chmod(0o600);
  } finally {
    await file.close();
  }
  console.log("Created a private synthetic Mission Host JSON file with mode 0600.");
})().catch(() => {
  console.error("Could not create the private synthetic Mission Host JSON file.");
  process.exitCode = 1;
});
'

unset MISSION_PILOT_PASSWORD
```

The password is read without terminal echo and passed to the local process
through its environment. It is not included in command arguments or output. The
generator uses `createLocalParentPasswordHash` and writes only a scrypt record.
It opens the Host file exclusively, so it will not overwrite an existing file.
Keep the generated file inside the private directory and use a database path in
that same directory.

Run the launcher from the repository root with explicit paths:

```bash
npm run demo:mission-rewards -- --config-file "$MISSION_PILOT_HOST_CONFIG" --database-file "$PILOT_DIR/mission.sqlite" --port 0
```

Read the selected loopback URL from the launcher output and open its `/mission`
path. Confirm the page responds with HTTP 200, then press Ctrl+C to stop the
server. The launcher does not bind to a network interface, choose a default
database, or enable demo-only review. Run
`npm run demo:mission-rewards -- --help` for the supported options.
