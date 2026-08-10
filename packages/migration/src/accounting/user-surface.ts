import * as http from 'node:http';
import type { AccountingLedgerView } from '@family-platform/domain';
import type {
  AccountingHttpRequestInfo,
  AccountingTrustedContextResolver,
} from './node-http-server.js';
import type { AccountingMigrationSessionWorkflow } from './session-workflow.js';

export const ACCOUNTING_USER_SURFACE_PATH = '/accounting';

type AccountingLedgerWorkflow = Pick<
  AccountingMigrationSessionWorkflow,
  'readLedgerView'
>;

type AccountingPageState =
  | { readonly status: 'success'; readonly ledger: AccountingLedgerView }
  | { readonly status: 'error'; readonly message: string };

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const formatTimestamp = (value: number): string => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
};

const renderTransactionRows = (ledger: AccountingLedgerView): string => ledger.transactions.length === 0
  ? '<p class="state" data-testid="accounting-transactions-empty">No transactions are in the canonical ledger.</p>'
  : `<div class="table-wrap"><table data-testid="accounting-transactions">
      <caption class="visually-hidden">Canonical Accounting transactions</caption>
      <thead><tr><th scope="col">Date</th><th scope="col">Direction</th><th scope="col">Amount</th><th scope="col">Currency</th><th scope="col">Migration run</th></tr></thead>
      <tbody>${ledger.transactions.map(transaction => `<tr>
        <td>${escapeHtml(transaction.occurredOn)}</td>
        <td>${escapeHtml(transaction.direction)}</td>
        <td>${escapeHtml(String(transaction.amount))}</td>
        <td>${escapeHtml(transaction.currency)}</td>
        <td><code>${escapeHtml(transaction.migrationRunId)}</code></td>
      </tr>`).join('')}</tbody>
    </table></div>`;

const renderBalanceRows = (ledger: AccountingLedgerView): string => ledger.balances.length === 0
  ? '<p class="state" data-testid="accounting-balances-empty">No balance snapshots are in the canonical ledger.</p>'
  : `<div class="table-wrap"><table data-testid="accounting-balances">
      <caption class="visually-hidden">Canonical Accounting balances</caption>
      <thead><tr><th scope="col">Snapshot date</th><th scope="col">Balance</th><th scope="col">Currency</th><th scope="col">Migration run</th></tr></thead>
      <tbody>${ledger.balances.map(balance => `<tr>
        <td>${escapeHtml(balance.snapshotDate)}</td>
        <td>${escapeHtml(String(balance.balance))}</td>
        <td>${escapeHtml(balance.currency)}</td>
        <td><code>${escapeHtml(balance.migrationRunId)}</code></td>
      </tr>`).join('')}</tbody>
    </table></div>`;

const renderMigrationRows = (ledger: AccountingLedgerView): string => ledger.migrationRuns.length === 0
  ? '<p class="state" data-testid="accounting-runs-empty">No migration runs are recorded for this household.</p>'
  : `<div class="table-wrap"><table data-testid="accounting-runs">
      <caption class="visually-hidden">Canonical Accounting migration runs</caption>
      <thead><tr><th scope="col">Status</th><th scope="col">Created</th><th scope="col">Transactions</th><th scope="col">Balances</th><th scope="col">Migration run</th></tr></thead>
      <tbody>${ledger.migrationRuns.map(run => `<tr>
        <td>${escapeHtml(run.status)}</td>
        <td>${escapeHtml(formatTimestamp(run.createdAt))}</td>
        <td>${escapeHtml(String(run.committedTransactionCount))}</td>
        <td>${escapeHtml(String(run.committedBalanceCount))}</td>
        <td><code>${escapeHtml(run.migrationRunId)}</code></td>
      </tr>`).join('')}</tbody>
    </table></div>`;

export function renderAccountingPage(state: AccountingPageState): string {
  if (state.status === 'error') {
    return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Accounting | Family Platform</title><style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
    * { box-sizing: border-box; } body { margin: 0; } main { width: min(1120px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; }
    h1, p { margin-top: 0; } h1 { margin-bottom: 8px; font-size: clamp(1.75rem, 4vw, 2.5rem); } .home-link { color: #18556a; font-weight: 750; text-decoration: none; }
    .state { margin-top: 24px; padding: 18px; border: 1px solid #e2a1a6; border-radius: 12px; background: #fff4f4; color: #8a2730; }
  </style></head>
  <body><main data-testid="accounting-page"><header><h1>Accounting</h1><a class="home-link" href="/">← Family Platform Home</a></header><p class="state" data-testid="accounting-error">${escapeHtml(state.message)}</p></main></body>
</html>`;
  }

  const { ledger } = state;
  const isEmpty = ledger.transactions.length === 0
    && ledger.balances.length === 0
    && ledger.migrationRuns.length === 0;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Accounting | Family Platform</title>
    <style>
      :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
      * { box-sizing: border-box; }
      body { margin: 0; }
      main { width: min(1120px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; }
      h1, h2, p { margin-top: 0; }
      h1 { margin-bottom: 8px; font-size: clamp(1.75rem, 4vw, 2.5rem); }
      h2 { margin-bottom: 10px; font-size: 1.2rem; }
      .app-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
      .home-link { color: #18556a; font-weight: 750; text-decoration: none; white-space: nowrap; }
      .home-link:hover, .home-link:focus-visible { text-decoration: underline; }
      .lede, .record-meta, .state { color: #52606d; }
      .lede { max-width: 720px; line-height: 1.55; }
      .summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin: 22px 0; }
      .summary-card, .panel { border: 1px solid #d7e0e5; border-radius: 16px; background: #fff; box-shadow: 0 8px 24px rgb(28 48 64 / 6%); }
      .summary-card { padding: 16px; } .summary-card strong { display: block; margin-top: 4px; font-size: 1.7rem; }
      .summary-label { color: #52606d; font-size: .85rem; font-weight: 700; }
      .panel { margin-top: 18px; padding: 22px; } .panel h2 { margin-bottom: 4px; }
      .table-wrap { overflow-x: auto; } table { width: 100%; border-collapse: collapse; min-width: 560px; }
      th, td { padding: 10px 8px; border-bottom: 1px solid #e3eaee; text-align: left; vertical-align: top; }
      th { color: #52606d; font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; }
      code { color: #18556a; font-size: .83em; overflow-wrap: anywhere; }
      .state { padding: 14px 0 2px; } .empty { padding: 16px; border-radius: 10px; background: #f0f5f6; }
      .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
      @media (max-width: 640px) { main { width: min(100% - 20px, 1120px); padding-top: 20px; } .app-header { display: grid; } .summary { grid-template-columns: 1fr; } .panel { padding: 16px; border-radius: 12px; } }
    </style>
  </head>
  <body>
    <main data-testid="accounting-page">
      <header class="app-header">
        <div><h1>Accounting</h1><p class="lede">Authorized, read-only access to the canonical household ledger and its migration audit information.</p></div>
        <a class="home-link" href="/">← Family Platform Home</a>
      </header>
      <section class="summary" aria-label="Accounting summary" data-testid="accounting-summary">
        <div class="summary-card"><span class="summary-label">Transactions</span><strong data-testid="accounting-transaction-count">${ledger.transactions.length}</strong></div>
        <div class="summary-card"><span class="summary-label">Balances</span><strong data-testid="accounting-balance-count">${ledger.balances.length}</strong></div>
        <div class="summary-card"><span class="summary-label">Migration runs</span><strong data-testid="accounting-run-count">${ledger.migrationRuns.length}</strong></div>
      </section>
      ${isEmpty ? '<p class="state empty" data-testid="accounting-empty">Your canonical Accounting ledger is empty.</p>' : ''}
      <section class="panel" aria-labelledby="transactions-title"><h2 id="transactions-title">Transactions</h2><p class="record-meta">Active transaction rows from the canonical ledger.</p>${renderTransactionRows(ledger)}</section>
      <section class="panel" aria-labelledby="balances-title"><h2 id="balances-title">Balances</h2><p class="record-meta">Active balance snapshots from the canonical ledger.</p>${renderBalanceRows(ledger)}</section>
      <section class="panel" aria-labelledby="runs-title"><h2 id="runs-title">Migration history</h2><p class="record-meta">Audit rows for this authorized household.</p>${renderMigrationRows(ledger)}</section>
    </main>
  </body>
</html>`;
}

const reconstructHeaders = (
  rawHeaders: readonly string[],
): Record<string, string | readonly string[]> => {
  const result: Record<string, string | readonly string[]> = {};
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    const name = rawHeaders[index];
    const value = rawHeaders[index + 1];
    if (name === undefined || value === undefined) continue;
    const existing = result[name];
    result[name] = existing === undefined
      ? value
      : typeof existing === 'string'
        ? [existing, value]
        : [...existing, value];
  }
  return result;
};

const requestInfoFrom = (req: http.IncomingMessage): AccountingHttpRequestInfo => ({
  method: req.method ?? '',
  path: req.url ?? '',
  headers: reconstructHeaders(req.rawHeaders),
});

const sendHtml = (res: http.ServerResponse, status: number, bodyText: string): void => {
  if (res.headersSent || !res.writable) return;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(bodyText, 'utf8'),
  });
  res.end(bodyText);
};

const sendJsonError = (res: http.ServerResponse, status: number, code: string): void => {
  if (res.headersSent || !res.writable) return;
  const bodyText = JSON.stringify({ ok: false, error: { code } });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(bodyText, 'utf8'),
  });
  res.end(bodyText);
};

export interface AccountingUserSurfaceOptions {
  readonly workflow: AccountingLedgerWorkflow;
  readonly resolveTrustedContext: AccountingTrustedContextResolver;
}

export interface AccountingUserSurface {
  handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
  close(): void;
}

export function createAccountingUserSurface(
  options: AccountingUserSurfaceOptions,
): AccountingUserSurface {
  if (typeof options?.workflow?.readLedgerView !== 'function') {
    throw new TypeError('Accounting ledger workflow is required.');
  }
  if (typeof options.resolveTrustedContext !== 'function') {
    throw new TypeError('Accounting trusted household context is required.');
  }

  return {
    async handleRequest(req, res) {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname !== ACCOUNTING_USER_SURFACE_PATH
        && url.pathname !== ACCOUNTING_USER_SURFACE_PATH + '/') {
        sendJsonError(res, 404, 'not_found');
        return;
      }
      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        sendJsonError(res, 405, 'method_not_allowed');
        return;
      }

      try {
        const context = await options.resolveTrustedContext(requestInfoFrom(req));
        const result = await options.workflow.readLedgerView(context.actor);
        if (result.status === 'success') {
          sendHtml(res, 200, renderAccountingPage({ status: 'success', ledger: result.value }));
          return;
        }

        const status = result.error.code === 'not_authorized'
          || result.error.code === 'household_scope_mismatch'
          ? 403
          : 503;
        sendHtml(res, status, renderAccountingPage({
          status: 'error',
          message: 'Accounting is unavailable for this trusted session.',
        }));
      } catch {
        sendHtml(res, 503, renderAccountingPage({
          status: 'error',
          message: 'Accounting is unavailable for this trusted session.',
        }));
      }
    },
    close() {},
  };
}
