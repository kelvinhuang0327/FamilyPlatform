# Accounting Outcome Lab Demo Runbook

> [!WARNING]
> **Synthetic Data Warning**: This demo operates strictly on synthetic evaluation data generated in-memory and temporary storage (`/tmp/fp2-b017-*`). It does not read or touch production data or persistent storage.

## Required Node Version
- Node.js **v24.18.0** (`node:sqlite` DatabaseSync support required).

## Launch Command
Run the following command from the repository root:

```bash
npm run demo:accounting-outcomes
```

## Expected Terminal Output

```text
[Synthetic Evaluation] Accounting Outcome Lab Demo Server
Server listening on loopback http://127.0.0.1:<port>
HTML Outcome Lab URL: http://127.0.0.1:<port>/demo/accounting-outcomes
JSON Outcome Lab URL: http://127.0.0.1:<port>/demo/accounting-outcomes.json
```

## Available URLs
- **HTML UI Outcome Lab**: `http://127.0.0.1:<port>/demo/accounting-outcomes`
- **JSON Outcome Data**: `http://127.0.0.1:<port>/demo/accounting-outcomes.json`

## Stop Command
Press `Ctrl+C` in the terminal or send `SIGINT` / `SIGTERM` to cleanly shut down the server listener and release temporary evaluation resources.
