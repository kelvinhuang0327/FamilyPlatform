import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';
import type { HousekeepingOcrCandidate } from '../../src/housekeeping/ocr.js';

export const SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME = 'image/png' as const;
export const SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME =
  'synthetic-housekeeping-ocr.png';

export const EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE = {
  housekeeperName: 'SYNTHETIC TEST STAFF',
  date: '2099-01-02',
  rooms: [{
    no: '1',
    roomNumber: 'DEMO-101',
    disinfectionTime: '08:00',
    entryTime: '08:10',
    exitTime: '08:40',
    pillowcase: 2,
    bedSheet: 1,
    duvetCover: 1,
    largeTowel: 2,
    mediumTowel: 2,
    footCloth: 1,
    blanket: 0,
    audited: false,
    cleaningType: 'checkout',
    hasReservationMark: false,
    colorIndicator: 'normal',
  }],
  dailySummary: {
    checkout: 1,
    stay: 0,
    simple_stay: 0,
    maintenance: 0,
    roomChange: 0,
    deepClean: 0,
    beddingChange: 0,
    publicClean: 0,
    notes: 'DEMO TEST SYNTHETIC',
  },
} as const satisfies HousekeepingOcrCandidate;

export const SYNTHETIC_HOUSEKEEPING_OCR_VISIBLE_TEXT = [
  'SYNTHETIC HOUSEKEEPING OCR',
  'DEMO TEST - NOT REAL DATA',
  `HOUSEKEEPER: ${EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE.housekeeperName}`,
  `DATE: ${EXPECTED_SYNTHETIC_HOUSEKEEPING_OCR_CANDIDATE.date}`,
  'ROW NO: 1 ROOM: DEMO-101',
  'CLEANING TYPE: CHECKOUT',
  'DISINFECTION: 08:00',
  'ENTRY: 08:10 EXIT: 08:40',
  'PILLOWCASE: 2 BED SHEET: 1',
  'DUVET COVER: 1 LARGE TOWEL: 2',
  'MEDIUM TOWEL: 2 FOOT CLOTH: 1',
  'BLANKET: 0',
  'AUDITED: FALSE RESERVATION: FALSE',
  'COLOR INDICATOR: NORMAL',
  'SUMMARY CHECKOUT: 1 STAY: 0',
  'SIMPLE STAY: 0 MAINTENANCE: 0',
  'ROOM CHANGE: 0 DEEP CLEAN: 0',
  'BEDDING CHANGE: 0 PUBLIC CLEAN: 0',
  'NOTES: DEMO TEST SYNTHETIC',
] as const;

const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '11001', '10101', '10011', '10011', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WIDTH = 760;
const HEIGHT = 540;

const uint32 = (value: number): Buffer => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0);
  return buffer;
};

const crc32 = (value: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of value) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const pngChunk = (type: string, data: Uint8Array): Buffer => {
  const typeBytes = Buffer.from(type, 'ascii');
  const payload = Buffer.from(data);
  return Buffer.concat([
    uint32(payload.byteLength),
    typeBytes,
    payload,
    uint32(crc32(Buffer.concat([typeBytes, payload]))),
  ]);
};

const setPixel = (pixels: Uint8Array, x: number, y: number, value: number): void => {
  if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
  pixels[y * WIDTH + x] = value;
};

const fillRectangle = (
  pixels: Uint8Array,
  x: number,
  y: number,
  width: number,
  height: number,
  value: number,
): void => {
  for (let row = y; row < y + height; row += 1) {
    for (let column = x; column < x + width; column += 1) {
      setPixel(pixels, column, row, value);
    }
  }
};

const drawText = (
  pixels: Uint8Array,
  text: string,
  x: number,
  y: number,
  scale: number,
  value: number,
): void => {
  let cursor = x;
  for (const character of text) {
    const glyph = GLYPHS[character];
    if (glyph === undefined) throw new Error(`Synthetic fixture glyph is missing: ${character}`);
    for (let row = 0; row < glyph.length; row += 1) {
      const bits = glyph[row];
      if (bits === undefined) continue;
      for (let column = 0; column < bits.length; column += 1) {
        if (bits[column] !== '1') continue;
        fillRectangle(
          pixels,
          cursor + column * scale,
          y + row * scale,
          scale,
          scale,
          value,
        );
      }
    }
    cursor += 6 * scale;
  }
  if (cursor > WIDTH - 20) throw new Error(`Synthetic fixture line is too wide: ${text}`);
};

export function createSyntheticHousekeepingOcrPng(): Buffer {
  const pixels = new Uint8Array(WIDTH * HEIGHT).fill(246);
  fillRectangle(pixels, 16, 16, WIDTH - 32, HEIGHT - 32, 255);
  fillRectangle(pixels, 16, 16, WIDTH - 32, 68, 24);
  drawText(pixels, SYNTHETIC_HOUSEKEEPING_OCR_VISIBLE_TEXT[0], 40, 30, 3, 255);
  drawText(pixels, SYNTHETIC_HOUSEKEEPING_OCR_VISIBLE_TEXT[1], 40, 62, 2, 255);

  SYNTHETIC_HOUSEKEEPING_OCR_VISIBLE_TEXT.slice(2).forEach((line, index) => {
    drawText(pixels, line, 40, 104 + index * 23, 2, 18);
  });

  const scanlines = Buffer.alloc((WIDTH + 1) * HEIGHT);
  for (let row = 0; row < HEIGHT; row += 1) {
    const scanlineOffset = row * (WIDTH + 1);
    scanlines[scanlineOffset] = 0;
    scanlines.set(pixels.subarray(row * WIDTH, (row + 1) * WIDTH), scanlineOffset + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from(
      `Description\0${SYNTHETIC_HOUSEKEEPING_OCR_VISIBLE_TEXT.join(' | ')}`,
      'latin1',
    )),
    pngChunk('IDAT', deflateSync(scanlines, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface PngCanonicalPayload {
  readonly signature: Buffer;
  readonly ihdr: Buffer;
  readonly decompressedScanlines: Buffer;
  readonly chunkTypes: readonly string[];
}

export function inspectPngCanonicalPayload(buffer: Buffer): PngCanonicalPayload {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength < 8) {
    throw new Error('Invalid PNG: buffer is too short for PNG signature.');
  }

  const signature = buffer.subarray(0, 8);
  if (!signature.equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature.');
  }

  let offset = 8;
  let ihdr: Buffer | undefined = undefined;
  const idatChunks: Buffer[] = [];
  const chunkTypes: string[] = [];
  let reachedTerminalIend = false;

  while (offset < buffer.byteLength) {
    if (reachedTerminalIend) {
      throw new Error('Invalid PNG: extra data found after terminal IEND chunk.');
    }

    if (offset + 8 > buffer.byteLength) {
      throw new Error('Invalid PNG: truncated chunk header.');
    }

    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const crcEnd = dataEnd + 4;

    if (crcEnd > buffer.byteLength || length > 0x7fffffff) {
      throw new Error(`Invalid PNG: chunk ${type} extends beyond buffer bounds.`);
    }

    const chunkData = buffer.subarray(dataStart, dataEnd);
    chunkTypes.push(type);

    if (type === 'IHDR') {
      if (ihdr !== undefined) {
        throw new Error('Invalid PNG: duplicate IHDR chunk.');
      }
      if (chunkTypes.length !== 1) {
        throw new Error('Invalid PNG: IHDR must be the first chunk.');
      }
      if (length !== 13) {
        throw new Error('Invalid PNG: IHDR chunk must be 13 bytes.');
      }
      ihdr = Buffer.from(chunkData);
    } else if (type === 'IDAT') {
      if (ihdr === undefined) {
        throw new Error('Invalid PNG: IDAT chunk appeared before IHDR.');
      }
      idatChunks.push(Buffer.from(chunkData));
    } else if (type === 'IEND') {
      if (ihdr === undefined) {
        throw new Error('Invalid PNG: IEND chunk appeared before IHDR.');
      }
      if (idatChunks.length === 0) {
        throw new Error('Invalid PNG: IEND chunk appeared before any IDAT chunk.');
      }
      if (length !== 0) {
        throw new Error('Invalid PNG: IEND chunk must have 0 length.');
      }
      reachedTerminalIend = true;
    }

    offset = crcEnd;
  }

  if (!reachedTerminalIend) {
    throw new Error('Invalid PNG: missing terminal IEND chunk.');
  }

  if (ihdr === undefined) {
    throw new Error('Invalid PNG: missing IHDR chunk.');
  }

  if (idatChunks.length === 0) {
    throw new Error('Invalid PNG: missing IDAT chunk.');
  }

  const concatenatedIdat = Buffer.concat(idatChunks);
  let decompressedScanlines: Buffer;
  try {
    decompressedScanlines = inflateSync(concatenatedIdat);
  } catch (error) {
    throw new Error(
      `Invalid PNG: failed to inflate IDAT payload: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return {
    signature: Buffer.from(signature),
    ihdr,
    decompressedScanlines,
    chunkTypes,
  };
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined
  && pathToFileURL(path.resolve(invokedPath)).href === import.meta.url) {
  fs.writeFileSync(
    new URL(`./${SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_FILENAME}`, import.meta.url),
    createSyntheticHousekeepingOcrPng(),
  );
}
