import * as http from 'node:http';
import type {
  AccountingLedger,
  AccountingLedgerView,
} from '@family-platform/domain';
import type {
  AccountingHttpRequestInfo,
  AccountingTrustedContextResolver,
} from './node-http-server.js';
import type {
  AccountingMigrationSessionWorkflow,
  AccountingPreviewSessionSummary,
  AccountingStatementFileInput,
  AccountingStatementPreviewSummary,
} from './session-workflow.js';
import type { AccountingTransactionInput } from './transactions.js';
import { projectAccountingLedgerView } from './ledger-view.js';
import { readStatementReconciliationInput } from './statement-reconciliation.js';
import {
  calculateAccountingMonthlySummary,
  isValidAccountingMonth,
  normalizeAccountingMonth,
  shiftAccountingMonth,
  type AccountingMonthlySummary,
} from './monthly-summary.js';
import {
  ACCOUNTING_EXPORT_CONTENT_TYPE,
  ACCOUNTING_EXPORT_FILENAME_PREFIX,
  createAccountingXlsxBuffer,
} from './xlsx-export.js';

export const ACCOUNTING_USER_SURFACE_PATH = '/accounting';
export const ACCOUNTING_EXPORT_PATH = `${ACCOUNTING_USER_SURFACE_PATH}/export.xlsx`;
export const ACCOUNTING_TRANSACTION_PATH = `${ACCOUNTING_USER_SURFACE_PATH}/transactions`;
export const ACCOUNTING_TRANSACTION_NEW_PATH = `${ACCOUNTING_TRANSACTION_PATH}/new`;
export const ACCOUNTING_BUDGET_PATH = `${ACCOUNTING_USER_SURFACE_PATH}/budget`;
const ACCOUNTING_PREVIEW_PATH = `${ACCOUNTING_USER_SURFACE_PATH}/preview`;
const ACCOUNTING_COMMIT_PATH = `${ACCOUNTING_USER_SURFACE_PATH}/commit`;
export const ACCOUNTING_STATEMENT_PREVIEW_PATH = `${ACCOUNTING_USER_SURFACE_PATH}/statement/preview`;
export const ACCOUNTING_STATEMENT_COMMIT_PATH = `${ACCOUNTING_USER_SURFACE_PATH}/statement/commit`;
const MAX_IMPORT_BODY_BYTES = 1024 * 1024;

type AccountingLedgerWorkflow = Pick<
  AccountingMigrationSessionWorkflow,
  | 'startPreview'
  | 'preparePlan'
  | 'commitPlan'
  | 'startStatementPreview'
  | 'prepareStatementPlan'
  | 'commitStatementPlan'
  | 'readLedger'
  | 'readLedgerView'
  | 'createTransaction'
  | 'updateTransaction'
  | 'deleteTransaction'
  | 'getBudget'
  | 'setBudget'
  | 'getBudgetProgress'
>;


export interface AccountingEditableTransactionView {
  readonly transactionId: string;
  readonly date: string;
  readonly type: 'income' | 'expense';
  readonly amount: number;
  readonly currency: string;
  readonly bank: string;
  readonly member: string;
  readonly mainCategory: string;
  readonly subCategory: string;
  readonly description: string;
}

type TransactionFormValues = {
  readonly date: string;
  readonly type: string;
  readonly amount: string;
  readonly currency: string;
  readonly bank: string;
  readonly member: string;
  readonly mainCategory: string;
  readonly subCategory: string;
  readonly description: string;
};

type TransactionStatus = 'created' | 'updated' | 'deleted';

type AccountingPageState =
  | {
      readonly status: 'success';
      readonly ledger: AccountingLedgerView;
      readonly monthlySummary?: AccountingMonthlySummary;
    }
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

const transactionActionPath = (transactionId: string, action: 'edit' | 'delete'): string =>
  `${ACCOUNTING_TRANSACTION_PATH}/${encodeURIComponent(transactionId)}/${action}`;

const toEditableTransactionView = (
  transaction: AccountingLedger['transactions'][number],
): AccountingEditableTransactionView => ({
  transactionId: transaction.recordId,
  date: transaction.occurredOn,
  type: transaction.direction,
  amount: transaction.sourceMagnitude,
  currency: transaction.currency,
  bank: transaction.sourceBankLabel,
  member: transaction.sourceMemberLabel,
  mainCategory: transaction.sourceMainCategoryLabel,
  subCategory: transaction.sourceSubCategoryLabel,
  description: transaction.sourceDescription,
});

const signedAmount = (transaction: AccountingLedgerView['transactions'][number]): number =>
  transaction.direction === 'expense' ? -transaction.amount : transaction.amount;

const formatSummaryCurrency = (amount: number, type?: 'income' | 'expense'): string => {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const roundedAmount = Math.round(safeAmount);
  const prefix = type === 'income'
    ? '+'
    : type === 'expense'
      ? '-'
      : roundedAmount > 0
        ? '+'
        : roundedAmount < 0
          ? '-'
          : '';
  return `${prefix}$${Math.abs(roundedAmount).toLocaleString()}`;
};

const formatSummaryRatio = (ratio: number | null): string =>
  ratio !== null && Number.isFinite(ratio) ? `${Math.round(ratio * 100)}%` : 'N/A';

const summaryMonthPath = (month: string): string =>
  `${ACCOUNTING_USER_SURFACE_PATH}?month=${encodeURIComponent(month)}#accounting-monthly-summary`;

const summaryHighlightLines = (summary: AccountingMonthlySummary): readonly string[] => summary.highlightLines.map(line => {
  if (summary.largestTransaction === null || !line.startsWith('最大單筆交易是「')) return line;

  const typeLabel = summary.largestTransaction.type === 'income' ? '收入' : '支出';
  return `最大單筆交易是 ${summary.largestTransaction.date} 的${typeLabel}，金額 ${formatSummaryCurrency(summary.largestTransaction.amount, summary.largestTransaction.type)}。`;
});

const renderMonthlyBudget = (summary: AccountingMonthlySummary): string => {
  const { budgetProgress, month } = summary;
  const hasBudget = budgetProgress !== undefined && budgetProgress !== null;

  const budgetStatsMarkup = hasBudget
    ? `<div class="monthly-budget-stats" data-testid="accounting-budget-stats">
        <div class="monthly-budget-metrics">
          <div class="monthly-metric-card"><span class="summary-label">Budget</span><strong data-testid="accounting-budget-amount">${formatSummaryCurrency(budgetProgress.budgetAmount)}</strong></div>
          <div class="monthly-metric-card"><span class="summary-label">Spent</span><strong data-testid="accounting-budget-spent">${formatSummaryCurrency(budgetProgress.spent, 'expense')}</strong></div>
          <div class="monthly-metric-card"><span class="summary-label">Remaining</span><strong data-testid="accounting-budget-remaining">${formatSummaryCurrency(budgetProgress.remaining)}</strong></div>
          <div class="monthly-metric-card"><span class="summary-label">Usage</span><strong data-testid="accounting-budget-percent">${Math.round(budgetProgress.percent)}%</strong></div>
        </div>
        <div class="budget-progress-container" data-testid="accounting-budget-progress-container">
          <div class="budget-progress-bar ${budgetProgress.isOver ? 'over-budget' : ''}" data-testid="accounting-budget-progress-bar" style="width: ${Math.min(budgetProgress.percent, 100)}%;"></div>
        </div>
        ${budgetProgress.isOver ? `<p class="state danger over-budget-message" data-testid="accounting-budget-overage">⚠️ 已超支 $${budgetProgress.overage.toLocaleString()}</p>` : ''}
      </div>`
    : `<p class="state empty" data-testid="accounting-budget-empty">尚未設定本月總預算</p>`;

  return `<section class="monthly-budget-section" id="accounting-monthly-budget" data-testid="accounting-monthly-budget" aria-labelledby="accounting-monthly-budget-title">
    <div class="monthly-budget-header">
      <div>
        <span class="summary-label">Monthly Budget</span>
        <h3 id="accounting-monthly-budget-title">本月預算</h3>
      </div>
    </div>
    ${budgetStatsMarkup}
    <form class="monthly-budget-form" method="post" action="${ACCOUNTING_BUDGET_PATH}" data-testid="accounting-budget-form">
      <input type="hidden" name="month" value="${escapeHtml(month)}" data-testid="accounting-budget-month">
      <div class="monthly-budget-inputs">
        <label class="field-label" for="accounting-budget-amount">${hasBudget ? '更新預算金額' : '設定預算金額'} ($)</label>
        <input id="accounting-budget-amount" name="amount" type="number" min="1" step="1" required placeholder="例如：50000" value="${hasBudget ? budgetProgress.budgetAmount : ''}" data-testid="accounting-budget-amount-input">
        <button type="submit" data-testid="accounting-budget-save">${hasBudget ? '更新預算' : '設定預算'}</button>
      </div>
    </form>
  </section>`;
};

const renderMonthlySummary = (summary: AccountingMonthlySummary): string => {
  const previousMonth = shiftAccountingMonth(summary.month, -1);
  const nextMonth = shiftAccountingMonth(summary.month, 1);
  const insightMarkup = summary.status === 'empty'
    ? `<p class="state empty" data-testid="accounting-summary-empty">本月沒有已提交的本地交易資料，先選擇其他月份或回到交易明細。</p>`
    : `<section class="monthly-insights" data-testid="accounting-summary-insights" aria-labelledby="accounting-summary-insights-title">
        <div class="monthly-insight-story">
          <span class="summary-label">Deterministic insight</span>
          <h3 id="accounting-summary-insights-title" data-testid="accounting-summary-headline">${escapeHtml(summary.headline)}</h3>
          <p data-testid="accounting-summary-takeaway">${escapeHtml(summary.primaryTakeaway)}</p>
        </div>
        <div class="monthly-insight-columns">
          <div>
            <h4>Highlights</h4>
            <div class="monthly-insight-list">${summaryHighlightLines(summary).map(line => `<p data-testid="accounting-summary-highlight">${escapeHtml(line)}</p>`).join('')}</div>
          </div>
          <div>
            <h4>Reconciliation checks</h4>
            <div class="monthly-insight-list">${summary.reviewLines.map(line => `<p data-testid="accounting-summary-review">${escapeHtml(line)}</p>`).join('')}</div>
          </div>
        </div>
      </section>`;

  return `<section class="panel monthly-summary" id="accounting-monthly-summary" data-testid="accounting-monthly-summary" aria-labelledby="accounting-monthly-summary-title">
    <div class="monthly-summary-header">
      <div>
        <span class="summary-label">MONTHLY SUMMARY</span>
        <h2 id="accounting-monthly-summary-title">Monthly Summary</h2>
        <p class="record-meta">Calendar-month totals derived from committed canonical household transactions.</p>
      </div>
      <a class="action-link" href="#transactions-title" data-testid="accounting-summary-ledger-link">View ledger</a>
    </div>
    <nav class="monthly-period-nav" aria-label="Monthly Summary period navigation" data-testid="accounting-summary-period-navigation">
      <a class="action-link" href="${escapeHtml(summaryMonthPath(previousMonth))}" data-testid="accounting-summary-previous">← Previous month</a>
      <form class="monthly-period-form" method="get" action="${ACCOUNTING_USER_SURFACE_PATH}">
        <label class="field-label" for="accounting-summary-month">Selected month</label>
        <input id="accounting-summary-month" data-testid="accounting-summary-month" name="month" type="month" value="${escapeHtml(summary.month)}" required>
        <button type="submit" data-testid="accounting-summary-open">Open month</button>
      </form>
      <strong data-testid="accounting-summary-period">${escapeHtml(summary.month)}</strong>
      <a class="action-link" href="${escapeHtml(summaryMonthPath(nextMonth))}" data-testid="accounting-summary-next">Next month →</a>
    </nav>
    <div class="monthly-metrics" data-testid="accounting-summary-metrics">
      <div class="monthly-metric-card"><span class="summary-label">Income</span><strong data-testid="accounting-summary-income">${formatSummaryCurrency(summary.incomeTotal, 'income')}</strong></div>
      <div class="monthly-metric-card"><span class="summary-label">Expenses</span><strong data-testid="accounting-summary-expense">${formatSummaryCurrency(summary.expenseTotal, 'expense')}</strong></div>
      <div class="monthly-metric-card"><span class="summary-label">Net</span><strong data-testid="accounting-summary-net">${formatSummaryCurrency(summary.netAmount)}</strong></div>
      <div class="monthly-metric-card"><span class="summary-label">Expense / income</span><strong data-testid="accounting-summary-ratio">${formatSummaryRatio(summary.expenseToIncomeRatio)}</strong></div>
      <div class="monthly-metric-card"><span class="summary-label">Transactions</span><strong data-testid="accounting-summary-count">${summary.transactionCount}</strong></div>
    </div>
    <p class="record-meta" data-testid="accounting-summary-date-range">Date range: ${escapeHtml(summary.dateRange)}</p>
    ${renderMonthlyBudget(summary)}
    ${insightMarkup}
  </section>`;
};


const renderTransactionRows = (
  ledger: AccountingLedgerView,
): string => ledger.transactions.length === 0
  ? '<p class="state" data-testid="accounting-transactions-empty">No transactions are in the canonical ledger.</p>'
  : `<div class="table-wrap"><table data-testid="accounting-transactions">
      <caption class="visually-hidden">Canonical Accounting transactions</caption>
      <thead><tr><th scope="col">Date</th><th scope="col">Direction</th><th scope="col">Amount</th><th scope="col">Currency</th><th scope="col">Actions</th></tr></thead>
      <tbody>${ledger.transactions.map(transaction => `<tr>
        <td>${escapeHtml(transaction.occurredOn)}</td>
        <td>${escapeHtml(transaction.direction)}</td>
        <td>${escapeHtml(String(transaction.amount))}</td>
        <td>${escapeHtml(transaction.currency)}</td>
        <td><div class="transaction-actions"><a class="action-link" data-testid="accounting-edit-transaction" data-transaction-id="${escapeHtml(transaction.transactionId)}" href="${transactionActionPath(transaction.transactionId, 'edit')}">Edit</a><form method="post" action="${transactionActionPath(transaction.transactionId, 'delete')}" onsubmit="return window.confirm('Delete this transaction?');"><button class="danger-button" type="submit" data-testid="accounting-delete-transaction" data-transaction-id="${escapeHtml(transaction.transactionId)}">Delete</button></form></div></td>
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

const renderImportPanel = (): string => `
      <section class="panel import-panel" aria-labelledby="import-title">
        <h2 id="import-title">Import Accounting backup</h2>
        <p class="record-meta">Supported source: <code>family-platform-local-backup</code> version 2 JSON. Preview is non-mutating; commit requires an explicit action.</p>
        <label class="field-label" for="accounting-source-input">Backup JSON</label>
        <textarea id="accounting-source-input" data-testid="accounting-source-input" rows="8" spellcheck="false" placeholder="Paste one supported Backup v2 JSON source"></textarea>
        <label class="field-label" for="accounting-currency-input">Currency for imported transactions</label>
        <input id="accounting-currency-input" data-testid="accounting-currency-input" placeholder="e.g. TWD" autocomplete="off">
        <div class="import-actions">
          <button type="button" data-testid="accounting-preview-button">Preview import</button>
          <button type="button" data-testid="accounting-commit-button" disabled>Commit Import</button>
        </div>
        <p class="state" data-testid="accounting-import-status" aria-live="polite">Choose a supported source, then preview it.</p>
        <p class="import-summary" data-testid="accounting-preview-summary" hidden></p>
      </section>
      <script>
        (() => {
          const sourceInput = document.querySelector('[data-testid="accounting-source-input"]');
          const currencyInput = document.querySelector('[data-testid="accounting-currency-input"]');
          const previewButton = document.querySelector('[data-testid="accounting-preview-button"]');
          const commitButton = document.querySelector('[data-testid="accounting-commit-button"]');
          const status = document.querySelector('[data-testid="accounting-import-status"]');
          const summary = document.querySelector('[data-testid="accounting-preview-summary"]');
          let previewSessionId = null;
          let previewBackup = null;

          const setStatus = (message, state) => {
            status.textContent = message;
            status.dataset.state = state;
          };

          const resetPreview = () => {
            previewSessionId = null;
            previewBackup = null;
            commitButton.disabled = true;
            summary.hidden = true;
          };

          const postJson = async (path, payload) => {
            const response = await fetch(path, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            });
            let body;
            try { body = await response.json(); } catch { body = { ok: false, error: { code: 'invalid_response' } }; }
            return { response, body };
          };

          previewButton.addEventListener('click', async () => {
            resetPreview();
            let backup;
            try {
              backup = JSON.parse(sourceInput.value);
            } catch {
              setStatus('Source must be valid JSON.', 'error');
              return;
            }
            setStatus('Validating source and preparing a non-mutating preview…', 'pending');
            try {
              const result = await postJson('/accounting/preview', { backup });
              if (!result.body.ok) {
                setStatus(result.body.error.code === 'invalid_source' ? 'The source was rejected safely. Check the supported Backup v2 structure.' : 'The preview could not be created.', 'error');
                return;
              }
              previewSessionId = result.body.data.previewSessionId;
              previewBackup = backup;
              const data = result.body.data;
              summary.textContent = 'Preview: ' + data.acceptedTransactionCount + ' transaction(s), ' + data.acceptedBalanceCount + ' balance(s), ' + data.warningCount + ' warning(s), ' + data.errorCount + ' error(s).';
              summary.hidden = false;
              if (data.errorCount > 0) {
                setStatus('Preview found source errors. Commit is disabled until the source is corrected and previewed again.', 'error');
                return;
              }
              commitButton.disabled = false;
              setStatus('Preview succeeded. Inspect the summary, then choose Commit Import explicitly.', 'success');
            } catch {
              setStatus('The preview could not be created.', 'error');
            }
          });

          commitButton.addEventListener('click', async () => {
            if (previewSessionId === null || previewBackup === null) return;
            const currency = currencyInput.value.trim();
            const transactions = previewBackup?.domains?.accounting?.transactions;
            const currencyByTransactionLegacyId = {};
            if (Array.isArray(transactions)) {
              for (const transaction of transactions) {
                if (transaction && typeof transaction.id === 'string' && currency) {
                  currencyByTransactionLegacyId[transaction.id] = currency;
                }
              }
            }
            if (Array.isArray(transactions) && transactions.length > 0 && !currency) {
              setStatus('Enter a currency before committing imported transactions.', 'error');
              return;
            }
            commitButton.disabled = true;
            setStatus('Committing through the canonical Accounting importer…', 'pending');
            try {
              const result = await postJson('/accounting/commit', {
                previewSessionId,
                currencyByTransactionLegacyId,
              });
              if (!result.body.ok) {
                setStatus(result.body.error.code === 'plan_not_ready' ? 'The preview is not ready to commit. Check the source and currency, then preview again.' : 'The import could not be committed.', 'error');
                commitButton.disabled = false;
                return;
              }
              window.location.assign('/accounting?imported=1');
            } catch {
              setStatus('The import could not be committed.', 'error');
              commitButton.disabled = false;
            }
          });

          sourceInput.addEventListener('input', resetPreview);
        })();
      </script>`;

const renderStatementImportPanel = (): string => `
      <section class="panel import-panel" aria-labelledby="statement-import-title" data-testid="accounting-statement-import">
        <h2 id="statement-import-title">Import CSV/XLSX/PDF Statement</h2>
        <p class="record-meta">Choose a CSV, XLSX, or text-based PDF statement. Preview is non-mutating; only an explicit commit writes accepted transactions and recovered balance snapshots to this trusted household ledger.</p>
        <label class="field-label" for="accounting-statement-file">Statement file</label>
        <input id="accounting-statement-file" data-testid="accounting-statement-file" type="file" accept=".csv,.xlsx,.pdf">
        <div class="field-group" data-testid="accounting-statement-password-group" hidden>
          <label class="field-label" for="accounting-statement-password">PDF Password (required for password-protected statements)</label>
          <input id="accounting-statement-password" data-testid="accounting-statement-password" type="password" placeholder="Enter PDF password" autocomplete="off">
        </div>
        <label class="field-label" for="accounting-statement-currency">Currency for transactions (required when transaction rows are present)</label>
        <input id="accounting-statement-currency" data-testid="accounting-statement-currency" placeholder="e.g. TWD" autocomplete="off">
        <fieldset data-testid="accounting-statement-reconciliation-inputs" hidden>
          <legend>銀行 CSV 對帳</legend>
          <p class="record-meta">請填寫這份帳單的單一帳戶、幣別、期間與期初／期末餘額。來源沒有帳戶／幣別欄或欄位空白時，必須在此人工指定後再預覽；來源已有值時仍須一致。金額最多兩位小數；對帳相符後才能提交。逐行餘額若存在，也會逐行核對。</p>
          <label class="field-label" for="statement-account">帳戶識別</label><input id="statement-account" data-reconciliation="accountId" maxlength="120" autocomplete="off">
          <label class="field-label" for="statement-start">期間開始（期初在第一筆交易之前）</label><input id="statement-start" data-reconciliation="periodStart" type="date">
          <label class="field-label" for="statement-end">期間結束（期末在最後一筆交易之後）</label><input id="statement-end" data-reconciliation="periodEnd" type="date">
          <label class="field-label" for="statement-opening">來源期初餘額</label><input id="statement-opening" data-reconciliation="openingBalance" type="number" step="0.01">
          <label class="field-label" for="statement-closing">來源期末餘額</label><input id="statement-closing" data-reconciliation="closingBalance" type="number" step="0.01">
        </fieldset>
        <div class="import-actions">
          <button type="button" data-testid="accounting-statement-preview-button" disabled>Preview Statement</button>
          <button type="button" data-testid="accounting-statement-commit-button" disabled>Commit Statement</button>
        </div>
        <div data-testid="accounting-statement-duplicate-review" hidden>
          <p>疑似重複僅供核對，不會自動排除交易。如果重疊交易不應再次入帳，請取消、修正來源後重新預覽。</p>
          <label><input type="checkbox" data-testid="accounting-statement-duplicate-ack"> 已核對疑似重複提醒，仍匯入全部交易</label>
          <button type="button" data-testid="accounting-statement-cancel-button">取消本次預覽</button>
        </div>
        <p class="state" data-testid="accounting-statement-status" aria-live="polite">Choose a .csv, .xlsx, or .pdf file, then preview it.</p>
        <div class="import-summary" data-testid="accounting-statement-preview-summary" hidden></div>
      </section>
      <script>
        (() => {
          const fileInput = document.querySelector('[data-testid="accounting-statement-file"]');
          const passwordGroup = document.querySelector('[data-testid="accounting-statement-password-group"]');
          const passwordInput = document.querySelector('[data-testid="accounting-statement-password"]');
          const currencyInput = document.querySelector('[data-testid="accounting-statement-currency"]');
          const reconciliationInputs = document.querySelector('[data-testid="accounting-statement-reconciliation-inputs"]');
          const duplicateReview = document.querySelector('[data-testid="accounting-statement-duplicate-review"]');
          const duplicateAck = document.querySelector('[data-testid="accounting-statement-duplicate-ack"]');
          const cancelButton = document.querySelector('[data-testid="accounting-statement-cancel-button"]');
          const previewButton = document.querySelector('[data-testid="accounting-statement-preview-button"]');
          const commitButton = document.querySelector('[data-testid="accounting-statement-commit-button"]');
          const status = document.querySelector('[data-testid="accounting-statement-status"]');
          const summary = document.querySelector('[data-testid="accounting-statement-preview-summary"]');
          let selectedFile = null;
          let previewSessionId = null;
          let previewData = null;

          const setStatus = (message, state) => {
            status.textContent = message;
            status.dataset.state = state;
          };

          const resetPasswordState = () => {
            if (passwordInput) passwordInput.value = '';
            if (passwordGroup) passwordGroup.hidden = true;
          };

          const resetPreview = () => {
            previewSessionId = null;
            previewData = null;
            duplicateReview.hidden = true;
            duplicateAck.checked = false;
            commitButton.disabled = true;
            summary.hidden = true;
            summary.replaceChildren();
          };

          const postJson = async (path, payload) => {
            const response = await fetch(path, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            });
            let body;
            try { body = await response.json(); } catch { body = { ok: false, error: { code: 'invalid_response' } }; }
            return { response, body };
          };

          const base64For = async (file) => {
            const bytes = new Uint8Array(await file.arrayBuffer());
            let binary = '';
            for (let offset = 0; offset < bytes.length; offset += 0x8000) {
              binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
            }
            return btoa(binary);
          };

          const addText = (parent, text) => {
            const element = document.createElement('div');
            element.textContent = text;
            parent.appendChild(element);
          };

          const renderPreview = (data) => {
            summary.replaceChildren();
            summary.hidden = false;
            addText(summary, 'File: ' + data.fileName + ' (' + data.format.toUpperCase() + ')');
            if (data.worksheetName) addText(summary, 'Worksheet: ' + data.worksheetName);
            addText(summary, 'Rows: ' + data.totalRowCount + ' | Accepted: ' + data.acceptedRowCount + ' | Rejected: ' + data.rejectedRowCount);
            addText(summary, 'Balance snapshots: ' + data.acceptedBalanceCount + ' accepted | ' + data.rejectedBalanceCount + ' rejected');
            if (data.balanceStatus === 'not_present') addText(summary, 'No balance snapshot was recovered from this statement format.');
            if (data.balanceStatus === 'rejected') addText(summary, 'Balance candidates were found but rejected; no invalid balance was committed.');
            addText(summary, 'Warnings: ' + data.warningCount + ' | Errors: ' + data.errorCount);
            const reconciliation = data.reconciliation;
            if (reconciliation) {
              const panel = document.createElement('section');
              panel.dataset.testid = 'accounting-statement-reconciliation';
              const labels = { matched: '相符', mismatch: '不符', insufficient_data: '資料不足' };
              addText(panel, '對帳：' + labels[reconciliation.status]);
              if (!reconciliation.required) addText(panel, '未宣告對帳範圍，未進行對帳驗證。');
              if (reconciliation.scope) {
                const scope = reconciliation.scope;
                addText(panel, '帳戶：' + scope.accountId + ' | 幣別：' + scope.currency + ' | 期間：' + scope.periodStart + ' 至 ' + scope.periodEnd);
              }
              const money = value => value === null ? '無法計算／未提供' : String(value);
              addText(panel, '來源期初：' + money(reconciliation.openingBalance));
              addText(panel, '存入：' + money(reconciliation.depositTotal) + ' | 支出：' + money(reconciliation.withdrawalTotal));
              addText(panel, '預期期末：' + money(reconciliation.expectedClosingBalance));
              addText(panel, '來源期末：' + money(reconciliation.sourceClosingBalance));
              addText(panel, '差額（來源－預期）：' + money(reconciliation.difference));
              if (reconciliation.firstMismatchRow) {
                const row = reconciliation.firstMismatchRow;
                addText(panel, '第一個不符列：' + row.rowNumber + ' | 預期餘額：' + row.expectedBalance + ' | 來源餘額：' + row.sourceBalance + ' | 差額：' + row.difference);
              }
              const reasons = { missing_or_invalid_scope: '補齊正確帳戶、幣別及期間', missing_or_invalid_opening_balance: '補齊正確期初餘額', missing_or_invalid_closing_balance: '補齊正確期末餘額', unparsed_rows: '有無法解析的交易列', no_transactions: '沒有可對帳交易', outside_period: '交易日期超出期間', unordered_dates: '交易未依日期正序排列', account_mismatch: '來源列帳戶不一致', currency_mismatch: '來源列幣別不一致', invalid_amount: '交易金額無法精確計算', amount_overflow: '金額超出可精確計算範圍', invalid_running_balance: '來源逐行餘額無法精確計算' };
              for (const reason of reconciliation.reasons) if (reasons[reason]) addText(panel, reasons[reason]);
              summary.appendChild(panel);
            }
            const duplicateCheck = data.duplicateCheck;
            if (duplicateCheck?.status === 'possible_duplicates') {
              const panel = document.createElement('section');
              panel.dataset.testid = 'accounting-statement-possible-duplicates';
              addText(panel, '疑似重複：' + duplicateCheck.possibleDuplicateCount + ' 筆；全部交易仍保留。請核對後確認或取消。');
              const reasons = { same_reference: '交易識別碼一致', same_details: '日期、方向、金額及摘要一致', incomplete_details: '識別資訊不足，需要人工確認' };
              for (const match of duplicateCheck.matches) addText(panel, '來源列 ' + match.rowNumber + ' | 既有來源：' + (match.existingSourceFileName || '帳本既有交易') + ' | ' + reasons[match.reason]);
              if (duplicateCheck.possibleDuplicateCount > duplicateCheck.matches.length) addText(panel, '僅顯示前 ' + duplicateCheck.matches.length + ' 筆提醒；確認將匯入全部交易。');
              summary.appendChild(panel);
              duplicateReview.hidden = false;
            } else if (duplicateCheck?.status === 'source_already_imported') addText(summary, '此來源已有匯入紀錄；重送不新增交易。');
            else if (duplicateCheck?.status === 'no_candidates') addText(summary, '目前可比較的同帳戶／幣別記錄中未發現疑似重複。');
            if (data.rows.length > 0) {
              const table = document.createElement('table');
              table.className = 'preview-table';
              table.innerHTML = '<thead><tr><th>Row</th><th>Date</th><th>Type</th><th>Amount</th><th>Category</th><th>Description</th><th>Source balance</th><th>Reference</th></tr></thead>';
              const body = document.createElement('tbody');
              for (const row of data.rows) {
                const tr = document.createElement('tr');
                for (const value of [row.rowNumber, row.date, row.type, row.amount, row.mainCategory + (row.subCategory ? ' / ' + row.subCategory : ''), row.description, row.runningBalance ?? '', row.referenceId ?? '']) {
                  const td = document.createElement('td');
                  td.textContent = String(value);
                  tr.appendChild(td);
                }
                body.appendChild(tr);
              }
              table.appendChild(body);
              summary.appendChild(table);
            }
            if (data.balances.length > 0) {
              const balanceTitle = document.createElement('strong');
              balanceTitle.textContent = 'Balance snapshots';
              summary.appendChild(balanceTitle);
              const table = document.createElement('table');
              table.className = 'preview-table';
              table.innerHTML = '<thead><tr><th>Line</th><th>Snapshot date</th><th>Account type</th><th>Account</th><th>Balance</th><th>Currency</th></tr></thead>';
              const body = document.createElement('tbody');
              for (const balance of data.balances) {
                const tr = document.createElement('tr');
                for (const value of [balance.lineNumber, balance.date, balance.accountType, balance.accountNumber, balance.balance, balance.currency]) {
                  const td = document.createElement('td');
                  td.textContent = String(value);
                  tr.appendChild(td);
                }
                body.appendChild(tr);
              }
              table.appendChild(body);
              summary.appendChild(table);
            }
            if (data.rejections.length > 0) {
              const rejectionTitle = document.createElement('strong');
              rejectionTitle.textContent = 'Rejected rows';
              summary.appendChild(rejectionTitle);
              for (const rejection of data.rejections) {
                const location = rejection.entityType === 'account-balance'
                  ? (rejection.lineNumber ? 'Balance line ' + rejection.lineNumber + ': ' : '')
                  : (rejection.rowNumber ? 'Row ' + rejection.rowNumber + ': ' : '');
                addText(summary, location + rejection.reason);
              }
            }
          };

          fileInput.addEventListener('change', () => {
            selectedFile = fileInput.files?.[0] ?? null;
            reconciliationInputs.hidden = !selectedFile;
            resetPreview();
            resetPasswordState();
            previewButton.disabled = selectedFile === null;
            if (selectedFile === null) {
              setStatus('Choose a .csv, .xlsx, or .pdf file, then preview it.', 'pending');
            } else {
              setStatus('Ready to preview ' + selectedFile.name + '.', 'pending');
            }
          });

          if (passwordInput) {
            passwordInput.addEventListener('keydown', (event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (!previewButton.disabled) previewButton.click();
              }
            });
          }

          currencyInput.addEventListener('input', () => {
            if (previewData?.reconciliation.required) {
              resetPreview(); setStatus('幣別已變更，請重新預覽對帳。', 'pending'); return;
            }
            if (previewData) {
              const hasAcceptedRecords = previewData.acceptedRowCount + previewData.acceptedBalanceCount > 0;
              const currencyMissing = previewData.currencyRequired && currencyInput.value.trim() === '';
              commitButton.disabled = !hasAcceptedRecords || previewData.errorCount > 0 || currencyMissing;
            }
          });

          reconciliationInputs.querySelectorAll('input').forEach(input => input.addEventListener('input', () => {
            resetPreview(); setStatus('對帳資料已變更，請重新預覽。', 'pending');
          }));

          duplicateAck.addEventListener('change', () => {
            commitButton.disabled = !previewData || previewData.errorCount > 0
              || (previewData.currencyRequired && currencyInput.value.trim() === '')
              || (previewData.duplicateCheck?.status === 'possible_duplicates' && !duplicateAck.checked);
          });
          cancelButton.addEventListener('click', () => {
            resetPreview(); setStatus('本次預覽已取消，未提交交易；可重新預覽。', 'pending');
          });

          previewButton.addEventListener('click', async () => {
            if (selectedFile === null) return;
            resetPreview();
            previewButton.disabled = true;
            setStatus('Parsing the statement and preparing a non-mutating preview…', 'pending');
            try {
              const payload = {
                fileName: selectedFile.name,
                contentBase64: await base64For(selectedFile),
              };
              const reconciliationValues = {};
              for (const input of reconciliationInputs.querySelectorAll('[data-reconciliation]')) {
                reconciliationValues[input.dataset.reconciliation] = input.value.trim();
              }
              // Bank-header statements require reconciliation server-side in
              // every format; other statements reconcile when the user
              // declares any scope/balance field. Sending an all-empty
              // declaration for a standard statement would block it, so it
              // is only sent for CSV (legacy behaviour) or when filled in.
              if (/\\.csv$/i.test(selectedFile.name)
                || Object.values(reconciliationValues).some(value => value !== '')) {
                payload.reconciliation = { currency: currencyInput.value.trim(), ...reconciliationValues };
              }
              if (passwordInput && passwordInput.value) {
                payload.password = passwordInput.value;
              }
              const result = await postJson('${ACCOUNTING_STATEMENT_PREVIEW_PATH}', payload);
              if (!result.body.ok) {
                setStatus('The statement preview could not be created.', 'error');
                previewButton.disabled = false;
                return;
              }
              previewSessionId = result.body.data.previewSessionId;
              previewData = result.body.data;
              renderPreview(previewData);

              const hasPasswordIssue = previewData.rejections.some(r => r.code === 'password_protected_pdf');
              const hasWrongPassword = previewData.rejections.some(r => r.code === 'incorrect_pdf_password');

              if (hasPasswordIssue) {
                if (passwordGroup) passwordGroup.hidden = false;
                if (passwordInput) passwordInput.focus();
                setStatus('This statement is password-protected. Enter the PDF password and preview again.', 'error');
              } else if (hasWrongPassword) {
                if (passwordGroup) passwordGroup.hidden = false;
                if (passwordInput) {
                  passwordInput.value = '';
                  passwordInput.focus();
                }
                setStatus('Incorrect PDF password. Check the password and preview again.', 'error');
              } else if (previewData.reconciliation.required && previewData.reconciliation.status !== 'matched') {
                setStatus(previewData.reconciliation.status === 'mismatch'
                  ? '對帳不符，提交已停用。請核對差額或第一個不符列後重新預覽。'
                  : '對帳資料不足，提交已停用。請補齊來源與對帳資料後重新預覽。', 'error');
              } else if (previewData.errorCount > 0) {
                setStatus('The statement has structural errors. Correct it and preview again.', 'error');
              } else if (previewData.acceptedRowCount + previewData.acceptedBalanceCount === 0) {
                setStatus('No valid transaction rows or balance snapshots are available to commit.', 'error');
              } else if (currencyInput.value.trim() === '') {
                resetPasswordState();
                setStatus(previewData.currencyRequired
                  ? 'Preview succeeded. Enter the transaction currency before committing.'
                  : 'Preview succeeded. Inspect the balance snapshots, then choose Commit Statement explicitly.', 'success');
              } else {
                resetPasswordState();
                setStatus('Preview succeeded. Inspect the transactions and balance snapshots, then choose Commit Statement explicitly.', 'success');
              }
              commitButton.disabled = previewData.acceptedRowCount + previewData.acceptedBalanceCount === 0
                || previewData.errorCount > 0
                || (previewData.duplicateCheck?.status === 'possible_duplicates' && !duplicateAck.checked)
                || (previewData.currencyRequired && currencyInput.value.trim() === '');
            } catch {
              setStatus('The statement preview could not be created.', 'error');
              previewButton.disabled = false;
            }
            previewButton.disabled = false;
          });

          commitButton.addEventListener('click', async () => {
            if (
              previewSessionId === null
              || previewData === null
              || (previewData.currencyRequired && currencyInput.value.trim() === '')
            ) return;
            commitButton.disabled = true;
            setStatus('Committing accepted rows through the canonical Accounting path…', 'pending');
            try {
              const result = await postJson('${ACCOUNTING_STATEMENT_COMMIT_PATH}', {
                previewSessionId,
                currency: currencyInput.value.trim(),
                ...(previewData.duplicateCheck?.status === 'possible_duplicates'
                  ? { acknowledgePossibleDuplicates: duplicateAck.checked } : {}),
              });
              if (!result.body.ok) {
                if (result.body.error.code === 'duplicate_confirmation_required') {
                  resetPreview(); setStatus('帳本已變更或尚未確認疑似重複，請重新預覽並核對。', 'error'); return;
                }
                setStatus('The statement could not be committed. Preview it again if the session expired.', 'error');
                commitButton.disabled = false;
                return;
              }
              window.location.assign('/accounting?' + (result.body.data.status === 'existing' ? 'statementExisting=1' : 'statementImported=1'));
            } catch {
              setStatus('The statement could not be committed.', 'error');
              commitButton.disabled = false;
            }
          });
        })();
      </script>`;

const defaultTransactionFormValues = (): TransactionFormValues => ({
  date: new Date().toISOString().slice(0, 10),
  type: 'expense',
  amount: '',
  currency: '',
  bank: '',
  member: '',
  mainCategory: '',
  subCategory: '',
  description: '',
});

const formValuesFromEditable = (
  transaction: AccountingEditableTransactionView,
): TransactionFormValues => ({
  date: transaction.date.replaceAll('/', '-'),
  type: transaction.type,
  amount: String(transaction.amount),
  currency: transaction.currency,
  bank: transaction.bank,
  member: transaction.member,
  mainCategory: transaction.mainCategory,
  subCategory: transaction.subCategory,
  description: transaction.description,
});

const renderTransactionFormPage = ({
  mode,
  values,
  transactionId,
  error,
}: {
  readonly mode: 'create' | 'edit';
  readonly values: TransactionFormValues;
  readonly transactionId?: string;
  readonly error?: string;
}): string => {
  const action = mode === 'create'
    ? ACCOUNTING_TRANSACTION_PATH
    : transactionActionPath(transactionId ?? '', 'edit');
  const title = mode === 'create' ? 'Add Transaction' : 'Edit Transaction';
  const submitLabel = mode === 'create' ? 'Add Transaction' : 'Save Changes';
  const errorMarkup = error === undefined
    ? ''
    : `<p class="form-error" data-testid="accounting-transaction-error" role="alert">${escapeHtml(error)}</p>`;

  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} | Family Platform</title><style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
    * { box-sizing: border-box; } body { margin: 0; } main { width: min(760px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; }
    h1, p { margin-top: 0; } h1 { margin-bottom: 8px; font-size: clamp(1.75rem, 4vw, 2.5rem); }
    .topbar { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .home-link, .back-link { color: #18556a; font-weight: 750; text-decoration: none; } .home-link:hover, .back-link:hover { text-decoration: underline; }
    .panel { margin-top: 22px; padding: 22px; border: 1px solid #d7e0e5; border-radius: 16px; background: #fff; box-shadow: 0 8px 24px rgb(28 48 64 / 6%); }
    .form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; } .field { display: grid; gap: 6px; } .field-wide { grid-column: 1 / -1; }
    .field-label { color: #52606d; font-size: .85rem; font-weight: 700; } input, select, textarea { width: 100%; padding: 10px 12px; border: 1px solid #c5d3da; border-radius: 8px; color: #17202a; background: #fbfdfe; font: inherit; } textarea { min-height: 96px; resize: vertical; }
    .form-error { margin: 0 0 16px; padding: 12px; border: 1px solid #e2a1a6; border-radius: 10px; background: #fff4f4; color: #8a2730; } .form-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 20px; }
    button { padding: 10px 14px; border: 0; border-radius: 8px; color: #fff; background: #18556a; font: inherit; font-weight: 750; cursor: pointer; } .cancel-button { color: #18556a; background: #eef6f8; text-decoration: none; }
    @media (max-width: 640px) { main { width: min(100% - 20px, 760px); padding-top: 20px; } .panel { padding: 16px; border-radius: 12px; } .form-grid { grid-template-columns: 1fr; } .field-wide { grid-column: auto; } }
  </style></head>
  <body><main data-testid="accounting-transaction-form">
    <div class="topbar"><h1>${title}</h1><a class="home-link" href="${ACCOUNTING_USER_SURFACE_PATH}">← Accounting</a></div>
    <section class="panel"><p class="record-meta">Use the existing canonical household ledger fields. Server validation is authoritative.</p>${errorMarkup}
      <form method="post" action="${action}" autocomplete="off">
        <div class="form-grid">
          <div class="field"><label class="field-label" for="accounting-transaction-date">Date</label><input id="accounting-transaction-date" data-testid="accounting-transaction-date" name="date" type="date" value="${escapeHtml(values.date)}" required></div>
          <div class="field"><label class="field-label" for="accounting-transaction-type">Type</label><select id="accounting-transaction-type" data-testid="accounting-transaction-type" name="type" required><option value="expense"${values.type === 'expense' ? ' selected' : ''}>Expense</option><option value="income"${values.type === 'income' ? ' selected' : ''}>Income</option></select></div>
          <div class="field"><label class="field-label" for="accounting-transaction-amount">Amount</label><input id="accounting-transaction-amount" data-testid="accounting-transaction-amount" name="amount" type="number" min="0.0000001" step="any" value="${escapeHtml(values.amount)}" required></div>
          <div class="field"><label class="field-label" for="accounting-transaction-currency">Currency</label><input id="accounting-transaction-currency" data-testid="accounting-transaction-currency" name="currency" type="text" placeholder="e.g. TWD" value="${escapeHtml(values.currency)}" required></div>
          <div class="field"><label class="field-label" for="accounting-transaction-bank">Bank / account label</label><input id="accounting-transaction-bank" data-testid="accounting-transaction-bank" name="bank" type="text" value="${escapeHtml(values.bank)}" required></div>
          <div class="field"><label class="field-label" for="accounting-transaction-member">Member</label><input id="accounting-transaction-member" data-testid="accounting-transaction-member" name="member" type="text" value="${escapeHtml(values.member)}" required></div>
          <div class="field"><label class="field-label" for="accounting-transaction-main-category">Main category</label><input id="accounting-transaction-main-category" data-testid="accounting-transaction-main-category" name="mainCategory" type="text" value="${escapeHtml(values.mainCategory)}" required></div>
          <div class="field"><label class="field-label" for="accounting-transaction-sub-category">Subcategory</label><input id="accounting-transaction-sub-category" data-testid="accounting-transaction-sub-category" name="subCategory" type="text" value="${escapeHtml(values.subCategory)}"></div>
          <div class="field field-wide"><label class="field-label" for="accounting-transaction-description">Description</label><textarea id="accounting-transaction-description" data-testid="accounting-transaction-description" name="description">${escapeHtml(values.description)}</textarea></div>
        </div>
        <div class="form-actions"><button type="submit" data-testid="accounting-save-transaction">${submitLabel}</button><a class="cancel-button" href="${ACCOUNTING_USER_SURFACE_PATH}">Cancel</a></div>
      </form>
    </section>
  </main></body>
</html>`;
};

export function renderAccountingPage(
  state: AccountingPageState,
  options: {
    readonly imported?: boolean;
    readonly statementImported?: boolean;
    readonly statementExisting?: boolean;
    readonly transactionStatus?: TransactionStatus;
    readonly budgetSaved?: boolean;
  } = {},
): string {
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
  const derivedBalance = ledger.transactions.reduce((sum, transaction) => sum + signedAmount(transaction), 0);
  const transactionNotice = options.transactionStatus === undefined
    ? ''
    : `<p class="state notice" data-testid="accounting-transaction-${options.transactionStatus}">Transaction ${options.transactionStatus} successfully.</p>`;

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
      .header-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 10px; }
      .export-link { padding: 10px 14px; border-radius: 8px; color: #fff; background: #18556a; font-weight: 750; text-decoration: none; white-space: nowrap; }
      .export-link:hover, .export-link:focus-visible { background: #0e4052; text-decoration: underline; }
      .home-link { color: #18556a; font-weight: 750; text-decoration: none; white-space: nowrap; }
      .home-link:hover, .home-link:focus-visible { text-decoration: underline; }
      .action-link { color: #18556a; font-weight: 750; text-decoration: none; } .action-link:hover, .action-link:focus-visible { text-decoration: underline; }
      .transaction-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; } .transaction-actions form { margin: 0; } .danger-button { padding: 6px 9px; border: 1px solid #b6424d; border-radius: 7px; color: #8a2730; background: #fff4f4; font: inherit; font-size: .85rem; font-weight: 750; cursor: pointer; }
      .lede, .record-meta, .state { color: #52606d; }
      .lede { max-width: 720px; line-height: 1.55; }
      .summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin: 22px 0; }
      .summary-card, .panel { border: 1px solid #d7e0e5; border-radius: 16px; background: #fff; box-shadow: 0 8px 24px rgb(28 48 64 / 6%); }
      .summary-card { padding: 16px; } .summary-card strong { display: block; margin-top: 4px; font-size: 1.7rem; }
      .summary-label { color: #52606d; font-size: .85rem; font-weight: 700; }
      .monthly-summary { margin-top: 22px; } .monthly-summary-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; } .monthly-summary-header h2 { margin-top: 4px; }
      .monthly-period-nav { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-top: 18px; padding: 12px; border-radius: 12px; background: #f0f5f6; } .monthly-period-form { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; } .monthly-period-form .field-label { margin-right: 2px; } .monthly-period-form input { width: auto; min-width: 150px; } .monthly-period-form button { padding: 8px 10px; }
      .monthly-metrics { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-top: 18px; } .monthly-metric-card { min-width: 0; padding: 14px; border: 1px solid #d7e0e5; border-radius: 12px; background: #fbfdfe; } .monthly-metric-card strong { display: block; margin-top: 4px; overflow-wrap: anywhere; font-size: 1.45rem; }
      .monthly-insights { margin-top: 18px; padding: 18px; border: 1px solid #e5d9b5; border-radius: 12px; background: #fffaf0; } .monthly-insight-story h3 { margin: 4px 0 8px; font-size: clamp(1.3rem, 3vw, 2rem); } .monthly-insight-story p { margin-bottom: 0; line-height: 1.6; } .monthly-insight-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 18px; } .monthly-insight-columns h4 { margin: 0 0 8px; } .monthly-insight-list { display: grid; gap: 8px; } .monthly-insight-list p { margin: 0; padding: 9px 10px; border-radius: 8px; background: #fff; line-height: 1.5; }
      .monthly-budget-section { margin-top: 18px; padding: 18px; border: 1px solid #d7e0e5; border-radius: 12px; background: #fff; }
      .monthly-budget-header h3 { margin: 4px 0 12px; font-size: 1.2rem; }
      .monthly-budget-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; }
      .budget-progress-container { width: 100%; height: 12px; background: #e3eaee; border-radius: 6px; overflow: hidden; margin: 12px 0 8px; }
      .budget-progress-bar { height: 100%; background: #18556a; border-radius: 6px; transition: width 0.3s ease; }
      .budget-progress-bar.over-budget { background: #b6424d; }
      .over-budget-message { color: #8a2730; font-weight: 750; margin: 6px 0 12px; }
      .monthly-budget-form { margin-top: 14px; padding-top: 14px; border-top: 1px solid #e3eaee; }
      .monthly-budget-inputs { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; }
      .monthly-budget-inputs input { width: auto; min-width: 160px; }
      .panel { margin-top: 18px; padding: 22px; } .panel h2 { margin-bottom: 4px; }
      .table-wrap { overflow-x: auto; } table { width: 100%; border-collapse: collapse; min-width: 560px; }
      th, td { padding: 10px 8px; border-bottom: 1px solid #e3eaee; text-align: left; vertical-align: top; }
      th { color: #52606d; font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; }
      code { color: #18556a; font-size: .83em; overflow-wrap: anywhere; }
      .state { padding: 14px 0 2px; } .empty { padding: 16px; border-radius: 10px; background: #f0f5f6; } .notice { color: #18556a; font-weight: 750; }
      .import-panel { display: grid; gap: 10px; min-width: 0; } .field-label { color: #52606d; font-size: .85rem; font-weight: 700; }
      textarea, input { width: 100%; padding: 10px 12px; border: 1px solid #c5d3da; border-radius: 8px; color: #17202a; background: #fbfdfe; font: inherit; }
      textarea { resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .85rem; }
      .preview-table { display: block; width: 100%; min-width: 0; max-width: 100%; overflow-x: auto; margin-top: 12px; border-collapse: collapse; white-space: nowrap; }
      .preview-table th, .preview-table td { padding: 6px 8px; border-bottom: 1px solid #e3eaee; text-align: left; }
      .import-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 4px; } button { padding: 10px 14px; border: 0; border-radius: 8px; color: #fff; background: #18556a; font: inherit; font-weight: 750; cursor: pointer; } button:disabled { cursor: not-allowed; opacity: .5; } .import-summary { margin: 0; padding: 10px 12px; border-radius: 8px; background: #eef6f8; color: #18556a; font-weight: 700; }
      [data-testid="accounting-statement-duplicate-review"] input[type="checkbox"] { width: auto; }
      .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; } .import-summary { min-width: 0; overflow-x: auto; }
      @media (max-width: 900px) { .monthly-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } .monthly-budget-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      @media (max-width: 640px) { main { width: min(100% - 20px, 1120px); padding-top: 20px; } .app-header, .monthly-summary-header { display: grid; } .header-actions { justify-content: flex-start; } .summary, .monthly-metrics, .monthly-insight-columns, .monthly-budget-metrics { grid-template-columns: 1fr; } .monthly-period-nav { align-items: stretch; } .monthly-period-form { align-items: stretch; } .monthly-period-form input { flex: 1 1 140px; min-width: 0; } .panel { padding: 16px; border-radius: 12px; } }
    </style>
  </head>
  <body>
    <main data-testid="accounting-page">
      <header class="app-header">
        <div><h1>Accounting</h1><p class="lede">Authorized access to the canonical household ledger and its migration audit information.</p></div>
        <div class="header-actions"><a class="export-link" href="${ACCOUNTING_EXPORT_PATH}" data-testid="accounting-export-xlsx">Export XLSX</a><a class="export-link" href="${ACCOUNTING_TRANSACTION_NEW_PATH}" data-testid="accounting-add-transaction">Add Transaction</a>${state.monthlySummary === undefined ? '' : `<a class="export-link" href="${escapeHtml(summaryMonthPath(state.monthlySummary.month))}" data-testid="accounting-monthly-summary-link">Monthly Summary</a>`}<a class="home-link" href="/">← Family Platform Home</a></div>
      </header>
      ${state.monthlySummary === undefined ? '' : renderMonthlySummary(state.monthlySummary)}
      <section class="summary" aria-label="Accounting summary" data-testid="accounting-summary">
        <div class="summary-card"><span class="summary-label">Transactions</span><strong data-testid="accounting-transaction-count">${ledger.transactions.length}</strong></div>
        <div class="summary-card"><span class="summary-label">Balances</span><strong data-testid="accounting-balance-count">${ledger.balances.length}</strong></div>
        <div class="summary-card"><span class="summary-label">Migration runs</span><strong data-testid="accounting-run-count">${ledger.migrationRuns.length}</strong></div>
        <div class="summary-card"><span class="summary-label">Derived balance</span><strong data-testid="accounting-ledger-balance">${derivedBalance}</strong></div>
      </section>
      ${options.imported === true ? '<p class="state" data-testid="accounting-import-success">Import committed successfully. The ledger below is the refreshed canonical view.</p>' : ''}
      ${options.statementImported === true ? '<p class="state notice" data-testid="accounting-statement-import-success">Statement import committed successfully. The ledger below is the refreshed canonical view.</p>' : ''}
      ${options.statementExisting === true ? '<p class="state notice" data-testid="accounting-statement-import-existing">這份來源已匯入，未新增交易；原有來源與帳戶資料維持既有紀錄。</p>' : ''}
      ${options.budgetSaved === true ? '<p class="state notice" data-testid="accounting-budget-success">Monthly budget saved successfully.</p>' : ''}
      ${transactionNotice}
      ${isEmpty ? '<p class="state empty" data-testid="accounting-empty">Your canonical Accounting ledger is empty.</p>' : ''}
      ${renderImportPanel()}
      ${renderStatementImportPanel()}
      <section class="panel" aria-labelledby="transactions-title"><h2 id="transactions-title">Transactions</h2><p class="record-meta">Active transaction rows from the canonical ledger. Edit opens the approved user fields without exposing source metadata.</p>${renderTransactionRows(ledger)}</section>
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

const sendJson = (res: http.ServerResponse, status: number, payload: unknown): void => {
  if (res.headersSent || !res.writable) return;
  const bodyText = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(bodyText, 'utf8'),
  });
  res.end(bodyText);
};

const sendXlsx = (res: http.ServerResponse, body: Buffer): void => {
  if (res.headersSent || !res.writable) return;
  const date = new Date().toISOString().slice(0, 10);
  const filename = `${ACCOUNTING_EXPORT_FILENAME_PREFIX}${date}.xlsx`;
  res.writeHead(200, {
    'Content-Type': ACCOUNTING_EXPORT_CONTENT_TYPE,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'Content-Length': body.byteLength,
  });
  res.end(body);
};

const sendJsonError = (res: http.ServerResponse, status: number, code: string): void => {
  sendJson(res, status, { ok: false, error: { code } });
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Reflect.ownKeys(value);
  return actual.length === keys.length
    && actual.every(key => typeof key === 'string' && keys.includes(key));
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const parsePreviewRequest = (value: unknown): { readonly backup: unknown } | undefined => {
  if (!isPlainObject(value) || !hasExactKeys(value, ['backup'])) return undefined;
  return { backup: value.backup };
};

const parseCommitRequest = (value: unknown): {
  readonly previewSessionId: string;
  readonly currencyByTransactionLegacyId: Readonly<Record<string, string>>;
} | undefined => {
  if (!isPlainObject(value) || !hasExactKeys(value, ['previewSessionId', 'currencyByTransactionLegacyId'])) {
    return undefined;
  }
  if (!isNonEmptyString(value.previewSessionId) || !isPlainObject(value.currencyByTransactionLegacyId)) {
    return undefined;
  }
  const currencyMap = value.currencyByTransactionLegacyId;
  const keys = Reflect.ownKeys(currencyMap);
  const stringKeys = keys.filter((key): key is string => typeof key === 'string');
  if (stringKeys.length !== keys.length || !stringKeys.every(key => isNonEmptyString(currencyMap[key]))) {
    return undefined;
  }
  return {
    previewSessionId: value.previewSessionId,
    currencyByTransactionLegacyId: Object.fromEntries(
      stringKeys.map(key => [key, currencyMap[key] as string]),
    ),
  };
};

const decodeBase64 = (value: unknown): Uint8Array | undefined => {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return undefined;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return undefined;
  try {
    const decoded = Buffer.from(value, 'base64');
    return decoded.byteLength === 0 ? undefined : new Uint8Array(decoded);
  } catch {
    return undefined;
  }
};

const parseStatementPreviewRequest = (value: unknown): AccountingStatementFileInput | undefined => {
  if (!isPlainObject(value)) return undefined;
  if (Object.keys(value).some(key => !['fileName', 'contentBase64', 'password', 'reconciliation'].includes(key))) {
    return undefined;
  }
  if (!isNonEmptyString(value.fileName)) return undefined;
  const bytes = decodeBase64(value.contentBase64);
  if (bytes === undefined) return undefined;
  const password = 'password' in value && typeof value.password === 'string' && value.password.length > 0
    ? value.password
    : undefined;
  const reconciliation = 'reconciliation' in value ? readStatementReconciliationInput(value.reconciliation) : undefined;
  if ('reconciliation' in value && reconciliation === undefined) return undefined;
  return { fileName: value.fileName, bytes, ...(password !== undefined ? { password } : {}),
    ...(reconciliation === undefined ? {} : { reconciliation }) };
};

const parseStatementCommitRequest = (value: unknown): {
  readonly previewSessionId: string;
  readonly currency: string;
  readonly acknowledgePossibleDuplicates?: boolean;
} | undefined => {
  if (!isPlainObject(value) || Object.keys(value).some(key => !['previewSessionId', 'currency', 'acknowledgePossibleDuplicates'].includes(key))) return undefined;
  if (!isNonEmptyString(value.previewSessionId) || typeof value.currency !== 'string') return undefined;
  if ('acknowledgePossibleDuplicates' in value && typeof value.acknowledgePossibleDuplicates !== 'boolean') return undefined;
  return { previewSessionId: value.previewSessionId, currency: value.currency,
    ...('acknowledgePossibleDuplicates' in value ? { acknowledgePossibleDuplicates: value.acknowledgePossibleDuplicates as boolean } : {}) };
};

const readRequestBody = (req: http.IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let settled = false;

  const finish = (callback: () => void): void => {
    if (settled) return;
    settled = true;
    callback();
  };

  const fail = (error: Error): void => finish(() => reject(error));
  const contentLength = req.headers['content-length'];
  if (typeof contentLength === 'string') {
    const declaredLength = Number(contentLength);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_IMPORT_BODY_BYTES) {
      fail(new Error('request_too_large'));
      return;
    }
  }

  req.on('data', (chunk: Buffer) => {
    if (settled) return;
    totalBytes += chunk.length;
    if (totalBytes > MAX_IMPORT_BODY_BYTES) {
      fail(new Error('request_too_large'));
      return;
    }
    chunks.push(chunk);
  });
  req.on('aborted', () => fail(new Error('request_aborted')));
  req.on('error', () => fail(new Error('request_failed')));
  req.on('end', () => finish(() => resolve(Buffer.concat(chunks).toString('utf8'))));
});

const TRANSACTION_FORM_KEYS = [
  'date',
  'type',
  'amount',
  'currency',
  'bank',
  'member',
  'mainCategory',
  'subCategory',
  'description',
] as const;

const emptyTransactionFormValues = (): TransactionFormValues => ({
  date: '',
  type: 'expense',
  amount: '',
  currency: '',
  bank: '',
  member: '',
  mainCategory: '',
  subCategory: '',
  description: '',
});

const parseTransactionFormBody = (
  body: string,
): { readonly values: TransactionFormValues; readonly input?: AccountingTransactionInput } => {
  const params = new URLSearchParams(body);
  const entries = [...params.entries()];
  const keys = entries.map(([key]) => key);
  const hasExactFormKeys = keys.length === TRANSACTION_FORM_KEYS.length
    && new Set(keys).size === TRANSACTION_FORM_KEYS.length
    && keys.every(key => TRANSACTION_FORM_KEYS.includes(key as typeof TRANSACTION_FORM_KEYS[number]));
  if (!hasExactFormKeys) return { values: emptyTransactionFormValues() };

  const valueFor = (key: typeof TRANSACTION_FORM_KEYS[number]): string => params.get(key) ?? '';
  const values: TransactionFormValues = {
    date: valueFor('date'),
    type: valueFor('type'),
    amount: valueFor('amount'),
    currency: valueFor('currency'),
    bank: valueFor('bank'),
    member: valueFor('member'),
    mainCategory: valueFor('mainCategory'),
    subCategory: valueFor('subCategory'),
    description: valueFor('description'),
  };
  return {
    values,
    input: {
      date: /^\d{4}-\d{2}-\d{2}$/.test(values.date)
        ? values.date.replaceAll('-', '/')
        : values.date,
      type: values.type as AccountingTransactionInput['type'],
      amount: Number(values.amount),
      currency: values.currency.trim(),
      bank: values.bank,
      member: values.member,
      mainCategory: values.mainCategory,
      subCategory: values.subCategory,
      description: values.description,
    },
  };
};

const decodeTransactionId = (encoded: string): string | undefined => {
  try {
    const decoded = decodeURIComponent(encoded);
    return decoded.length > 0 && !decoded.includes('/') ? decoded : undefined;
  } catch {
    return undefined;
  }
};

type TransactionRoute =
  | { readonly action: 'new' | 'create' }
  | { readonly action: 'edit' | 'delete'; readonly transactionId: string };

const transactionRouteFromPath = (pathname: string): TransactionRoute | undefined => {
  if (pathname === ACCOUNTING_TRANSACTION_PATH) return { action: 'create' };
  if (pathname === ACCOUNTING_TRANSACTION_NEW_PATH) return { action: 'new' };
  const prefix = `${ACCOUNTING_TRANSACTION_PATH}/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const parts = pathname.slice(prefix.length).split('/');
  if (parts.length !== 2 || (parts[1] !== 'edit' && parts[1] !== 'delete')) return undefined;
  const transactionId = decodeTransactionId(parts[0] ?? '');
  return transactionId === undefined
    ? undefined
    : { action: parts[1], transactionId };
};

const transactionErrorMessage = (code: string): string => {
  if (code === 'invalid_transaction') {
    return 'Enter a valid date, type, amount, currency, bank, member, category, and description.';
  }
  if (code === 'transaction_not_found') return 'Transaction not found.';
  return 'Accounting is temporarily unavailable.';
};

const transactionStatusFromUrl = (url: URL): TransactionStatus | undefined => {
  if (url.searchParams.get('created') === '1') return 'created';
  if (url.searchParams.get('updated') === '1') return 'updated';
  if (url.searchParams.get('deleted') === '1') return 'deleted';
  return undefined;
};

const sendRedirect = (res: http.ServerResponse, location: string): void => {
  if (res.headersSent || !res.writable) return;
  res.writeHead(303, {
    Location: location,
    'Cache-Control': 'no-store',
  });
  res.end();
};

const statusForWorkflowError = (code: string): number => {
  if (code === 'not_authorized' || code === 'household_scope_mismatch') return 403;
  if (code === 'transaction_not_found') return 404;
  if (code === 'session_unavailable' || code === 'plan_not_ready' || code === 'duplicate_confirmation_required') return 409;
  if (code === 'authorization_unavailable') return 503;
  if (code === 'accounting_operation_failed') return 500;
  return 400;
};

const sanitizedPreview = (value: AccountingPreviewSessionSummary): Omit<
  AccountingPreviewSessionSummary,
  'previewSessionId'
> => ({
  expiresAt: value.expiresAt,
  acceptedTransactionCount: value.acceptedTransactionCount,
  acceptedBalanceCount: value.acceptedBalanceCount,
  duplicateCount: value.duplicateCount,
  rejectedCount: value.rejectedCount,
  unmappedCount: value.unmappedCount,
  errorCount: value.errorCount,
  warningCount: value.warningCount,
});

const sanitizedStatementPreview = (
  value: AccountingStatementPreviewSummary,
): AccountingStatementPreviewSummary => ({
  ...value,
  rows: value.rows.slice(0, 20),
  rejections: value.rejections.slice(0, 20),
});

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
  if (typeof options?.workflow?.readLedgerView !== 'function'
    || typeof options.workflow.readLedger !== 'function'
    || typeof options.workflow.startPreview !== 'function'
    || typeof options.workflow.preparePlan !== 'function'
    || typeof options.workflow.commitPlan !== 'function'
    || typeof options.workflow.startStatementPreview !== 'function'
    || typeof options.workflow.prepareStatementPlan !== 'function'
    || typeof options.workflow.commitStatementPlan !== 'function'
    || typeof options.workflow.createTransaction !== 'function'
    || typeof options.workflow.updateTransaction !== 'function'
    || typeof options.workflow.deleteTransaction !== 'function') {
    throw new TypeError('Accounting ledger workflow is required.');
  }
  if (typeof options.resolveTrustedContext !== 'function') {
    throw new TypeError('Accounting trusted household context is required.');
  }

  return {
    async handleRequest(req, res) {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const transactionRoute = transactionRouteFromPath(url.pathname);
      if (url.pathname !== ACCOUNTING_USER_SURFACE_PATH
        && url.pathname !== ACCOUNTING_USER_SURFACE_PATH + '/'
        && url.pathname !== ACCOUNTING_PREVIEW_PATH
        && url.pathname !== ACCOUNTING_COMMIT_PATH
        && url.pathname !== ACCOUNTING_STATEMENT_PREVIEW_PATH
        && url.pathname !== ACCOUNTING_STATEMENT_COMMIT_PATH
        && url.pathname !== ACCOUNTING_EXPORT_PATH
        && url.pathname !== ACCOUNTING_BUDGET_PATH
        && transactionRoute === undefined) {
        sendJsonError(res, 404, 'not_found');
        return;
      }


      try {
        const context = await options.resolveTrustedContext(requestInfoFrom(req));

        if (transactionRoute !== undefined) {
          if (transactionRoute.action === 'new' || transactionRoute.action === 'create') {
            if (transactionRoute.action === 'new' && req.method === 'GET') {
              sendHtml(res, 200, renderTransactionFormPage({
                mode: 'create',
                values: defaultTransactionFormValues(),
              }));
              return;
            }
            if (req.method !== 'POST') {
              res.setHeader('Allow', transactionRoute.action === 'new' ? 'GET' : 'POST');
              sendJsonError(res, 405, 'method_not_allowed');
              return;
            }

            let body: string;
            try {
              body = await readRequestBody(req);
            } catch {
              sendHtml(res, 400, renderTransactionFormPage({
                mode: 'create',
                values: emptyTransactionFormValues(),
                error: 'The transaction form could not be read.',
              }));
              return;
            }
            const parsed = parseTransactionFormBody(body);
            if (parsed.input === undefined) {
              sendHtml(res, 400, renderTransactionFormPage({
                mode: 'create',
                values: parsed.values,
                error: 'Complete all transaction fields before saving.',
              }));
              return;
            }
            const result = await options.workflow.createTransaction(context.actor, parsed.input);
            if (result.status === 'error') {
              sendHtml(res, statusForWorkflowError(result.error.code), renderTransactionFormPage({
                mode: 'create',
                values: parsed.values,
                error: transactionErrorMessage(result.error.code),
              }));
              return;
            }
            sendRedirect(res, `${ACCOUNTING_USER_SURFACE_PATH}?created=1`);
            return;
          }

          if (transactionRoute.action === 'edit') {
            if (req.method === 'GET') {
              const ledgerResult = await options.workflow.readLedger(context.actor);
              if (ledgerResult.status === 'error') {
                const status = ledgerResult.error.code === 'not_authorized'
                  || ledgerResult.error.code === 'household_scope_mismatch'
                  ? 403
                  : 503;
                sendHtml(res, status, renderTransactionFormPage({
                  mode: 'edit',
                  transactionId: transactionRoute.transactionId,
                  values: emptyTransactionFormValues(),
                  error: 'Accounting is temporarily unavailable.',
                }));
                return;
              }
              const transaction = ledgerResult.value.transactions.find(candidate =>
                candidate.recordId === transactionRoute.transactionId);
              if (transaction === undefined) {
                sendHtml(res, 404, renderTransactionFormPage({
                  mode: 'edit',
                  transactionId: transactionRoute.transactionId,
                  values: emptyTransactionFormValues(),
                  error: 'Transaction not found.',
                }));
                return;
              }
              sendHtml(res, 200, renderTransactionFormPage({
                mode: 'edit',
                transactionId: transactionRoute.transactionId,
                values: formValuesFromEditable(toEditableTransactionView(transaction)),
              }));
              return;
            }
            if (req.method !== 'POST') {
              res.setHeader('Allow', 'GET, POST');
              sendJsonError(res, 405, 'method_not_allowed');
              return;
            }

            let body: string;
            try {
              body = await readRequestBody(req);
            } catch {
              sendHtml(res, 400, renderTransactionFormPage({
                mode: 'edit',
                transactionId: transactionRoute.transactionId,
                values: emptyTransactionFormValues(),
                error: 'The transaction form could not be read.',
              }));
              return;
            }
            const parsed = parseTransactionFormBody(body);
            if (parsed.input === undefined) {
              sendHtml(res, 400, renderTransactionFormPage({
                mode: 'edit',
                transactionId: transactionRoute.transactionId,
                values: parsed.values,
                error: 'Complete all transaction fields before saving.',
              }));
              return;
            }
            const result = await options.workflow.updateTransaction(
              context.actor,
              transactionRoute.transactionId,
              parsed.input,
            );
            if (result.status === 'error') {
              sendHtml(res, statusForWorkflowError(result.error.code), renderTransactionFormPage({
                mode: 'edit',
                transactionId: transactionRoute.transactionId,
                values: parsed.values,
                error: transactionErrorMessage(result.error.code),
              }));
              return;
            }
            sendRedirect(res, `${ACCOUNTING_USER_SURFACE_PATH}?updated=1`);
            return;
          }

          if (transactionRoute.action !== 'delete') {
            sendJsonError(res, 404, 'not_found');
            return;
          }
          if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST');
            sendJsonError(res, 405, 'method_not_allowed');
            return;
          }
          let deleteBody: string;
          try {
            deleteBody = await readRequestBody(req);
          } catch {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          if (deleteBody.length !== 0) {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const result = await options.workflow.deleteTransaction(
            context.actor,
            transactionRoute.transactionId,
          );
          if (result.status === 'error') {
            sendJsonError(res, statusForWorkflowError(result.error.code), result.error.code === 'transaction_not_found'
              ? 'transaction_not_found'
              : result.error.code === 'not_authorized' || result.error.code === 'household_scope_mismatch'
                ? result.error.code
                : 'accounting_operation_failed');
            return;
          }
          sendRedirect(res, `${ACCOUNTING_USER_SURFACE_PATH}?deleted=1`);
          return;
        }

        if (req.method === 'POST' && url.pathname === ACCOUNTING_STATEMENT_PREVIEW_PATH) {
          let parsedBody: unknown;
          try {
            parsedBody = JSON.parse(await readRequestBody(req));
          } catch {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const request = parseStatementPreviewRequest(parsedBody);
          if (request === undefined) {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const result = await options.workflow.startStatementPreview(
            context.actor,
            request,
            context.authorizationEpoch,
          );
          if (result.status === 'error') {
            sendJsonError(res, statusForWorkflowError(result.error.code), result.error.code);
            return;
          }
          sendJson(res, 200, { ok: true, data: sanitizedStatementPreview(result.value) });
          return;
        }

        if (req.method === 'POST' && url.pathname === ACCOUNTING_STATEMENT_COMMIT_PATH) {
          let parsedBody: unknown;
          try {
            parsedBody = JSON.parse(await readRequestBody(req));
          } catch {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const request = parseStatementCommitRequest(parsedBody);
          if (request === undefined) {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const prepared = await options.workflow.prepareStatementPlan(
            context.actor,
            request.previewSessionId,
            request.currency,
            context.authorizationEpoch,
            request.acknowledgePossibleDuplicates,
          );
          if (prepared.status === 'error') {
            sendJson(res, statusForWorkflowError(prepared.error.code), {
              ok: false,
              error: { code: prepared.error.code },
            });
            return;
          }
          if (!prepared.value.ready) {
            sendJsonError(res, 409, 'plan_not_ready');
            return;
          }
          const committed = await options.workflow.commitStatementPlan(
            context.actor,
            prepared.value.planSessionId,
            context.authorizationEpoch,
          );
          if (committed.status === 'error') {
            sendJson(res, statusForWorkflowError(committed.error.code), {
              ok: false,
              error: { code: committed.error.code },
            });
            return;
          }
          sendJson(res, 200, { ok: true, data: committed.value });
          return;
        }

        if (req.method === 'POST' && url.pathname === ACCOUNTING_PREVIEW_PATH) {
          let parsedBody: unknown;
          try {
            parsedBody = JSON.parse(await readRequestBody(req));
          } catch {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const request = parsePreviewRequest(parsedBody);
          if (request === undefined) {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const result = await options.workflow.startPreview(
            context.actor,
            request.backup,
            context.authorizationEpoch,
          );
          if (result.status === 'error') {
            sendJsonError(res, statusForWorkflowError(result.error.code), result.error.code);
            return;
          }
          if (result.value.errorCount > 0) {
            sendJson(res, 400, {
              ok: false,
              error: { code: 'invalid_source' },
              preview: sanitizedPreview(result.value),
            });
            return;
          }
          sendJson(res, 200, { ok: true, data: result.value });
          return;
        }

        if (req.method === 'POST' && url.pathname === ACCOUNTING_COMMIT_PATH) {
          let parsedBody: unknown;
          try {
            parsedBody = JSON.parse(await readRequestBody(req));
          } catch {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const request = parseCommitRequest(parsedBody);
          if (request === undefined) {
            sendJsonError(res, 400, 'invalid_request');
            return;
          }
          const prepared = await options.workflow.preparePlan(
            context.actor,
            request.previewSessionId,
            request.currencyByTransactionLegacyId,
            context.authorizationEpoch,
          );
          if (prepared.status === 'error') {
            sendJson(res, statusForWorkflowError(prepared.error.code), {
              ok: false,
              error: { code: prepared.error.code },
            });
            return;
          }
          if (!prepared.value.ready) {
            sendJsonError(res, 409, 'plan_not_ready');
            return;
          }
          const committed = await options.workflow.commitPlan(
            context.actor,
            prepared.value.planSessionId,
            context.authorizationEpoch,
          );
          if (committed.status === 'error') {
            sendJson(res, statusForWorkflowError(committed.error.code), {
              ok: false,
              error: { code: committed.error.code },
            });
            return;
          }
          sendJson(res, 200, { ok: true, data: committed.value });
          return;
        }

        if (url.pathname === ACCOUNTING_EXPORT_PATH) {
          if (req.method !== 'GET') {
            res.setHeader('Allow', 'GET');
            sendJsonError(res, 405, 'method_not_allowed');
            return;
          }

          let result;
          try {
            result = await options.workflow.readLedger(context.actor);
          } catch {
            sendJsonError(res, 503, 'accounting_unavailable');
            return;
          }
          if (result.status === 'error') {
            sendJsonError(res, statusForWorkflowError(result.error.code), result.error.code);
            return;
          }

          try {
            sendXlsx(res, createAccountingXlsxBuffer(result.value));
          } catch {
            sendJsonError(res, 500, 'accounting_operation_failed');
          }
          return;
        }

        if (url.pathname === ACCOUNTING_BUDGET_PATH) {
          if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST');
            sendJsonError(res, 405, 'method_not_allowed');
            return;
          }

          let body: string;
          try {
            body = await readRequestBody(req);
          } catch {
            sendHtml(res, 400, renderAccountingPage({
              status: 'error',
              message: 'The budget form could not be read.',
            }));
            return;
          }

          const params = new URLSearchParams(body);
          const month = params.get('month');
          const amountRaw = params.get('amount');
          const amount = amountRaw === null || amountRaw.trim() === '' ? Number.NaN : Number(amountRaw);

          if (!isValidAccountingMonth(month) || !Number.isInteger(amount) || !Number.isFinite(amount) || amount <= 0) {
            sendHtml(res, 400, renderAccountingPage({
              status: 'error',
              message: 'A valid month in YYYY-MM format and positive integer budget amount are required.',
            }));
            return;
          }

          const result = await options.workflow.setBudget(context.actor, {
            month: month as string,
            amount,
          });

          if (result.status === 'error') {
            const status = statusForWorkflowError(result.error.code);
            sendHtml(res, status, renderAccountingPage({
              status: 'error',
              message: result.error.message,
            }));
            return;
          }

          sendRedirect(res, `${ACCOUNTING_USER_SURFACE_PATH}?month=${encodeURIComponent(result.value.month)}&budgetSaved=1#accounting-monthly-budget`);
          return;
        }

        if (req.method !== 'GET' || (url.pathname !== ACCOUNTING_USER_SURFACE_PATH
          && url.pathname !== ACCOUNTING_USER_SURFACE_PATH + '/')) {
          res.setHeader('Allow', 'GET, POST');
          sendJsonError(res, 405, 'method_not_allowed');
          return;
        }

        const result = await options.workflow.readLedger(context.actor);
        if (result.status === 'success') {
          const selectedMonth = normalizeAccountingMonth(url.searchParams.get('month'));
          let budget = null;
          if (typeof options.workflow.getBudget === 'function') {
            const budgetResult = await options.workflow.getBudget(context.actor, selectedMonth);
            if (budgetResult.status === 'success') {
              budget = budgetResult.value;
            }
          }
          const transactionStatus = transactionStatusFromUrl(url);
          const pageOptions = {
            imported: url.searchParams.get('imported') === '1',
            statementImported: url.searchParams.get('statementImported') === '1',
            statementExisting: url.searchParams.get('statementExisting') === '1',
            budgetSaved: url.searchParams.get('budgetSaved') === '1',
            ...(transactionStatus === undefined ? {} : { transactionStatus }),
          };
          sendHtml(res, 200, renderAccountingPage(
            {
              status: 'success',
              ledger: projectAccountingLedgerView(result.value),
              monthlySummary: calculateAccountingMonthlySummary(result.value.transactions, selectedMonth, budget),
            },
            pageOptions,
          ));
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
        if (url.pathname === ACCOUNTING_EXPORT_PATH) {
          sendJsonError(res, 503, 'accounting_unavailable');
          return;
        }
        sendHtml(res, 503, renderAccountingPage({
          status: 'error',
          message: 'Accounting is unavailable for this trusted session.',
        }));
      }
    },
    close() {},
  };
}
