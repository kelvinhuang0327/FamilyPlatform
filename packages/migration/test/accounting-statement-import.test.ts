import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import * as XLSX from 'xlsx';
import {
  createAccountingTrustedSessionResolver,
  createAccountingUserSurface,
  createOutcomeLabServer,
  createAccountingXlsxBuffer,
  parseAccountingStatement,
  type AccountingStatementRow,
} from '../src/index.js';
import { createSessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import { createSqliteAccountingRepositoryFixture } from './fixtures/accounting-sqlite-migration-repository.js';
import { ObservedAccountingMigrationRepository, syntheticActor } from './fixtures/accounting-authorization-service.js';

const bytes = (value: string): Uint8Array => Buffer.from(value, 'utf8');

const normalizedRows = (rows: readonly AccountingStatementRow[]) => rows.map(row => ({
  date: row.date,
  type: row.type,
  amount: row.amount,
  bank: row.bank,
  member: row.member,
  mainCategory: row.mainCategory,
  subCategory: row.subCategory,
  description: row.description,
}));

const xlsxBytes = (sheets: readonly { name: string; rows: readonly unknown[][] }[]): Uint8Array => {
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet.rows.map(row => [...row])), sheet.name);
  }
  return XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
};

const utf16Hex = (value: string): string => {
  let result = 'FEFF';
  for (let index = 0; index < value.length; index += 1) {
    result += value.charCodeAt(index).toString(16).padStart(4, '0').toUpperCase();
  }
  return result;
};

const syntheticPdfBytes = (
  lines: readonly string[],
  {
    encrypted = false,
    compressed = false,
  }: { readonly encrypted?: boolean; readonly compressed?: boolean } = {},
): Uint8Array => {
  const content = [
    'BT',
    '/F1 10 Tf',
    '72 720 Td',
    ...lines.flatMap(line => [`<${utf16Hex(line)}> Tj`, '0 -16 Td']),
    'ET',
    '',
  ].join('\n');
  const contentBytes = compressed
    ? deflateSync(Buffer.from(content, 'latin1'))
    : Buffer.from(content, 'latin1');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${contentBytes.byteLength}${compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n${contentBytes.toString('latin1')}endstream`,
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
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${encrypted ? '/Encrypt 6 0 R ' : ''}>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(`${header}${body}${xref}\n${trailer}`, 'latin1');
};

const syntheticBankPdf = (): Uint8Array => syntheticPdfBytes([
  '交易日期|摘要|提款|存款|轉入帳戶/備註',
  '114/10/03|Demo lunch|250||Synthetic meal',
  '114/10/04|Synthetic salary||1000|Synthetic payroll',
]);

const syntheticBalancePdf = (): Uint8Array => syntheticPdfBytes([
  '資料日期:2025/10/31',
  '臺幣活存 0325000***001 TWD 6,781.00',
  '外幣活存 0325000***002 USD 127.50',
  '交易日期|摘要|提款|存款|轉入帳戶/備註',
  '114/10/03|Synthetic lunch|250||Synthetic meal',
  '114/10/04|Synthetic salary||1000|Synthetic payroll',
]);

const syntheticBalanceOnlyPdf = (): Uint8Array => syntheticPdfBytes([
  '資料日期:2025/10/31',
  '臺幣活存 0325000***001 TWD 6,781.00',
]);

const trackedSyntheticPdf = new Uint8Array(
  readFileSync(new URL('./fixtures/synthetic-accounting-statement.pdf', import.meta.url)),
);

const postJson = (baseUrl: string, path: string, payload: unknown) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});

const trustedResolverFor = (actor: ReturnType<typeof syntheticActor>) =>
  createAccountingTrustedSessionResolver({
    resolveVerifiedSession: () => ({
      subjectId: actor.subjectId,
      actor,
      authorizedHouseholdId: actor.householdId,
      authorizationEpoch: 'statement-import-authorization-epoch',
      active: true as const,
      revoked: false as const,
    }),
  });

test('parses a deterministic synthetic PDF through canonical bank statement semantics', () => {
  const statement = syntheticBankPdf();
  const first = parseAccountingStatement({ fileName: 'synthetic-bank.pdf', bytes: statement });
  const second = parseAccountingStatement({ fileName: 'synthetic-bank.pdf', bytes: statement });
  const compressed = parseAccountingStatement({
    fileName: 'synthetic-bank-compressed.pdf',
    bytes: syntheticPdfBytes([
      '交易日期|摘要|提款|存款|轉入帳戶/備註',
      '114/10/03|Demo lunch|250||Synthetic meal',
      '114/10/04|Synthetic salary||1000|Synthetic payroll',
    ], { compressed: true }),
  });

  assert.equal(first.format, 'pdf');
  assert.equal(first.totalRowCount, 2);
  assert.equal(first.fileIssues.length, 0);
  assert.equal(first.rejectedRows.length, 0);
  assert.deepEqual(normalizedRows(first.acceptedRows), [
    {
      date: '2025/10/03',
      type: 'expense',
      amount: 250,
      bank: '玉山銀行',
      member: '家用',
      mainCategory: '其他',
      subCategory: '',
      description: 'Demo lunch - Synthetic meal',
    },
    {
      date: '2025/10/04',
      type: 'income',
      amount: 1000,
      bank: '玉山銀行',
      member: '家用',
      mainCategory: '其他',
      subCategory: '',
      description: 'Synthetic salary - Synthetic payroll',
    },
  ]);
  assert.deepEqual(first, second);
  assert.deepEqual(normalizedRows(compressed.acceptedRows), normalizedRows(first.acceptedRows));
});

test('parses the tracked synthetic browser PDF fixture', () => {
  const result = parseAccountingStatement({
    fileName: 'synthetic-accounting-statement.pdf',
    bytes: trackedSyntheticPdf,
  });

  assert.equal(result.format, 'pdf');
  assert.equal(result.fileIssues.length, 0);
  assert.equal(result.acceptedRows.length, 2);
  assert.deepEqual(result.acceptedRows.map(row => [row.date, row.type, row.amount]), [
    ['2025/10/03', 'expense', 250],
    ['2025/10/04', 'income', 1000],
  ]);
});

test('recovers PDF balance snapshots with strict date, currency, identifier, and finite-value semantics', () => {
  const result = parseAccountingStatement({
    fileName: 'synthetic-balances.pdf',
    bytes: syntheticBalancePdf(),
  });

  assert.equal(result.format, 'pdf');
  assert.equal(result.fileIssues.length, 0);
  assert.equal(result.acceptedRows.length, 2);
  assert.equal(result.acceptedBalances.length, 2);
  assert.equal(result.rejectedBalances.length, 0);
  assert.deepEqual(result.acceptedBalances, [
    {
      lineNumber: 2,
      date: '2025/10/31',
      accountType: '臺幣活存',
      accountNumber: '0325000***001',
      currency: 'TWD',
      balance: 6781,
    },
    {
      lineNumber: 3,
      date: '2025/10/31',
      accountType: '外幣活存',
      accountNumber: '0325000***002',
      currency: 'USD',
      balance: 127.5,
    },
  ]);
});

test('supports a balance-only PDF result without inventing transactions or dates', () => {
  const result = parseAccountingStatement({
    fileName: 'synthetic-balance-only.pdf',
    bytes: syntheticBalanceOnlyPdf(),
  });

  assert.equal(result.fileIssues.length, 0);
  assert.equal(result.acceptedRows.length, 0);
  assert.equal(result.acceptedBalances.length, 1);
  assert.equal(result.acceptedBalances[0]?.date, '2025/10/31');
});

test('rejects malformed PDF balance candidates deterministically while preserving valid candidates', () => {
  const unsupportedCurrency = parseAccountingStatement({
    fileName: 'unsupported-balance-currency.pdf',
    bytes: syntheticPdfBytes([
      '資料日期:2025/10/31',
      '臺幣活存 0325000***003 XYZ 1.00',
    ]),
  });
  const nonFiniteBalance = parseAccountingStatement({
    fileName: 'non-finite-balance.pdf',
    bytes: syntheticPdfBytes([
      '資料日期:2025/10/31',
      '臺幣活存 0325000***004 TWD NaN',
      '臺幣活存 0325000***005 TWD 2.00',
    ]),
  });
  const invalidDate = parseAccountingStatement({
    fileName: 'invalid-balance-date.pdf',
    bytes: syntheticPdfBytes([
      '資料日期:2025/02/30',
      '臺幣活存 0325000***006 TWD 3.00',
    ]),
  });
  const missingDate = parseAccountingStatement({
    fileName: 'missing-balance-date.pdf',
    bytes: syntheticPdfBytes([
      '臺幣活存 0325000***007 TWD 4.00',
    ]),
  });
  const unmaskedIdentifier = parseAccountingStatement({
    fileName: 'unmasked-balance-identifier.pdf',
    bytes: syntheticPdfBytes([
      '資料日期:2025/10/31',
      '臺幣活存 0325000008 TWD 5.00',
    ]),
  });

  assert.equal(unsupportedCurrency.acceptedBalances.length, 0);
  assert.equal(unsupportedCurrency.rejectedBalances[0]?.code, 'unsupported_balance_currency');
  assert.equal(nonFiniteBalance.acceptedBalances.length, 1);
  assert.equal(nonFiniteBalance.rejectedBalances[0]?.code, 'invalid_balance_amount');
  assert.equal(invalidDate.rejectedBalances[0]?.code, 'invalid_balance_date');
  assert.equal(missingDate.rejectedBalances[0]?.code, 'missing_balance_date');
  assert.equal(unmaskedIdentifier.rejectedBalances[0]?.code, 'invalid_balance_account_identifier');
});

test('does not emit account identifiers or balance values in parser diagnostics', () => {
  const logs: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  const capture = (...values: unknown[]): void => {
    logs.push(values.map(value => String(value)).join(' '));
  };
  console.log = capture;
  console.warn = capture;
  console.error = capture;
  try {
    parseAccountingStatement({
      fileName: 'synthetic-balances.pdf',
      bytes: syntheticBalancePdf(),
    });
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  }

  assert.doesNotMatch(logs.join('\n'), /0325000|6781|127\.5/);
});

test('classifies malformed PDF rows deterministically without accepting invented amounts', () => {
  const result = parseAccountingStatement({
    fileName: 'synthetic-malformed-row.pdf',
    bytes: syntheticPdfBytes([
      '交易日期|摘要|提款|存款|轉入帳戶/備註',
      '114/10/03|Demo lunch|250||Synthetic meal',
      '114/10/99|Broken date|not-a-number||Synthetic malformed row',
      '114/10/05|Ambiguous direction|||No direction fact',
    ]),
  });

  assert.equal(result.fileIssues.length, 0);
  assert.equal(result.totalRowCount, 3);
  assert.equal(result.acceptedRows.length, 1);
  assert.equal(result.rejectedRows.length, 2);
  assert.deepEqual(result.rejectedRows.map(row => row.code), ['invalid_date', 'invalid_amount']);
});

test('rejects invalid, unsupported, and password-protected PDFs before any canonical rows exist', () => {
  const invalid = parseAccountingStatement({ fileName: 'invalid.pdf', bytes: bytes('not a PDF') });
  const unsupported = parseAccountingStatement({
    fileName: 'unsupported.pdf',
    bytes: syntheticPdfBytes(['Demo Bank cover page without statement headers']),
  });
  const encrypted = parseAccountingStatement({
    fileName: 'encrypted.pdf',
    bytes: syntheticPdfBytes(['交易日期|摘要|提款|存款'], { encrypted: true }),
  });

  assert.equal(invalid.fileIssues[0]?.code, 'malformed_pdf');
  assert.equal(unsupported.fileIssues[0]?.code, 'missing_required_headers');
  assert.equal(encrypted.fileIssues[0]?.code, 'password_protected_pdf');
  for (const result of [invalid, unsupported, encrypted]) {
    assert.equal(result.acceptedRows.length, 0);
    assert.equal(result.rejectedRows.length, 0);
  }
});

test('parses legacy bank CSV semantics with quoted fields, BOM, CRLF, blanks, and partial rejection', () => {
  const result = parseAccountingStatement({
    fileName: 'synthetic-bank.csv',
    bytes: bytes(
      '\ufeff交易日期,摘要,提款,存款,轉入帳戶/備註,對方帳號,餘額\r\n'
      + '114/10/03,"午餐, 家庭",250,,"餐飲, 含水果",,42822\r\n'
      + '\r\n'
      + '114/10/04,薪資轉帳,,1000,公司薪資,,43822\r\n'
      + '114/10/99,錯誤日期,,100,,,,\r\n'
      + '114/10/05,錯誤金額,Infinity,,,,,\r\n',
    ),
  });

  assert.equal(result.format, 'csv');
  assert.equal(result.totalRowCount, 4);
  assert.equal(result.acceptedRows.length, 2);
  assert.equal(result.rejectedRows.length, 2);
  assert.deepEqual(normalizedRows(result.acceptedRows), [
    {
      date: '2025/10/03',
      type: 'expense',
      amount: 250,
      bank: '玉山銀行',
      member: '家用',
      mainCategory: '其他',
      subCategory: '',
      description: '午餐, 家庭 - 餐飲, 含水果',
    },
    {
      date: '2025/10/04',
      type: 'income',
      amount: 1000,
      bank: '玉山銀行',
      member: '家用',
      mainCategory: '收入',
      subCategory: '薪資',
      description: '薪資轉帳 - 公司薪資',
    },
  ]);
  assert.deepEqual(result.rejectedRows.map(row => row.code), ['invalid_date', 'invalid_amount']);
});

test('standard CSV and XLSX normalize to the same canonical transaction values', () => {
  const rows: unknown[][] = [
    ['日期', '銀行別', '主分類', '子分類', '說明', '成員', '金額', '類型'],
    ['2025/10/03', '玉山銀行', '收入', '薪資', '薪資轉帳', '家用', 50_000, '收入'],
    ['2025/10/04', '現金', '生活費用', '餐飲', '午餐, 家庭', '家用', -250, '支出'],
  ];
  const csv = parseAccountingStatement({
    fileName: 'standard.csv',
    bytes: bytes(rows.map(row => row.map(value => {
      const text = String(value);
      return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    }).join(',')).join('\n')),
  });
  const workbook = parseAccountingStatement({
    fileName: 'standard.xlsx',
    bytes: xlsxBytes([
      { name: 'Summary', rows: [['項目', '值'], ['交易筆數', 2]] },
      { name: 'Transactions', rows },
    ]),
  });

  assert.equal(csv.worksheetName, undefined);
  assert.equal(workbook.worksheetName, 'Transactions');
  assert.deepEqual(normalizedRows(csv.acceptedRows), normalizedRows(workbook.acceptedRows));
  assert.deepEqual(csv.rejectedRows, []);
  assert.deepEqual(workbook.rejectedRows, []);
});

test('falls back to the first XLSX worksheet only when Transactions is absent', () => {
  const result = parseAccountingStatement({
    fileName: 'ledger.xlsx',
    bytes: xlsxBytes([
      {
        name: 'Ledger',
        rows: [
          ['日期', '銀行別', '主分類', '子分類', '說明', '成員', '金額', '類型'],
          ['2025/10/05', '現金', '生活費用', '餐飲', '午餐', '家用', -80, '支出'],
        ],
      },
      { name: 'Summary', rows: [['項目', '值'], ['交易筆數', 1]] },
    ]),
  });

  assert.equal(result.worksheetName, 'Ledger');
  assert.equal(result.acceptedRows[0]?.description, '午餐');
  assert.equal(result.acceptedRows[0]?.type, 'expense');
});

test('rejects unsafe statement shapes without accepted rows or destination control', () => {
  const malformedCsv = parseAccountingStatement({
    fileName: 'broken.csv',
    bytes: bytes('交易日期,摘要,提款,存款\n114/10/03,"unclosed,250,,'),
  });
  const unsupported = parseAccountingStatement({
    fileName: 'statement.pdf',
    bytes: bytes('not parsed'),
  });
  const missingHeaders = parseAccountingStatement({
    fileName: 'missing.csv',
    bytes: bytes('date,amount\n2025/10/03,10'),
  });
  const invalidType = parseAccountingStatement({
    fileName: 'invalid-type.csv',
    bytes: bytes(
      '日期,銀行別,主分類,子分類,說明,成員,金額,類型\n'
      + '2025/10/03,現金,其他,,safe,家用,10,transfer',
    ),
  });
  const corruptXlsx = parseAccountingStatement({
    fileName: 'corrupt.xlsx',
    bytes: bytes('not an xlsx workbook'),
  });
  const noTransactionSheet = parseAccountingStatement({
    fileName: 'summary-only.xlsx',
    bytes: xlsxBytes([{ name: 'Summary', rows: [['項目', '值'], ['交易筆數', 2]] }]),
  });

  assert.equal(malformedCsv.fileIssues[0]?.code, 'malformed_csv');
  assert.equal(unsupported.fileIssues[0]?.code, 'malformed_pdf');
  assert.equal(missingHeaders.fileIssues[0]?.code, 'missing_required_headers');
  assert.equal(invalidType.rejectedRows[0]?.code, 'unsupported_transaction_type');
  assert.equal(corruptXlsx.fileIssues[0]?.code, 'malformed_xlsx');
  assert.equal(noTransactionSheet.fileIssues[0]?.code, 'no_valid_transaction_sheet');
  for (const result of [malformedCsv, unsupported, missingHeaders, invalidType, corruptXlsx, noTransactionSheet]) {
    assert.equal(result.acceptedRows.length, 0);
  }
});

test('does not map a household column from a statement into canonical row fields', () => {
  const result = parseAccountingStatement({
    fileName: 'household-column.csv',
    bytes: bytes(
      '日期,銀行別,主分類,子分類,說明,成員,金額,類型,householdId\n'
      + '2025/10/03,現金,其他,,safe,家用,10,支出,household-attacker',
    ),
  });

  assert.equal(result.acceptedRows.length, 1);
  assert.equal('householdId' in (result.acceptedRows[0] ?? {}), false);
  assert.equal(result.acceptedRows[0]?.description, 'safe');
});

test('statement surface previews without ledger writes, enforces household scope, and replays idempotently', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const context = createSessionWorkflowContext({ repository });
  const householdA = syntheticActor('statement-household-a', 'statement-subject-a');
  const householdB = syntheticActor('statement-household-b', 'statement-subject-b');
  const serverA = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: trustedResolverFor(householdA),
    }),
  });
  const serverB = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: trustedResolverFor(householdB),
    }),
  });
  await serverA.start();
  await serverB.start();

  const statement = bytes(
    '交易日期,摘要,提款,存款,轉入帳戶/備註\n'
    + '114/10/03,"午餐, 家庭",250,,餐飲\n'
    + '114/10/04,薪資轉帳,,1000,公司薪資\n',
  );
  const payload = {
    fileName: 'synthetic-bank.csv',
    contentBase64: Buffer.from(statement).toString('base64'),
  };

  try {
    const page = await (await fetch(`${serverA.baseUrl}/accounting`)).text();
    assert.match(page, /Import CSV\/XLSX\/PDF Statement/);
    assert.match(page, /data-testid="accounting-statement-file"/);

    const previewResponse = await postJson(
      serverA.baseUrl as string,
      '/accounting/statement/preview?householdId=attacker-household',
      payload,
    );
    const previewBody = await previewResponse.json() as {
      ok: boolean;
      data: {
        previewSessionId: string;
        format: string;
        acceptedRowCount: number;
        rejectedRowCount: number;
        errorCount: number;
        rows: Array<{ description: string }>;
      };
    };
    assert.equal(previewResponse.status, 200);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.data.format, 'csv');
    assert.equal(previewBody.data.acceptedRowCount, 2);
    assert.equal(previewBody.data.rejectedRowCount, 0);
    assert.equal(previewBody.data.errorCount, 0);
    assert.equal(previewBody.data.rows[0]?.description, '午餐, 家庭 - 餐飲');
    assert.equal(repository.transactionCalls, 0);

    const beforeCommit = await (await fetch(`${serverA.baseUrl}/accounting`)).text();
    assert.match(beforeCommit, /data-testid="accounting-transactions-empty"/);
    assert.match(beforeCommit, /data-testid="accounting-ledger-balance">0/);
    assert.equal(repository.transactionCalls, 0);

    const forged = await postJson(`${serverB.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: previewBody.data.previewSessionId,
      currency: 'TWD',
    });
    assert.equal(forged.status, 409);
    assert.equal(repository.transactionCalls, 0);

    const committed = await postJson(`${serverA.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: previewBody.data.previewSessionId,
      currency: 'TWD',
    });
    const committedBody = await committed.json() as {
      ok: boolean;
      data: { status: string; committedTransactionCount: number; committedBalanceCount: number };
    };
    assert.equal(committed.status, 200);
    assert.equal(committedBody.ok, true);
    assert.equal(committedBody.data.status, 'committed');
    assert.equal(committedBody.data.committedTransactionCount, 2);
    assert.equal(committedBody.data.committedBalanceCount, 0);
    assert.equal(repository.transactionCalls, 1);

    const afterCommit = await (await fetch(`${serverA.baseUrl}/accounting?statementImported=1`)).text();
    assert.match(afterCommit, /data-testid="accounting-statement-import-success"/);
    assert.match(afterCommit, /data-testid="accounting-transaction-count">2/);
    assert.match(afterCommit, /data-testid="accounting-ledger-balance">750/);
    const foreignLedger = await (await fetch(`${serverB.baseUrl}/accounting`)).text();
    assert.match(foreignLedger, /data-testid="accounting-transactions-empty"/);

    const replayPreview = await postJson(`${serverA.baseUrl}`, '/accounting/statement/preview', payload);
    const replayPreviewBody = await replayPreview.json() as { data: { previewSessionId: string } };
    const replayCommit = await postJson(`${serverA.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: replayPreviewBody.data.previewSessionId,
      currency: 'TWD',
    });
    const replayBody = await replayCommit.json() as {
      data: { status: string; committedTransactionCount: number };
    };
    assert.equal(replayCommit.status, 200);
    assert.equal(replayBody.data.status, 'existing');
    assert.equal(replayBody.data.committedTransactionCount, 0);
    assert.equal(repository.transactionCalls, 2);
    const afterReplay = await (await fetch(`${serverA.baseUrl}/accounting`)).text();
    assert.match(afterReplay, /data-testid="accounting-transaction-count">2/);
  } finally {
    await serverA.stop();
    await serverB.stop();
  }
});

test('PDF statement preview is zero-write, commit reuses the canonical path, and replay is existing', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const context = createSessionWorkflowContext({ repository });
  const actor = syntheticActor('pdf-statement-household', 'pdf-statement-subject');
  const server = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: trustedResolverFor(actor),
    }),
  });
  await server.start();

  const pdf = syntheticBankPdf();
  const payload = {
    fileName: 'synthetic-bank.pdf',
    contentBase64: Buffer.from(pdf).toString('base64'),
  };

  try {
    const page = await (await fetch(`${server.baseUrl}/accounting`)).text();
    assert.match(page, /Import CSV\/XLSX\/PDF Statement/);
    assert.match(page, /accept="\.csv,\.xlsx,\.pdf"/);

    const previewResponse = await postJson(`${server.baseUrl}`, '/accounting/statement/preview', payload);
    const previewBody = await previewResponse.json() as {
      ok: boolean;
      data: {
        previewSessionId: string;
        format: string;
        acceptedRowCount: number;
        rejectedRowCount: number;
        errorCount: number;
      };
    };
    assert.equal(previewResponse.status, 200);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.data.format, 'pdf');
    assert.equal(previewBody.data.acceptedRowCount, 2);
    assert.equal(previewBody.data.rejectedRowCount, 0);
    assert.equal(previewBody.data.errorCount, 0);
    assert.equal(repository.transactionCalls, 0);
    const beforeCommit = await (await fetch(`${server.baseUrl}/accounting`)).text();
    assert.match(beforeCommit, /data-testid="accounting-transactions-empty"/);

    const committed = await postJson(`${server.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: previewBody.data.previewSessionId,
      currency: 'TWD',
    });
    const committedBody = await committed.json() as {
      ok: boolean;
      data: { status: string; committedTransactionCount: number; committedBalanceCount: number };
    };
    assert.equal(committed.status, 200);
    assert.equal(committedBody.ok, true);
    assert.equal(committedBody.data.status, 'committed');
    assert.equal(committedBody.data.committedTransactionCount, 2);
    assert.equal(committedBody.data.committedBalanceCount, 0);
    assert.equal(repository.transactionCalls, 1);
    const afterCommit = await (await fetch(`${server.baseUrl}/accounting`)).text();
    assert.match(afterCommit, /data-testid="accounting-transaction-count">2/);

    const replayPreview = await postJson(`${server.baseUrl}`, '/accounting/statement/preview', payload);
    const replayPreviewBody = await replayPreview.json() as { data: { previewSessionId: string } };
    const replayCommit = await postJson(`${server.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: replayPreviewBody.data.previewSessionId,
      currency: 'TWD',
    });
    const replayBody = await replayCommit.json() as {
      data: { status: string; committedTransactionCount: number };
    };
    assert.equal(replayCommit.status, 200);
    assert.equal(replayBody.data.status, 'existing');
    assert.equal(replayBody.data.committedTransactionCount, 0);

    const invalidPreview = await postJson(`${server.baseUrl}`, '/accounting/statement/preview', {
      fileName: 'invalid.pdf',
      contentBase64: Buffer.from('not a PDF').toString('base64'),
    });
    const invalidBody = await invalidPreview.json() as {
      ok: boolean;
      data: { previewSessionId: string; acceptedRowCount: number; errorCount: number };
    };
    assert.equal(invalidPreview.status, 200);
    assert.equal(invalidBody.ok, true);
    assert.equal(invalidBody.data.acceptedRowCount, 0);
    assert.equal(invalidBody.data.errorCount, 1);
    const invalidCommit = await postJson(`${server.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: invalidBody.data.previewSessionId,
      currency: 'TWD',
    });
    assert.equal(invalidCommit.status, 409);
    assert.equal(repository.listActiveTransactions(actor.householdId).length, 2);
  } finally {
    await server.stop();
  }
});

test('PDF balance snapshots share statement preview, atomic commit, replay, and rollback lineage', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const context = createSessionWorkflowContext({ repository });
  const actor = syntheticActor('pdf-balance-household', 'pdf-balance-subject');
  const server = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: trustedResolverFor(actor),
    }),
  });
  await server.start();

  const payload = {
    fileName: 'synthetic-balances.pdf',
    contentBase64: Buffer.from(syntheticBalancePdf()).toString('base64'),
  };

  try {
    const previewResponse = await postJson(server.baseUrl as string, '/accounting/statement/preview', payload);
    const previewBody = await previewResponse.json() as {
      ok: boolean;
      data: {
        previewSessionId: string;
        acceptedRowCount: number;
        acceptedBalanceCount: number;
        rejectedBalanceCount: number;
        balanceStatus: string;
        balances: Array<{ accountNumber: string; balance: number; currency: string }>;
      };
    };
    assert.equal(previewResponse.status, 200);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.data.acceptedRowCount, 2);
    assert.equal(previewBody.data.acceptedBalanceCount, 2);
    assert.equal(previewBody.data.rejectedBalanceCount, 0);
    assert.equal(previewBody.data.balanceStatus, 'recovered');
    assert.deepEqual(previewBody.data.balances.map(balance => ({
      accountNumber: balance.accountNumber,
      balance: balance.balance,
      currency: balance.currency,
    })), [
      { accountNumber: '••••0001', balance: 6781, currency: 'TWD' },
      { accountNumber: '••••0002', balance: 127.5, currency: 'USD' },
    ]);
    assert.equal(repository.transactionCalls, 0);

    const beforeCommit = await (await fetch(`${server.baseUrl}/accounting`)).text();
    assert.match(beforeCommit, /data-testid="accounting-transactions-empty"/);
    assert.match(beforeCommit, /data-testid="accounting-balances-empty"/);
    assert.equal(repository.transactionCalls, 0);

    const committed = await postJson(`${server.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: previewBody.data.previewSessionId,
      currency: 'TWD',
    });
    const committedBody = await committed.json() as {
      ok: boolean;
      data: {
        status: string;
        migrationRunId: string;
        committedTransactionCount: number;
        committedBalanceCount: number;
      };
    };
    assert.equal(committed.status, 200);
    assert.equal(committedBody.ok, true);
    assert.equal(committedBody.data.status, 'committed');
    assert.equal(committedBody.data.committedTransactionCount, 2);
    assert.equal(committedBody.data.committedBalanceCount, 2);
    assert.equal(repository.transactionCalls, 1);
    assert.deepEqual(repository.listActiveBalances(actor.householdId).map(balance => [
      balance.snapshotOn,
      balance.sourceCurrency,
      balance.sourceSignedBalance,
    ]), [
      ['2025/10/31', 'TWD', 6781],
      ['2025/10/31', 'USD', 127.5],
    ]);

    const afterCommit = await (await fetch(`${server.baseUrl}/accounting?statementImported=1`)).text();
    assert.match(afterCommit, /data-testid="accounting-statement-import-success"/);
    assert.match(afterCommit, /data-testid="accounting-transaction-count">2/);
    assert.match(afterCommit, /data-testid="accounting-balance-count">2/);
    assert.doesNotMatch(afterCommit, /0325000/);

    const replayPreview = await postJson(`${server.baseUrl}`, '/accounting/statement/preview', payload);
    const replayPreviewBody = await replayPreview.json() as { data: { previewSessionId: string } };
    const replayCommit = await postJson(`${server.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: replayPreviewBody.data.previewSessionId,
      currency: 'TWD',
    });
    const replayBody = await replayCommit.json() as {
      data: { status: string; committedTransactionCount: number; committedBalanceCount: number };
    };
    assert.equal(replayCommit.status, 200);
    assert.equal(replayBody.data.status, 'existing');
    assert.equal(replayBody.data.committedTransactionCount, 0);
    assert.equal(replayBody.data.committedBalanceCount, 0);
    assert.equal(repository.listActiveTransactions(actor.householdId).length, 2);
    assert.equal(repository.listActiveBalances(actor.householdId).length, 2);

    const rolledBack = await context.workflow.rollbackMigration(actor, committedBody.data.migrationRunId);
    assert.equal(rolledBack.status, 'success');
    if (
      rolledBack.status === 'success'
      && (rolledBack.value.status === 'rolled_back' || rolledBack.value.status === 'existing')
    ) {
      assert.equal(rolledBack.value.removedTransactionCount, 2);
      assert.equal(rolledBack.value.removedBalanceCount, 2);
    }
    assert.equal(repository.listActiveTransactions(actor.householdId).length, 0);
    assert.equal(repository.listActiveBalances(actor.householdId).length, 0);
  } finally {
    await server.stop();
  }
});

test('balance-only statement commits without a transaction currency and invalid balances do not block valid transactions', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const context = createSessionWorkflowContext({ repository });
  const actor = syntheticActor('balance-only-household', 'balance-only-subject');

  const balancePreview = await context.workflow.startStatementPreview(actor, {
    fileName: 'synthetic-balance-only.pdf',
    bytes: syntheticBalanceOnlyPdf(),
  });
  assert.equal(balancePreview.status, 'success');
  if (balancePreview.status !== 'success') return;
  assert.equal(balancePreview.value.acceptedRowCount, 0);
  assert.equal(balancePreview.value.acceptedBalanceCount, 1);

  const balancePlan = await context.workflow.prepareStatementPlan(
    actor,
    balancePreview.value.previewSessionId,
    '',
  );
  assert.equal(balancePlan.status, 'success');
  if (balancePlan.status !== 'success' || !balancePlan.value.ready) return;
  assert.equal(balancePlan.value.plannedTransactionCount, 0);
  assert.equal(balancePlan.value.plannedBalanceCount, 1);
  const balanceCommit = await context.workflow.commitStatementPlan(actor, balancePlan.value.planSessionId);
  assert.equal(balanceCommit.status, 'success');
  if (balanceCommit.status !== 'success') return;
  assert.equal(balanceCommit.value.committedTransactionCount, 0);
  assert.equal(balanceCommit.value.committedBalanceCount, 1);

  const mixedPreview = await context.workflow.startStatementPreview(actor, {
    fileName: 'synthetic-invalid-balance.pdf',
    bytes: syntheticPdfBytes([
      '資料日期:2025/10/31',
      '臺幣活存 0325000***009 TWD NaN',
      '交易日期|摘要|提款|存款|轉入帳戶/備註',
      '114/10/03|Synthetic expense|25||Synthetic row',
    ]),
  });
  assert.equal(mixedPreview.status, 'success');
  if (mixedPreview.status !== 'success') return;
  assert.equal(mixedPreview.value.acceptedRowCount, 1);
  assert.equal(mixedPreview.value.acceptedBalanceCount, 0);
  assert.equal(mixedPreview.value.rejectedRowCount, 0);
  assert.equal(mixedPreview.value.rejectedBalanceCount, 1);

  const mixedPlan = await context.workflow.prepareStatementPlan(
    actor,
    mixedPreview.value.previewSessionId,
    'TWD',
  );
  assert.equal(mixedPlan.status, 'success');
  if (mixedPlan.status !== 'success' || !mixedPlan.value.ready) return;
  const mixedCommit = await context.workflow.commitStatementPlan(actor, mixedPlan.value.planSessionId);
  assert.equal(mixedCommit.status, 'success');
  assert.equal(repository.listActiveTransactions(actor.householdId).length, 1);
  assert.equal(repository.listActiveBalances(actor.householdId).length, 1);
});

test('statement rows survive SQLite reopen and remain canonical CRUD/export consumers', async testContext => {
  const fixture = await createSqliteAccountingRepositoryFixture(testContext);
  const repository = fixture.openRepository();
  const context = createSessionWorkflowContext({ repository });
  const actor = syntheticActor('statement-sqlite-household', 'statement-sqlite-subject');
  const statement = xlsxBytes([
    {
      name: 'Transactions',
      rows: [
        ['日期', '銀行別', '主分類', '子分類', '說明', '成員', '金額', '類型'],
        ['2025/10/03', 'Synthetic Bank', '收入', '薪資', 'Synthetic income', '家用', 500, '收入'],
        ['2025/10/04', 'Synthetic Bank', '其他', '', 'Synthetic expense', '家用', -80, '支出'],
      ],
    },
  ]);
  const preview = await context.workflow.startStatementPreview(actor, {
    fileName: 'synthetic.xlsx',
    bytes: statement,
  });
  assert.equal(preview.status, 'success');
  if (preview.status !== 'success') return;
  const plan = await context.workflow.prepareStatementPlan(
    actor,
    preview.value.previewSessionId,
    'TWD',
  );
  assert.equal(plan.status, 'success');
  if (plan.status !== 'success' || !plan.value.ready) return;
  const committed = await context.workflow.commitStatementPlan(actor, plan.value.planSessionId);
  assert.equal(committed.status, 'success');
  assert.equal(repository.listActiveTransactions(actor.householdId).length, 2);
  repository.close();

  const reopened = fixture.openRepository();
  const reopenedContext = createSessionWorkflowContext({ repository: reopened });
  const reopenedLedger = await reopenedContext.workflow.readLedger(actor);
  assert.equal(reopenedLedger.status, 'success');
  if (reopenedLedger.status !== 'success') return;
  assert.equal(reopenedLedger.value.transactions.length, 2);
  assert.equal(
    reopenedLedger.value.transactions.reduce(
      (sum, transaction) => sum + (transaction.direction === 'expense' ? -transaction.sourceMagnitude : transaction.sourceMagnitude),
      0,
    ),
    420,
  );

  const firstTransaction = reopenedLedger.value.transactions[0];
  if (firstTransaction === undefined) return;
  const update = await reopenedContext.workflow.updateTransaction(actor, firstTransaction.recordId, {
    date: '2025/10/05',
    type: 'income',
    amount: 600,
    bank: 'Edited Bank',
    member: '家用',
    mainCategory: '收入',
    subCategory: '調整',
    description: 'Edited imported statement row',
  });
  assert.equal(update.status, 'success');
  const exportLedger = await reopenedContext.workflow.readLedger(actor);
  assert.equal(exportLedger.status, 'success');
  if (exportLedger.status !== 'success') return;
  const exported = XLSX.read(createAccountingXlsxBuffer(exportLedger.value), { type: 'buffer' });
  const transactionsSheet = exported.Sheets.Transactions;
  if (transactionsSheet === undefined) throw new Error('Transactions export sheet is missing.');
  const exportedRows = XLSX.utils.sheet_to_json<unknown[]>(transactionsSheet, {
    header: 1,
    raw: true,
    defval: '',
  });
  assert.ok(exportedRows.some(row => row.includes('Edited imported statement row')));
  assert.ok(exportedRows.some(row => row.includes(600)));
});
