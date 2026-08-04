# Gallery Migration Preview Runbook

## Overview

The Gallery Migration Preview is a read-only, side-effect-free preview system for evaluating synthetic Gallery Backup v2 migration datasets. It integrates into the existing Outcome Lab demo launcher.

## Requirements

- Node.js **v24.18.0** (`node:sqlite` DatabaseSync support required).
- Loopback network access (`127.0.0.1`).

## Launch Command

```bash
npm run demo:accounting-outcomes
```

## Available Routes

- `/demo/accounting-outcomes` — Existing Accounting Outcome Lab HTML
- `/demo/accounting-outcomes.json` — Existing Accounting Outcome Lab JSON
- `/demo/gallery-migration` — Synthetic Gallery Migration Preview HTML
- `/demo/gallery-migration.json` — Synthetic Gallery Migration Preview JSON

## Safety & Boundaries

- **Read-Only**: Zero permanent media imports or filesystem modifications occur.
- **Privacy Boundary**: Biometrics (face descriptors/embeddings/thumbnails), precise GPS coordinates, secrets, tokens, filesystem handles, and local paths are classified as exclusions, counted, and redacted from all HTML/JSON outputs.
- **Reproducibility**: Identical synthetic backup inputs produce deterministic hashes, counts, reason codes, and completion percentages.
