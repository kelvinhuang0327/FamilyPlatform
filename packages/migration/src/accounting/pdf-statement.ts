import { inflateSync } from 'node:zlib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

export type AccountingPdfIssueCode =
  | 'malformed_pdf'
  | 'unsupported_pdf_content'
  | 'password_protected_pdf'
  | 'incorrect_pdf_password';

export interface AccountingPdfTextResult {
  readonly text?: string;
  readonly issue?: {
    readonly code: AccountingPdfIssueCode;
    readonly reason: string;
  };
}

const MAX_PDF_STREAMS = 128;
const MAX_EXTRACTED_TEXT_LENGTH = 1_000_000;

type PdfToken =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'array'; readonly values: readonly string[] }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'word'; readonly value: string };

const isWhitespace = (character: string | undefined): boolean =>
  character === ' ' || character === '\t' || character === '\r' || character === '\n' || character === '\0' || character === '\f';

const decodeTextBytes = (bytes: Uint8Array): string => {
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    let result = '';
    for (let index = 2; index + 1 < bytes.length; index += 2) {
      result += String.fromCharCode((bytes[index]! << 8) | bytes[index + 1]!);
    }
    return result;
  }

  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    let result = '';
    for (let index = 2; index + 1 < bytes.length; index += 2) {
      result += String.fromCharCode(bytes[index]! | (bytes[index + 1]! << 8));
    }
    return result;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('latin1');
  }
};

const readLiteralString = (
  source: string,
  startIndex: number,
): { readonly token: PdfToken; readonly nextIndex: number } => {
  const bytes: number[] = [];
  let depth = 1;
  let index = startIndex + 1;

  while (index < source.length && depth > 0) {
    const character = source[index]!;
    if (character === '\\') {
      index += 1;
      const escaped = source[index];
      if (escaped === undefined) break;
      const escapes: Record<string, number> = {
        b: 0x08,
        f: 0x0C,
        n: 0x0A,
        r: 0x0D,
        t: 0x09,
        '(': 0x28,
        ')': 0x29,
        '\\': 0x5C,
      };
      const escapedValue = escapes[escaped];
      if (escapedValue !== undefined) {
        bytes.push(escapedValue);
        index += 1;
        continue;
      }
      if (escaped === '\r' || escaped === '\n') {
        if (escaped === '\r' && source[index + 1] === '\n') index += 1;
        index += 1;
        continue;
      }
      if (/^[0-7]$/.test(escaped)) {
        let octal = escaped;
        index += 1;
        while (octal.length < 3 && /^[0-7]$/.test(source[index] ?? '')) {
          octal += source[index]!;
          index += 1;
        }
        bytes.push(Number.parseInt(octal, 8));
        continue;
      }
      bytes.push(escaped.charCodeAt(0));
      index += 1;
      continue;
    }

    if (character === '(') {
      depth += 1;
      bytes.push(character.charCodeAt(0));
      index += 1;
      continue;
    }
    if (character === ')') {
      depth -= 1;
      index += 1;
      continue;
    }
    bytes.push(character.charCodeAt(0));
    index += 1;
  }

  return {
    token: { kind: 'text', value: decodeTextBytes(Uint8Array.from(bytes)) },
    nextIndex: index,
  };
};

const readHexString = (
  source: string,
  startIndex: number,
): { readonly token: PdfToken; readonly nextIndex: number } => {
  const hex: string[] = [];
  let index = startIndex + 1;
  while (index < source.length && source[index] !== '>') {
    const character = source[index]!;
    if (/^[0-9A-Fa-f]$/.test(character)) hex.push(character);
    index += 1;
  }
  if (hex.length % 2 === 1) hex.push('0');
  const bytes = new Uint8Array(hex.length / 2);
  for (let byteIndex = 0; byteIndex < bytes.length; byteIndex += 1) {
    bytes[byteIndex] = Number.parseInt(`${hex[byteIndex * 2]}${hex[byteIndex * 2 + 1]}`, 16);
  }
  return {
    token: { kind: 'text', value: decodeTextBytes(bytes) },
    nextIndex: index + (source[index] === '>' ? 1 : 0),
  };
};

const skipWhitespaceAndComments = (source: string, startIndex: number): number => {
  let index = startIndex;
  while (index < source.length) {
    if (isWhitespace(source[index])) {
      index += 1;
      continue;
    }
    if (source[index] === '%') {
      while (index < source.length && source[index] !== '\n' && source[index] !== '\r') index += 1;
      continue;
    }
    break;
  }
  return index;
};

const readPdfToken = (
  source: string,
  startIndex: number,
): { readonly token: PdfToken; readonly nextIndex: number } | undefined => {
  const index = skipWhitespaceAndComments(source, startIndex);
  if (index >= source.length) return undefined;

  if (source[index] === '(') return readLiteralString(source, index);
  if (source[index] === '<' && source[index + 1] !== '<') return readHexString(source, index);
  if (source[index] === '[') {
    const values: string[] = [];
    let nextIndex = index + 1;
    while (nextIndex < source.length) {
      nextIndex = skipWhitespaceAndComments(source, nextIndex);
      if (source[nextIndex] === ']') {
        return { token: { kind: 'array', values }, nextIndex: nextIndex + 1 };
      }
      const nested = readPdfToken(source, nextIndex);
      if (nested === undefined) break;
      if (nested.token.kind === 'text') values.push(nested.token.value);
      if (nested.token.kind === 'array') values.push(...nested.token.values);
      nextIndex = nested.nextIndex;
    }
    return { token: { kind: 'array', values }, nextIndex };
  }

  if (source[index] === '/') {
    let nextIndex = index + 1;
    while (nextIndex < source.length
      && !isWhitespace(source[nextIndex])
      && !'[]()<>{}/%'.includes(source[nextIndex]!)) {
      nextIndex += 1;
    }
    return {
      token: { kind: 'word', value: source.slice(index, nextIndex) },
      nextIndex,
    };
  }

  if ('[]()<>'.includes(source[index]!)) {
    return { token: { kind: 'word', value: source[index]! }, nextIndex: index + 1 };
  }

  const delimiters = new Set(['[', ']', '(', ')', '<', '>', '{', '}', '/', '%']);
  let nextIndex = index;
  while (nextIndex < source.length
    && !isWhitespace(source[nextIndex])
    && !delimiters.has(source[nextIndex]!)) {
    nextIndex += 1;
  }
  const value = source.slice(index, nextIndex);
  const number = Number(value);
  return Number.isFinite(number)
    ? { token: { kind: 'number', value: number }, nextIndex }
    : { token: { kind: 'word', value }, nextIndex };
};

const extractTextOperators = (source: string): string => {
  const operands: PdfToken[] = [];
  let output = '';
  let currentX: number | undefined;
  let currentY: number | undefined;

  const newLine = (): void => {
    output = output.replace(/[ \t]+$/g, '');
    if (output.length > 0 && !output.endsWith('\n')) output += '\n';
  };

  const appendText = (value: string): void => {
    const normalized = value.replace(/[\u0000\r\n]+/g, ' ');
    if (normalized.trim() !== '') output += normalized;
  };

  const moveText = (x: number, y: number, absolute: boolean): void => {
    const nextX = absolute ? x : (currentX ?? 0) + x;
    const nextY = absolute ? y : (currentY ?? 0) + y;
    if (currentY !== undefined && Math.abs(nextY - currentY) > 0.5) {
      newLine();
    } else if (currentX !== undefined && Math.abs(nextX - currentX) > 0.5 && output !== '' && !/[\s]$/.test(output)) {
      output += ' ';
    }
    currentX = nextX;
    currentY = nextY;
  };

  const lastText = (): string | undefined => {
    const token = [...operands].reverse().find(candidate => candidate.kind === 'text');
    return token?.kind === 'text' ? token.value : undefined;
  };

  const lastArray = (): readonly string[] | undefined => {
    const token = [...operands].reverse().find(candidate => candidate.kind === 'array');
    return token?.kind === 'array' ? token.values : undefined;
  };

  let index = 0;
  while (index < source.length) {
    const parsed = readPdfToken(source, index);
    if (parsed === undefined) break;
    index = parsed.nextIndex;
    const token = parsed.token;
    if (token.kind !== 'word') {
      operands.push(token);
      continue;
    }

    if (token.value === 'BT') {
      operands.length = 0;
      currentX = undefined;
      currentY = undefined;
      continue;
    }
    if (token.value === 'Tj') {
      appendText(lastText() ?? '');
      operands.length = 0;
      continue;
    }
    if (token.value === 'TJ') {
      appendText(lastArray()?.join('') ?? '');
      operands.length = 0;
      continue;
    }
    if (token.value === 'T*') {
      newLine();
      operands.length = 0;
      continue;
    }
    if (token.value === 'Td' || token.value === 'TD') {
      const numbers = operands.filter(candidate => candidate.kind === 'number').map(candidate => candidate.value);
      if (numbers.length >= 2) moveText(numbers[numbers.length - 2]!, numbers[numbers.length - 1]!, false);
      operands.length = 0;
      continue;
    }
    if (token.value === 'Tm') {
      const numbers = operands.filter(candidate => candidate.kind === 'number').map(candidate => candidate.value);
      if (numbers.length >= 6) moveText(numbers[numbers.length - 2]!, numbers[numbers.length - 1]!, true);
      operands.length = 0;
      continue;
    }
    if (token.value === "'") {
      newLine();
      appendText(lastText() ?? '');
      operands.length = 0;
      continue;
    }
    if (token.value === '"') {
      newLine();
      appendText(lastText() ?? '');
      operands.length = 0;
      continue;
    }
    if (token.value === 'ET') {
      newLine();
      operands.length = 0;
      continue;
    }

    operands.length = 0;
  }

  return output.replace(/[ \t]+\n/g, '\n').trim();
};

const extractTextFromPageItems = (items: readonly unknown[]): string => {
  let currentY = -1;
  let line = '';
  const lines: string[] = [];
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue;
    if (!('str' in item) || typeof (item as { str: unknown }).str !== 'string') continue;
    const str = (item as { str: string }).str;
    const hasEOL = 'hasEOL' in item && Boolean((item as { hasEOL: unknown }).hasEOL);
    const transform = 'transform' in item && Array.isArray((item as { transform: unknown }).transform)
      ? (item as { transform: number[] }).transform
      : undefined;
    const y = transform !== undefined && transform.length >= 6 ? Math.round(transform[5] ?? 0) : -1;
    if (currentY !== -1 && y !== -1 && Math.abs(y - currentY) > 2) {
      if (line.trim() !== '') lines.push(line.trim());
      line = '';
    }
    if (y !== -1) currentY = y;
    line += str;
    if (hasEOL) {
      if (line.trim() !== '') lines.push(line.trim());
      line = '';
      currentY = -1;
    }
  }
  if (line.trim() !== '') lines.push(line.trim());
  return lines.join('\n');
};

const pdfIssue = (
  code: AccountingPdfIssueCode,
  reason: string,
): AccountingPdfTextResult => ({ issue: { code, reason } });

export async function extractAccountingPdfText(
  bytes: Uint8Array,
  password?: string,
): Promise<AccountingPdfTextResult> {
  const source = Buffer.from(bytes).toString('latin1');
  if (!source.startsWith('%PDF-')) {
    return pdfIssue('malformed_pdf', 'The uploaded bytes do not have a valid PDF signature.');
  }

  const isEncrypted = source.includes('/Encrypt');
  if (isEncrypted) {
    if (password === undefined || password === '') {
      return pdfIssue('password_protected_pdf', 'This PDF statement is password-protected. Enter the password to preview it.');
    }

    try {
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(bytes),
        password,
        useSystemFonts: true,
        verbosity: 0,
        disableFontFace: true,
        stopAtErrors: true,
      });
      const pdfDoc = await loadingTask.promise;
      const textFragments: string[] = [];
      for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
        const page = await pdfDoc.getPage(pageNum);
        const content = await page.getTextContent();
        const pageText = extractTextFromPageItems(content.items);
        if (pageText !== '') textFragments.push(pageText);
        if (textFragments.join('\n').length > MAX_EXTRACTED_TEXT_LENGTH) {
          return pdfIssue('unsupported_pdf_content', 'The extracted PDF text exceeds the bounded import limit.');
        }
      }

      const text = textFragments.join('\n').trim();
      if (text === '') {
        return pdfIssue('unsupported_pdf_content', 'The PDF contains no supported text content.');
      }
      return { text };
    } catch (error: unknown) {
      if (
        typeof error === 'object'
        && error !== null
        && 'name' in error
        && (error as { name: string }).name === 'PasswordException'
      ) {
        const code = (error as { code?: number }).code;
        if (code === 1) {
          return pdfIssue('password_protected_pdf', 'This PDF statement is password-protected. Enter the password to preview it.');
        }
        return pdfIssue('incorrect_pdf_password', 'Incorrect PDF password.');
      }
      return pdfIssue('malformed_pdf', 'The PDF content could not be read safely.');
    }
  }

  const streamPattern = /(?:^|\r\n|\n|\r)stream(?:\r\n|\n|\r)/g;
  const textFragments: string[] = [];
  let streamCount = 0;
  let sawStream = false;
  let match: RegExpExecArray | null;
  while ((match = streamPattern.exec(source)) !== null) {
    sawStream = true;
    streamCount += 1;
    if (streamCount > MAX_PDF_STREAMS) {
      return pdfIssue('unsupported_pdf_content', 'The PDF contains too many content streams.');
    }

    const streamStart = match.index + match[0].length;
    const streamEnd = source.indexOf('endstream', streamStart);
    if (streamEnd < 0) {
      return pdfIssue('malformed_pdf', 'The PDF content stream is incomplete.');
    }

    const objectStart = source.lastIndexOf('obj', match.index);
    const dictionaryStart = source.lastIndexOf('<<', match.index);
    const dictionary = dictionaryStart > objectStart
      ? source.slice(dictionaryStart, match.index)
      : '';
    let content = Buffer.from(source.slice(streamStart, streamEnd), 'latin1');
    if (dictionary.includes('/FlateDecode')) {
      try {
        content = inflateSync(content);
      } catch {
        continue;
      }
    } else if (dictionary.includes('/Filter')) {
      continue;
    }

    const text = extractTextOperators(content.toString('latin1'));
    if (text !== '') textFragments.push(text);
    if (textFragments.join('\n').length > MAX_EXTRACTED_TEXT_LENGTH) {
      return pdfIssue('unsupported_pdf_content', 'The extracted PDF text exceeds the bounded import limit.');
    }
  }

  const text = textFragments.join('\n').trim();
  if (!sawStream || text === '') {
    return pdfIssue('unsupported_pdf_content', 'The PDF contains no supported text content.');
  }
  return { text };
}
