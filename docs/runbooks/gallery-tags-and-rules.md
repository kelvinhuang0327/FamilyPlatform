# Gallery tags and rules

Gallery now stores tag names, hierarchy and rules in its existing SQLite adapter. Open **Gallery → Manage tags and rules**, or use the links on an album or media viewer. The album link selects that album for rule application; the viewer link selects that media for manual tagging.

## Behavior

- Create a root or child tag, move a subtree, or promote it to a root. Paths and child lists are derived from parent pointers. Missing parents and cycles are rejected before any mutation.
- Deleting a tag moves its children to its parent (or the root), removes only that tag's media labels and rules, and preserves media bytes and the remaining hierarchy.
- Rule application appends missing tag IDs. It preserves existing manual labels, never duplicates labels, and is safe to repeat. Disabling, editing or deleting a rule does not retract labels already assigned; use manual removal when needed.
- All mutations, including batch rule application and tag deletion, use one SQLite transaction. A failed update rolls back the whole operation.
- Backup v2 imports persist projected `id`, `name`, and `parentTagId`; legacy `lineage.parentTagId` is also accepted. Cached paths, child lists, evolution and other metadata are discarded. Conflicting parent pointers, missing parents and cycles fail closed.
- Existing flat media tag IDs remain intact. Replaying their original backup backfills tag metadata once. Further replay preserves local moves and deletions. A new import can deliberately reintroduce a tag.

## Safe rules

Targets use a stable `tagId` rather than a tag name. A rule requires `enabled`, `logicOperator` (`and` or `or`), integer `priority` (0–1,000,000), and 1–32 conditions. Rule IDs are optional on collection POST; `apply` is reserved for the action route. Invalid conditions reject the entire rule, including OR rules with another matching condition.

| Condition | Value | Comparisons |
| --- | --- | --- |
| `fileType` | `image` or `video` | `equals`, `notEquals` |
| `hasCameraInfo` | boolean | `equals`, `notEquals` |
| `brightness` | finite number 0–255 | equality and numeric comparisons |
| `greenRatio`, `blueRatio`, `redRatio`, `whiteRatio`, `darkRatio` | finite number 0–1 | equality and numeric comparisons |
| `colorVariance` | finite number 0–65,535 | equality and numeric comparisons |

Numeric comparisons are `greaterThan`, `lessThan`, `greaterThanOrEqual`, `lessThanOrEqual`. Missing facts never match, including `notEquals`. File type comes from committed MIME metadata. Camera/color measurements can be supplied explicitly through `factsByMediaId`; they are validated, used for that application only, and never persisted. This slice does not generate those measurements. Gallery's existing import continues to accept its supported image MIME types.

Person, face, skin and location conditions are unsupported. No descriptor, embedding, person grouping, GPS, image analysis dependency, or raw EXIF storage was added.

## API

These routes use the same trusted local runtime as the existing Gallery surface. No new deployment or remote service is required.

| Route | Methods | Payload/result |
| --- | --- | --- |
| `/gallery/tag-manager` | GET | HTML management page; optional `albumId` or `mediaId` query selection |
| `/gallery/tags` | GET, POST | `{tags, tree}`; create `{id?, name, parentTagId?: string \| null}` |
| `/gallery/tags/:id` | GET, PATCH, DELETE | `{path}`; move `{parentTagId: string \| null}`; delete tag |
| `/gallery/tag-rules` | GET, POST | `{rules}`; save a complete rule (upsert by ID) |
| `/gallery/tag-rules/:id` | PUT, DELETE | replace rule; body ID, if supplied, must match route |
| `/gallery/tag-rules/apply` | POST | `{albumId?, factsByMediaId?}` → evaluated/changed media and added tag counts |
| `/gallery/media/:id/tags` | GET, POST | `{tagIds}`; add `{tagId}` manually |
| `/gallery/media/:id/tags/:tagId` | DELETE | remove this label manually |

Example safe rule:

```json
{
  "id": "images",
  "tagId": "scene-images",
  "enabled": true,
  "logicOperator": "and",
  "priority": 0,
  "conditions": [{"type": "fileType", "operator": "equals", "value": "image"}]
}
```

Example measured application:

```json
{
  "albumId": "synthetic-album",
  "factsByMediaId": {"synthetic-photo": {"brightness": 200, "greenRatio": 0.4}}
}
```

The SQLite adapter adds STRICT `gallery_tags`, `gallery_tag_rules`, and `gallery_tag_import_runs` tables without changing the existing v1/v2 import tables or media payload contract. Incompatible addon tables and corrupt persisted hierarchy are rejected. Manual pre-tag references whose original backup is unavailable remain visible as IDs until matching tag metadata is registered.

## Verification

Use the repository's Node 24 runtime and already-installed dependencies. No dependency or lockfile changes are needed:

```sh
TSX_DISABLE_CACHE=1 node node_modules/tsx/dist/cli.mjs --test --test-concurrency=1 packages/migration/test/gallery-tags.test.ts packages/migration/test/gallery-tag-surface.test.ts
TSX_DISABLE_CACHE=1 node node_modules/tsx/dist/cli.mjs --test --test-concurrency=1 packages/migration/test/gallery-*.test.ts
node node_modules/typescript/bin/tsc --noEmit -p packages/migration/tsconfig.json
```

Observed on the implementation tree: **15/15 new focused tests** and **73/73 Gallery tests**, zero skips or failures; migration typecheck and `git diff --check` passed. Tests use tiny generated media, one synthetic 1×1 PNG, isolated temporary SQLite files, and loopback HTTP servers that close after each test. Coverage includes restart, replay, hierarchy corruption, failed batch rollback, safe facts, manual labels, API errors, escaped HTML and Gallery/album/viewer links. Browser interaction and a production build were not run; HTTP behavior and inline script syntax were verified.

The old evaluator was characterized using synthetic file-type, duplicate-target, missing-analysis and unknown-condition inputs. Its OR behavior accepts an unknown condition alongside a matching condition; the new evaluator intentionally rejects that rule. The old lineage service was source-inspected only because it requires the removed `idb` dependency and browser IndexedDB. No old dependency was installed, and no old DB or real family media was accessed.

A temporary mutation allowing `unknown` conditions caused the new rejection test to fail as expected. The exact original source was restored and the 73-test Gallery run passed afterward.
