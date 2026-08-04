import type { GalleryMigrationPreviewResult } from './preview.js';

export function renderGalleryMigrationHtml(result: GalleryMigrationPreviewResult): string {
  const shortSourceHash = result.sourceHash ? result.sourceHash.slice(0, 16) : 'N/A';

  const reasonRows = Object.entries(result.rejectionReasons)
    .map(([code, count]) => `<tr><td><code>${code}</code></td><td>${count}</td></tr>`)
    .join('');

  const mimeRows = Object.entries(result.mimeDistribution)
    .map(([mime, count]) => `<tr><td><code>${mime}</code></td><td>${count}</td></tr>`)
    .join('');

  const sections = result.completion.sections;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Synthetic Gallery Migration Preview</title>
  <style>
    :root {
      --bg-gradient: linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%);
      --card-bg: rgba(30, 41, 59, 0.7);
      --card-border: rgba(255, 255, 255, 0.1);
      --text-main: #f8fafc;
      --text-muted: #94a3b8;
      --accent-accepted: #10b981;
      --accent-rejected: #ef4444;
      --accent-duplicate: #f59e0b;
      --accent-privacy: #8b5cf6;
      --accent-completion: #3b82f6;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: var(--bg-gradient);
      color: var(--text-main);
      min-height: 100vh;
      padding: 2rem;
      line-height: 1.5;
    }
    .header {
      max-width: 1200px;
      margin: 0 auto 2rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 1rem;
    }
    h1 {
      font-size: 1.875rem;
      font-weight: 700;
      letter-spacing: -0.025em;
    }
    .badge {
      display: inline-block;
      padding: 0.25rem 0.75rem;
      border-radius: 9999px;
      font-size: 0.875rem;
      font-weight: 600;
      background: rgba(59, 130, 246, 0.2);
      border: 1px solid var(--accent-completion);
      color: #93c5fd;
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 1.5rem;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 1.25rem;
    }
    .card {
      background: var(--card-bg);
      backdrop-filter: blur(12px);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 1.5rem;
    }
    .card h3 {
      font-size: 0.875rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
      margin-bottom: 0.5rem;
    }
    .card .value {
      font-size: 2rem;
      font-weight: 700;
    }
    .value.accepted { color: var(--accent-accepted); }
    .value.rejected { color: var(--accent-rejected); }
    .value.duplicate { color: var(--accent-duplicate); }
    .value.privacy { color: var(--accent-privacy); }
    .value.completion { color: var(--accent-completion); }

    .completion-bar {
      width: 100%;
      height: 10px;
      background: rgba(255, 255, 255, 0.1);
      border-radius: 5px;
      overflow: hidden;
      margin-top: 0.75rem;
    }
    .completion-fill {
      height: 100%;
      background: var(--accent-completion);
      transition: width 0.3s ease;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 0.75rem;
    }
    th, td {
      padding: 0.625rem 0.75rem;
      text-align: left;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05);
      font-size: 0.875rem;
    }
    th {
      color: var(--text-muted);
      font-weight: 600;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      background: rgba(0, 0, 0, 0.3);
      padding: 0.125rem 0.375rem;
      border-radius: 4px;
      color: #cbd5e1;
    }
    .status-ok {
      color: var(--accent-accepted);
      font-weight: 600;
    }
    .status-fail {
      color: var(--accent-rejected);
      font-weight: 600;
    }
  </style>
</head>
<body>
  <header class="header">
    <div>
      <h1>Synthetic Gallery Migration Preview</h1>
      <p style="color: var(--text-muted); font-size: 0.875rem; margin-top: 0.25rem;">
        Backup Version: <code>v${result.backupVersion}</code> | Source Hash: <code>${shortSourceHash}...</code>
      </p>
    </div>
    <div>
      <span class="badge">Read-Only Preview</span>
    </div>
  </header>

  <main class="container">
    <!-- Top KPI Cards -->
    <section class="grid" aria-label="Summary Cards">
      <article class="card">
        <h3>Accepted</h3>
        <div class="value accepted">${result.acceptedCount}</div>
        <p style="font-size: 0.75rem; color: var(--text-muted); margin-top: 0.25rem;">
          Total Bytes: ${(result.acceptedByteTotal / 1024).toFixed(2)} KB
        </p>
      </article>

      <article class="card">
        <h3>Rejected</h3>
        <div class="value rejected">${result.rejectedCount}</div>
        <p style="font-size: 0.75rem; color: var(--text-muted); margin-top: 0.25rem;">
          Integrity / Schema Fails
        </p>
      </article>

      <article class="card">
        <h3>Duplicates</h3>
        <div class="value duplicate">${result.duplicateCount}</div>
        <p style="font-size: 0.75rem; color: var(--text-muted); margin-top: 0.25rem;">
          ID / Content Hashes
        </p>
      </article>

      <article class="card">
        <h3>Privacy Excluded</h3>
        <div class="value privacy">${result.privacyExcludedCount}</div>
        <p style="font-size: 0.75rem; color: var(--text-muted); margin-top: 0.25rem;">
          Biometric / GPS / Secrets Redacted
        </p>
      </article>

      <article class="card">
        <h3>Completion</h3>
        <div class="value completion">${result.completion.percentage.toFixed(1)}%</div>
        <div class="completion-bar">
          <div class="completion-fill" style="width: ${result.completion.percentage}%;"></div>
        </div>
      </article>
    </section>

    <!-- Details Grid -->
    <div class="grid" style="grid-template-columns: 1fr 1fr;">
      <!-- Reason Code Summary -->
      <article class="card">
        <h3>Rejection & Classification Reason Codes</h3>
        ${
          reasonRows
            ? `<table><thead><tr><th>Reason Code</th><th>Count</th></tr></thead><tbody>${reasonRows}</tbody></table>`
            : '<p style="color: var(--text-muted); font-size: 0.875rem; margin-top: 0.5rem;">No rejections recorded.</p>'
        }
      </article>

      <!-- MIME & References Summary -->
      <article class="card">
        <h3>MIME Distribution & Reference Summary</h3>
        ${
          mimeRows
            ? `<table><thead><tr><th>MIME Type</th><th>Accepted Count</th></tr></thead><tbody>${mimeRows}</tbody></table>`
            : '<p style="color: var(--text-muted); font-size: 0.875rem; margin-top: 0.5rem;">No accepted media entries.</p>'
        }
        <div style="margin-top: 1rem; font-size: 0.875rem;">
          <p>Albums Declared: <code>${result.albumCount}</code> | Unresolved Album Refs: <code class="${result.unresolvedAlbumRefCount > 0 ? 'status-fail' : 'status-ok'}">${result.unresolvedAlbumRefCount}</code></p>
          <p style="margin-top: 0.25rem;">Tags Declared: <code>${result.tagCount}</code> | Unresolved Tag Refs: <code class="${result.unresolvedTagRefCount > 0 ? 'status-fail' : 'status-ok'}">${result.unresolvedTagRefCount}</code></p>
        </div>
      </article>
    </div>

    <!-- Section Completion Breakdown -->
    <article class="card">
      <h3>Completion Verification Sections</h3>
      <table>
        <thead>
          <tr>
            <th>Section</th>
            <th>Checks Passed</th>
            <th>Percentage</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Source Contract</td>
            <td>${sections.sourceContract.completedChecks} / ${sections.sourceContract.totalChecks}</td>
            <td>${sections.sourceContract.percentage.toFixed(0)}%</td>
            <td class="${sections.sourceContract.percentage === 100 ? 'status-ok' : 'status-fail'}">${sections.sourceContract.percentage === 100 ? 'PASSED' : 'INCOMPLETE'}</td>
          </tr>
          <tr>
            <td>Binary Integrity</td>
            <td>${sections.binaryIntegrity.completedChecks} / ${sections.binaryIntegrity.totalChecks}</td>
            <td>${sections.binaryIntegrity.percentage.toFixed(0)}%</td>
            <td class="${sections.binaryIntegrity.percentage === 100 ? 'status-ok' : 'status-fail'}">${sections.binaryIntegrity.percentage === 100 ? 'PASSED' : 'INCOMPLETE'}</td>
          </tr>
          <tr>
            <td>Reference Integrity</td>
            <td>${sections.referenceIntegrity.completedChecks} / ${sections.referenceIntegrity.totalChecks}</td>
            <td>${sections.referenceIntegrity.percentage.toFixed(0)}%</td>
            <td class="${sections.referenceIntegrity.percentage === 100 ? 'status-ok' : 'status-fail'}">${sections.referenceIntegrity.percentage === 100 ? 'PASSED' : 'INCOMPLETE'}</td>
          </tr>
          <tr>
            <td>Privacy Boundary</td>
            <td>${sections.privacyBoundary.completedChecks} / ${sections.privacyBoundary.totalChecks}</td>
            <td>${sections.privacyBoundary.percentage.toFixed(0)}%</td>
            <td class="${sections.privacyBoundary.percentage === 100 ? 'status-ok' : 'status-fail'}">${sections.privacyBoundary.percentage === 100 ? 'PASSED' : 'INCOMPLETE'}</td>
          </tr>
          <tr>
            <td>Reproducibility</td>
            <td>${sections.reproducibility.completedChecks} / ${sections.reproducibility.totalChecks}</td>
            <td>${sections.reproducibility.percentage.toFixed(0)}%</td>
            <td class="${sections.reproducibility.percentage === 100 ? 'status-ok' : 'status-fail'}">${sections.reproducibility.percentage === 100 ? 'PASSED' : 'INCOMPLETE'}</td>
          </tr>
        </tbody>
      </table>
    </article>
  </main>
</body>
</html>`;
}
