import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import * as XLSX from 'xlsx';
import {
  parseAccountingStatement,
  planAccountingMigration,
  reconcileStatement,
  type AccountingStatementReconciliationInput,
} from '../src/index.js';
import { previewAccountingBackup } from '../src/accounting/preview.js';
import { validAccountingBackupV2 } from './fixtures/valid-accounting-backup-v2.js';

const scope = {
  accountId: 'synthetic-account-a', currency: 'TWD',
  periodStart: '2025-10-01', periodEnd: '2025-10-31',
  openingBalance: 1000, closingBalance: 1150,
} satisfies AccountingStatementReconciliationInput;

const bankHeader = ['交易日期', '摘要', '提款', '存款', '餘額', '帳戶', '幣別'];
const bankRows = [
  ['114/10/03', 'synthetic deposit', '', '200', '1200', scope.accountId, 'TWD'],
  ['114/10/04', 'synthetic withdrawal', '50', '', '1150', scope.accountId, 'TWD'],
];

const xlsxBytes = (rows: readonly (readonly unknown[])[]): Buffer => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook, XLSX.utils.aoa_to_sheet(rows.map(row => [...row])), 'Transactions');
  return XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
};

const utf16Hex = (value: string): string => {
  let result = 'FEFF';
  for (let index = 0; index < value.length; index += 1) {
    result += value.charCodeAt(index).toString(16).padStart(4, '0').toUpperCase();
  }
  return result;
};

const pdfBytes = (lines: readonly string[]): Uint8Array => {
  const content = [
    'BT', '/F1 10 Tf', '72 720 Td',
    ...lines.flatMap(line => [`<${utf16Hex(line)}> Tj`, '0 -16 Td']),
    'ET', '',
  ].join('\n');
  const contentBytes = Buffer.from(content, 'latin1');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${contentBytes.byteLength} >>\nstream\n${contentBytes.toString('latin1')}endstream`,
  ];
  const header = '%PDF-1.4\n';
  const offsets = [0];
  let body = '';
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(header.length + body.length);
    body += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = header.length + body.length;
  const xref = [
    `xref\n0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n `),
  ].join('\n');
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(`${header}${body}${xref}\n${trailer}`, 'latin1');
};

describe('F14 reconciliation beyond bank CSV', () => {
  test('bank XLSX requires and computes a real matched reconciliation', async () => {
    const parsed = await parseAccountingStatement({
      fileName: 'synthetic-bank.xlsx', bytes: xlsxBytes([bankHeader, ...bankRows]),
    });
    assert.equal(parsed.bankStatement, true);
    assert.deepEqual(parsed.acceptedRows.map(row => row.runningBalance), [1200, 1150]);
    assert.deepEqual(parsed.acceptedRows.map(row => row.currency), ['TWD', 'TWD']);

    const matched = reconcileStatement(parsed, scope);
    assert.equal(matched.required, true);
    assert.equal(matched.status, 'matched');
    assert.equal(matched.expectedClosingBalance, 1150);
    assert.equal(matched.checkedRowCount, 2);

    const undeclared = reconcileStatement(parsed);
    assert.equal(undeclared.required, true);
    assert.equal(undeclared.status, 'insufficient_data');

    const mismatch = reconcileStatement(parsed, { ...scope, closingBalance: 1140 });
    assert.equal(mismatch.status, 'mismatch');
    assert.equal(mismatch.difference, -10);
  });

  test('bank XLSX rows are strict: both sides or inexact amounts reject', async () => {
    const bothSides = await parseAccountingStatement({
      fileName: 'synthetic-bank.xlsx',
      bytes: xlsxBytes([bankHeader, ['114/10/03', 'synthetic', '50', '200', '1150', scope.accountId, 'TWD']]),
    });
    assert.equal(bothSides.acceptedRows.length, 0);
    assert.equal(bothSides.rejectedRows.length, 1);

    const inexact = await parseAccountingStatement({
      fileName: 'synthetic-bank.xlsx',
      bytes: xlsxBytes([bankHeader, ['114/10/03', 'synthetic', '', '200.001', '1200', scope.accountId, 'TWD']]),
    });
    assert.equal(inexact.acceptedRows.length, 0);
    assert.equal(inexact.rejectedRows[0]?.code, 'invalid_amount');
  });

  test('bank PDF requires and computes a real reconciliation', async () => {
    const parsed = await parseAccountingStatement({
      fileName: 'synthetic-bank.pdf',
      bytes: pdfBytes([
        bankHeader.join('|'),
        ...bankRows.map(row => row.join('|')),
      ]),
    });
    assert.equal(parsed.bankStatement, true);
    assert.equal(parsed.acceptedRows.length, 2);
    const matched = reconcileStatement(parsed, scope);
    assert.equal(matched.required, true);
    assert.equal(matched.status, 'matched');
    assert.equal(matched.difference, 0);
    assert.equal(reconcileStatement(parsed).status, 'insufficient_data');
  });

  test('standard statement reconciles only when a scope is declared', async () => {
    const standard = Buffer.from(
      '日期,銀行,成員,主分類,子分類,說明,金額,類型\n'
      + '2025/10/03,synthetic,synthetic,synthetic,,synthetic,200,收入\n'
      + '2025/10/04,synthetic,synthetic,synthetic,,synthetic,50,支出\n');
    const parsed = await parseAccountingStatement({ fileName: 'standard.csv', bytes: standard });

    const undeclared = reconcileStatement(parsed);
    assert.equal(undeclared.required, false);
    assert.equal(undeclared.status, 'insufficient_data');
    assert.deepEqual(undeclared.reasons, ['reconciliation_not_requested']);

    const declared = reconcileStatement(parsed, scope);
    assert.equal(declared.required, true);
    assert.equal(declared.status, 'matched');
    assert.equal(declared.expectedClosingBalance, 1150);

    const mismatch = reconcileStatement(parsed, { ...scope, closingBalance: 1200 });
    assert.equal(mismatch.status, 'mismatch');
    assert.equal(mismatch.difference, 50);
  });

  test('Backup v2 reconciles when declared and blocks the plan on mismatch', () => {
    const backupScope = {
      accountId: 'synthetic-account-a', currency: 'TWD',
      periodStart: '2026-07-01', periodEnd: '2026-07-31',
      openingBalance: 0, closingBalance: 48_750,
    } satisfies AccountingStatementReconciliationInput;
    const currencies = { 'tx-income-1': 'TWD', 'tx-expense-1': 'TWD' };

    const undeclared = previewAccountingBackup(
      structuredClone(validAccountingBackupV2), 'household-alpha');
    assert.equal(undeclared.statementReconciliation?.required, false);
    assert.equal(
      planAccountingMigration(undeclared, currencies).status, 'ready');

    const matched = previewAccountingBackup(
      structuredClone(validAccountingBackupV2), 'household-alpha', backupScope);
    assert.equal(matched.statementReconciliation?.required, true);
    assert.equal(matched.statementReconciliation?.status, 'matched');
    assert.equal(matched.statementReconciliation?.checkedRowCount, 1);
    assert.equal(planAccountingMigration(matched, currencies).status, 'ready');

    const mismatch = previewAccountingBackup(
      structuredClone(validAccountingBackupV2), 'household-alpha',
      { ...backupScope, closingBalance: 48_700 });
    assert.equal(mismatch.statementReconciliation?.status, 'mismatch');
    assert.equal(mismatch.statementReconciliation?.difference, -50);
    const blocked = planAccountingMigration(mismatch, currencies);
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.committableTransactionCount, 0);
  });
});
