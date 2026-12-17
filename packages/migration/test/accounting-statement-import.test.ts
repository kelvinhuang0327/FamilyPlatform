import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { after, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  createAccountingTrustedSessionResolver,
  createAccountingUserSurface,
  createOutcomeLabServer as createOutcomeLabServerBase,
  createAccountingXlsxBuffer,
  parseAccountingStatement,
  type AccountingStatementRow,
} from '../src/index.js';
import { createSessionWorkflowContext } from './fixtures/accounting-session-workflow.js';
import { createSqliteAccountingRepositoryFixture } from './fixtures/accounting-sqlite-migration-repository.js';
import { ObservedAccountingMigrationRepository, syntheticActor } from './fixtures/accounting-authorization-service.js';

const isolatedServerDirectories: string[] = [];
const createOutcomeLabServer = (options: NonNullable<Parameters<typeof createOutcomeLabServerBase>[0]> = {}) => {
  const directory = mkdtempSync(join(tmpdir(), 'fp2-pet22-statement-import-'));
  isolatedServerDirectories.push(directory);
  return createOutcomeLabServerBase({
    ...options,
    housekeepingDatabaseFilePath: options.housekeepingDatabaseFilePath ?? join(directory, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: options.householdInventoryDatabaseFilePath ?? join(directory, 'household-inventory.sqlite'),
    householdShoppingListDatabaseFilePath: options.householdShoppingListDatabaseFilePath ?? join(directory, 'household-shopping-list.sqlite'),
    inventoryShoppingDatabaseFilePath: options.inventoryShoppingDatabaseFilePath ?? join(directory, 'inventory-shopping.sqlite'),
    galleryDatabaseFilePath: options.galleryDatabaseFilePath ?? join(directory, 'gallery.sqlite'),
    galleryObjectRootPath: options.galleryObjectRootPath ?? join(directory, 'gallery-objects'),
  });
};
after(() => {
  for (const directory of isolatedServerDirectories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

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

const generatedWorkbookZip = async () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Header'],
    ['Value'],
  ]), 'Sheet1');
  return JSZip.loadAsync(XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }));
};

const prototypePollutionWorkbook = async (): Promise<Buffer> => {
  const zip = await generatedWorkbookZip();
  const contentTypesEntry = zip.file('[Content_Types].xml');
  if (contentTypesEntry === null) throw new Error('Generated workbook is missing content types.');
  const contentTypes = await contentTypesEntry.async('string');
  zip.file('[Content_Types].xml', contentTypes.replace(
    '</Types>',
    '<Override PartName="/xl/threadedComments/threadedComment1.xml" ContentType="application/vnd.ms-excel.threadedcomments+xml"/></Types>',
  ));
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId5" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/>'
    + '</Relationships>');
  zip.file('xl/threadedComments/threadedComment1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">'
    + '<threadedComment ref="__proto__" dT="2026-01-01T00:00:00Z" personId="{00000000-0000-0000-0000-000000000001}" id="{00000000-0000-0000-0000-000000000002}">'
    + '<text>adversarial comment</text>'
    + '</threadedComment>'
    + '</ThreadedComments>');
  return zip.generateAsync({ type: 'nodebuffer' });
};

const unclosedXmlCommentWorkbook = async (): Promise<Buffer> => {
  const zip = await generatedWorkbookZip();
  const stylesEntry = zip.file('xl/styles.xml');
  if (stylesEntry === null) throw new Error('Generated workbook is missing styles.');
  const styles = await stylesEntry.async('string');
  zip.file('xl/styles.xml', `${styles}${'<!--'.repeat(16_384)}`);
  return zip.generateAsync({ type: 'nodebuffer' });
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

const PADDING = Buffer.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

const computeKeyR2 = (password: string, oBuffer: Buffer, pNumber: number, idBuffer: Buffer): Buffer => {
  const pwBuf = Buffer.alloc(32);
  const userBuf = Buffer.from(password, 'latin1');
  userBuf.copy(pwBuf, 0, 0, Math.min(32, userBuf.length));
  if (userBuf.length < 32) {
    PADDING.copy(pwBuf, userBuf.length, 0, 32 - userBuf.length);
  }
  const pBuf = Buffer.alloc(4);
  pBuf.writeInt32LE(pNumber, 0);

  const hash = crypto.createHash('md5')
    .update(pwBuf)
    .update(oBuffer)
    .update(pBuf)
    .update(idBuffer)
    .digest();
  return hash.subarray(0, 5);
};

const rc4 = (key: Uint8Array, data: Buffer): Buffer => {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    const temp = s[i]!;
    s[i] = s[j]!;
    s[j] = temp;
  }
  let i = 0;
  j = 0;
  const out = Buffer.alloc(data.length);
  for (let k = 0; k < data.length; k += 1) {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    const temp = s[i]!;
    s[i] = s[j]!;
    s[j] = temp;
    out[k] = data[k]! ^ s[(s[i]! + s[j]!) & 255]!;
  }
  return out;
};

const encryptObject = (key: Uint8Array, objNum: number, genNum: number, data: Buffer): Buffer => {
  const objBuf = Buffer.alloc(5);
  objBuf.writeUIntLE(objNum, 0, 3);
  objBuf.writeUInt16LE(genNum, 3);
  const objKey = crypto.createHash('md5').update(key).update(objBuf).digest().subarray(0, 10);
  return rc4(objKey, data);
};

const syntheticEncryptedPdf = (
  lines: readonly string[],
  password = 'synthetic-statement-password',
): Uint8Array => {
  const pNumber = -4;
  const fileId = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  const ownerHash = crypto.createHash('md5').update(PADDING).digest().subarray(0, 5);
  const oBuffer = rc4(ownerHash, PADDING);
  const encKey = computeKeyR2(password, oBuffer, pNumber, fileId);
  const uBuffer = rc4(encKey, PADDING);

  const utf16HexStr = (val: string) => {
    let res = '';
    for (let i = 0; i < val.length; i += 1) {
      res += val.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
    }
    return res;
  };

  const toUnicodeCMap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Custom-ToUnicode def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
1 beginbfrange
<0000> <FFFF> <0000>
endbfrange
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;

  const content = [
    'BT',
    '/F1 8 Tf',
    '36 720 Td',
    ...lines.flatMap(line => [`<${utf16HexStr(line)}> Tj`, '0 -14 Td']),
    'ET',
    '',
  ].join('\n');

  const contentRaw = Buffer.from(content, 'latin1');
  const encContent = encryptObject(encKey, 7, 0, contentRaw);
  const cmapRaw = Buffer.from(toUnicodeCMap, 'latin1');
  const encCmap = encryptObject(encKey, 6, 0, cmapRaw);

  const oHex = oBuffer.toString('hex');
  const uHex = uBuffer.toString('hex');
  const idHex = fileId.toString('hex');

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1000 1000] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /Custom /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Custom /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor << /Type /FontDescriptor /FontName /Custom /Flags 4 >> >>',
    `<< /Length ${encCmap.length} >>\nstream\n${encCmap.toString('latin1')}\nendstream`,
    `<< /Length ${encContent.length} >>\nstream\n${encContent.toString('latin1')}\nendstream`,
    `<< /Filter /Standard /V 1 /R 2 /O <${oHex}> /U <${uHex}> /P ${pNumber} >>`,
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
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 8 0 R /ID [<${idHex}> <${idHex}>] >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(`${header}${body}${xref}\n${trailer}`, 'latin1');
};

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

test('parses a deterministic synthetic PDF through canonical bank statement semantics', async () => {
  const statement = syntheticBankPdf();
  const first = await parseAccountingStatement({ fileName: 'synthetic-bank.pdf', bytes: statement });
  const second = await parseAccountingStatement({ fileName: 'synthetic-bank.pdf', bytes: statement });
  const compressed = await parseAccountingStatement({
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

test('parses the tracked synthetic browser PDF fixture', async () => {
  const result = await parseAccountingStatement({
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

test('recovers PDF balance snapshots with strict date, currency, identifier, and finite-value semantics', async () => {
  const result = await parseAccountingStatement({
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

test('supports a balance-only PDF result without inventing transactions or dates', async () => {
  const result = await parseAccountingStatement({
    fileName: 'synthetic-balance-only.pdf',
    bytes: syntheticBalanceOnlyPdf(),
  });

  assert.equal(result.fileIssues.length, 0);
  assert.equal(result.acceptedRows.length, 0);
  assert.equal(result.acceptedBalances.length, 1);
  assert.equal(result.acceptedBalances[0]?.date, '2025/10/31');
});

test('rejects malformed PDF balance candidates deterministically while preserving valid candidates', async () => {
  const unsupportedCurrency = await parseAccountingStatement({
    fileName: 'unsupported-balance-currency.pdf',
    bytes: syntheticPdfBytes([
      '資料日期:2025/10/31',
      '臺幣活存 0325000***003 XYZ 1.00',
    ]),
  });
  const nonFiniteBalance = await parseAccountingStatement({
    fileName: 'non-finite-balance.pdf',
    bytes: syntheticPdfBytes([
      '資料日期:2025/10/31',
      '臺幣活存 0325000***004 TWD NaN',
      '臺幣活存 0325000***005 TWD 2.00',
    ]),
  });
  const invalidDate = await parseAccountingStatement({
    fileName: 'invalid-balance-date.pdf',
    bytes: syntheticPdfBytes([
      '資料日期:2025/02/30',
      '臺幣活存 0325000***006 TWD 3.00',
    ]),
  });
  const missingDate = await parseAccountingStatement({
    fileName: 'missing-balance-date.pdf',
    bytes: syntheticPdfBytes([
      '臺幣活存 0325000***007 TWD 4.00',
    ]),
  });
  const unmaskedIdentifier = await parseAccountingStatement({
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

test('does not emit account identifiers or balance values in parser diagnostics', async () => {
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
    await parseAccountingStatement({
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

test('classifies malformed PDF rows deterministically without accepting invented amounts', async () => {
  const result = await parseAccountingStatement({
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

test('rejects invalid, unsupported, and locked password-protected PDFs before any canonical rows exist', async () => {
  const invalid = await parseAccountingStatement({ fileName: 'invalid.pdf', bytes: bytes('not a PDF') });
  const unsupported = await parseAccountingStatement({
    fileName: 'unsupported.pdf',
    bytes: syntheticPdfBytes(['Demo Bank cover page without statement headers']),
  });
  const encryptedWithoutPassword = await parseAccountingStatement({
    fileName: 'encrypted.pdf',
    bytes: syntheticEncryptedPdf(['交易日期|摘要|提款|存款']),
  });

  assert.equal(invalid.fileIssues[0]?.code, 'malformed_pdf');
  assert.equal(unsupported.fileIssues[0]?.code, 'missing_required_headers');
  assert.equal(encryptedWithoutPassword.fileIssues[0]?.code, 'password_protected_pdf');
  for (const result of [invalid, unsupported, encryptedWithoutPassword]) {
    assert.equal(result.acceptedRows.length, 0);
    assert.equal(result.rejectedRows.length, 0);
  }
});

test('handles password-protected PDFs: wrong password is zero-write and correct password parses canonical rows', async () => {
  const testPassword = 'synthetic-auth-password-789';
  const encryptedBytes = syntheticEncryptedPdf([
    '交易日期|摘要|提款|存款|轉入帳戶/備註',
    '114/10/03|Encrypted lunch|320||Synthetic encrypted meal',
    '114/10/04|Encrypted salary||2500|Synthetic encrypted payroll',
  ], testPassword);

  // 1. Without password -> password_protected_pdf
  const noPassword = await parseAccountingStatement({
    fileName: 'locked.pdf',
    bytes: encryptedBytes,
  });
  assert.equal(noPassword.fileIssues[0]?.code, 'password_protected_pdf');
  assert.equal(noPassword.acceptedRows.length, 0);

  // 2. With wrong password -> incorrect_pdf_password
  const wrongPassword = await parseAccountingStatement({
    fileName: 'locked.pdf',
    bytes: encryptedBytes,
    password: 'wrong-pass-attempt',
  });
  assert.equal(wrongPassword.fileIssues[0]?.code, 'incorrect_pdf_password');
  assert.equal(wrongPassword.fileIssues[0]?.reason, 'Incorrect PDF password.');
  assert.equal(wrongPassword.acceptedRows.length, 0);
  assert.doesNotMatch(JSON.stringify(wrongPassword), /wrong-pass-attempt/);

  // 3. With correct password -> successful parse
  const correctPassword = await parseAccountingStatement({
    fileName: 'locked.pdf',
    bytes: encryptedBytes,
    password: testPassword,
  });
  assert.equal(correctPassword.format, 'pdf');
  assert.equal(correctPassword.fileIssues.length, 0);
  assert.equal(correctPassword.acceptedRows.length, 2);
  assert.deepEqual(normalizedRows(correctPassword.acceptedRows), [
    {
      date: '2025/10/03',
      type: 'expense',
      amount: 320,
      bank: '玉山銀行',
      member: '家用',
      mainCategory: '其他',
      subCategory: '',
      description: 'Encrypted lunch - Synthetic encrypted meal',
    },
    {
      date: '2025/10/04',
      type: 'income',
      amount: 2500,
      bank: '玉山銀行',
      member: '家用',
      mainCategory: '其他',
      subCategory: '',
      description: 'Encrypted salary - Synthetic encrypted payroll',
    },
  ]);
});

test('parses legacy bank CSV semantics with quoted fields, BOM, CRLF, blanks, and partial rejection', async () => {
  const result = await parseAccountingStatement({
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

test('standard CSV and XLSX normalize to the same canonical transaction values', async () => {
  const rows: unknown[][] = [
    ['日期', '銀行別', '主分類', '子分類', '說明', '成員', '金額', '類型'],
    ['2025/10/03', '玉山銀行', '收入', '薪資', '薪資轉帳', '家用', 50_000, '收入'],
    ['2025/10/04', '現金', '生活費用', '餐飲', '午餐, 家庭', '家用', -250, '支出'],
  ];
  const csv = await parseAccountingStatement({
    fileName: 'standard.csv',
    bytes: bytes(rows.map(row => row.map(value => {
      const text = String(value);
      return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    }).join(',')).join('\n')),
  });
  const workbook = await parseAccountingStatement({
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

test('falls back to the first XLSX worksheet only when Transactions is absent', async () => {
  const result = await parseAccountingStatement({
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

test('does not allow a malicious threaded comment reference to pollute Object.prototype', async () => {
  const pollutionSentinelKey = 'c';
  const originalPollutionSentinel = Object.getOwnPropertyDescriptor(Object.prototype, pollutionSentinelKey);

  try {
    if (originalPollutionSentinel !== undefined) {
      delete (Object.prototype as Record<string, unknown>)[pollutionSentinelKey];
    }
    XLSX.read(await prototypePollutionWorkbook(), {
      type: 'buffer',
      cellHTML: false,
      cellFormula: false,
    });
    assert.equal(Object.getOwnPropertyDescriptor(Object.prototype, pollutionSentinelKey), undefined);
    assert.equal(({} as Record<string, unknown>)[pollutionSentinelKey], undefined);
  } finally {
    if (originalPollutionSentinel === undefined) {
      delete (Object.prototype as Record<string, unknown>)[pollutionSentinelKey];
    } else {
      Object.defineProperty(Object.prototype, pollutionSentinelKey, originalPollutionSentinel);
    }
  }
});

test('keeps adversarial XML comment parsing bounded', { timeout: 5000 }, async () => {
  const workbook = XLSX.read(await unclosedXmlCommentWorkbook(), {
    type: 'buffer',
    cellHTML: false,
    cellFormula: false,
  });
  assert.deepEqual(workbook.SheetNames, ['Sheet1']);
});

test('rejects unsafe statement shapes without accepted rows or destination control', async () => {
  const malformedCsv = await parseAccountingStatement({
    fileName: 'broken.csv',
    bytes: bytes('交易日期,摘要,提款,存款\n114/10/03,"unclosed,250,,'),
  });
  const unsupported = await parseAccountingStatement({
    fileName: 'statement.pdf',
    bytes: bytes('not parsed'),
  });
  const missingHeaders = await parseAccountingStatement({
    fileName: 'missing.csv',
    bytes: bytes('date,amount\n2025/10/03,10'),
  });
  const invalidType = await parseAccountingStatement({
    fileName: 'invalid-type.csv',
    bytes: bytes(
      '日期,銀行別,主分類,子分類,說明,成員,金額,類型\n'
      + '2025/10/03,現金,其他,,safe,家用,10,transfer',
    ),
  });
  const corruptXlsx = await parseAccountingStatement({
    fileName: 'corrupt.xlsx',
    bytes: bytes('not an xlsx workbook'),
  });
  const noTransactionSheet = await parseAccountingStatement({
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

test('does not map a household column from a statement into canonical row fields', async () => {
  const result = await parseAccountingStatement({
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
    reconciliation: {
      accountId: 'synthetic-statement-account', currency: 'TWD',
      periodStart: '2025-10-01', periodEnd: '2025-10-31', openingBalance: 0, closingBalance: 750,
    },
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
    reconciliation: {
      accountId: 'synthetic-account-a', currency: 'TWD',
      periodStart: '2025-10-01', periodEnd: '2025-10-31',
      openingBalance: 0, closingBalance: 750,
    },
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
    reconciliation: {
      accountId: 'synthetic-account-a', currency: 'TWD',
      periodStart: '2025-10-01', periodEnd: '2025-10-31',
      openingBalance: 0, closingBalance: 750,
    },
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
    currency: 'TWD',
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

test('password-protected PDF statement preview UI and API workflow: locked -> wrong password -> correct password -> commit, zero ephemeral residual', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const context = createSessionWorkflowContext({ repository });
  const actor = syntheticActor('pdf-pw-household', 'pdf-pw-subject');
  const server = createOutcomeLabServer({
    port: 0,
    accountingUserSurface: createAccountingUserSurface({
      workflow: context.workflow,
      resolveTrustedContext: trustedResolverFor(actor),
    }),
  });
  await server.start();

  const secretPass = 'synthetic-secret-pass-42';
  const pdfBytes = syntheticEncryptedPdf([
    '交易日期|摘要|提款|存款|轉入帳戶/備註',
    '114/10/03|Encrypted lunch|280||Synthetic encrypted meal',
    '114/10/04|Encrypted salary||3200|Synthetic encrypted payroll',
  ], secretPass);
  const base64Content = Buffer.from(pdfBytes).toString('base64');

  try {
    const page = await (await fetch(`${server.baseUrl}/accounting`)).text();
    assert.match(page, /data-testid="accounting-statement-password-group"/);
    assert.match(page, /data-testid="accounting-statement-password"/);

    // 1. Initial preview attempt with locked PDF and no password -> zero-write, password_protected_pdf
    const lockedResponse = await postJson(`${server.baseUrl}`, '/accounting/statement/preview', {
      fileName: 'statement-locked.pdf',
      contentBase64: base64Content,
    });
    const lockedBody = await lockedResponse.json() as {
      ok: boolean;
      data: {
        previewSessionId: string;
        format: string;
        acceptedRowCount: number;
        rejections: Array<{ code: string; reason: string }>;
        errorCount: number;
      };
    };
    assert.equal(lockedResponse.status, 200);
    assert.equal(lockedBody.ok, true);
    assert.equal(lockedBody.data.acceptedRowCount, 0);
    assert.equal(lockedBody.data.rejections[0]?.code, 'password_protected_pdf');
    assert.equal(repository.transactionCalls, 0);

    // 2. Preview attempt with wrong password -> zero-write, incorrect_pdf_password, no password leaked
    const wrongResponse = await postJson(`${server.baseUrl}`, '/accounting/statement/preview', {
      fileName: 'statement-locked.pdf',
      contentBase64: base64Content,
      password: 'wrong-attempted-password',
    });
    const wrongBody = await wrongResponse.json() as {
      ok: boolean;
      data: {
        previewSessionId: string;
        format: string;
        acceptedRowCount: number;
        rejections: Array<{ code: string; reason: string }>;
        errorCount: number;
      };
    };
    assert.equal(wrongResponse.status, 200);
    assert.equal(wrongBody.ok, true);
    assert.equal(wrongBody.data.acceptedRowCount, 0);
    assert.equal(wrongBody.data.rejections[0]?.code, 'incorrect_pdf_password');
    assert.equal(wrongBody.data.rejections[0]?.reason, 'Incorrect PDF password.');
    assert.doesNotMatch(JSON.stringify(wrongBody), /wrong-attempted-password/);
    assert.equal(repository.transactionCalls, 0);

    // 3. Preview attempt with correct password -> zero-write, successfully prepared preview session
    const correctResponse = await postJson(`${server.baseUrl}`, '/accounting/statement/preview', {
      fileName: 'statement-locked.pdf',
      contentBase64: base64Content,
      password: secretPass,
    reconciliation: {
      accountId: 'synthetic-account-a', currency: 'TWD',
      periodStart: '2025-10-01', periodEnd: '2025-10-31',
      openingBalance: 0, closingBalance: 2920,
    },
    });
    const correctBody = await correctResponse.json() as {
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
    assert.equal(correctResponse.status, 200);
    assert.equal(correctBody.ok, true);
    assert.equal(correctBody.data.format, 'pdf');
    assert.equal(correctBody.data.acceptedRowCount, 2);
    assert.equal(correctBody.data.rejectedRowCount, 0);
    assert.equal(correctBody.data.errorCount, 0);
    assert.equal(correctBody.data.rows[0]?.description, 'Encrypted lunch - Synthetic encrypted meal');
    assert.equal(repository.transactionCalls, 0);

    // Ensure secret password is never in the preview response
    assert.doesNotMatch(JSON.stringify(correctBody), new RegExp(secretPass));

    // 4. Commit preview through canonical path -> persisted in ledger
    const commitResponse = await postJson(`${server.baseUrl}`, '/accounting/statement/commit', {
      previewSessionId: correctBody.data.previewSessionId,
      currency: 'TWD',
    });
    const commitBody = await commitResponse.json() as {
      ok: boolean;
      data: { status: string; committedTransactionCount: number; committedBalanceCount: number };
    };
    assert.equal(commitResponse.status, 200);
    assert.equal(commitBody.ok, true);
    assert.equal(commitBody.data.status, 'committed');
    assert.equal(commitBody.data.committedTransactionCount, 2);
    assert.equal(repository.transactionCalls, 1);
    assert.equal(repository.listActiveTransactions(actor.householdId).length, 2);

    // Verify after-commit ledger view
    const afterCommit = await (await fetch(`${server.baseUrl}/accounting?statementImported=1`)).text();
    assert.match(afterCommit, /data-testid="accounting-statement-import-success"/);
    assert.match(afterCommit, /data-testid="accounting-transaction-count">2/);
    assert.doesNotMatch(afterCommit, new RegExp(secretPass));
  } finally {
    await server.stop();
  }
});

test('password-protected PDF with balances recovers balance snapshots faithfully', async () => {
  const repository = new ObservedAccountingMigrationRepository();
  const context = createSessionWorkflowContext({ repository });
  const actor = syntheticActor('pdf-pw-bal-household', 'pdf-pw-bal-subject');
  const secretPass = 'synthetic-balance-secret-99';

  const pdfBytes = syntheticEncryptedPdf([
    '資料日期:2025/10/31',
    '臺幣活存 0325000***001 TWD 8,900.00',
    '外幣活存 0325000***002 USD 350.00',
    '交易日期|摘要|提款|存款|轉入帳戶/備註',
    '114/10/03|Encrypted lunch|280||Synthetic encrypted meal',
  ], secretPass);

  const preview = await context.workflow.startStatementPreview(actor, {
    fileName: 'statement-balances-locked.pdf',
    bytes: pdfBytes,
    password: secretPass,
  });

  assert.equal(preview.status, 'success');
  if (preview.status !== 'success') return;
  assert.equal(preview.value.acceptedRowCount, 1);
  assert.equal(preview.value.acceptedBalanceCount, 2);
  assert.equal(preview.value.rejectedBalanceCount, 0);
  assert.equal(preview.value.balanceStatus, 'recovered');

  const plan = await context.workflow.prepareStatementPlan(actor, preview.value.previewSessionId, 'TWD');
  assert.equal(plan.status, 'success');
  if (plan.status !== 'success' || !plan.value.ready) return;

  const commit = await context.workflow.commitStatementPlan(actor, plan.value.planSessionId);
  assert.equal(commit.status, 'success');
  if (commit.status !== 'success') return;
  assert.equal(commit.value.committedTransactionCount, 1);
  assert.equal(commit.value.committedBalanceCount, 2);

  assert.equal(repository.listActiveTransactions(actor.householdId).length, 1);
  assert.equal(repository.listActiveBalances(actor.householdId).length, 2);
});
