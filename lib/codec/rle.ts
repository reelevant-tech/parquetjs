// For questions about RLE encoding, see the spec:
//
// https://github.com/apache/parquet-format/blob/master/Encodings.md

import varint from 'varint';
import { Cursor } from './types';

function encodeRunBitpacked(values: number[], opts: { bitWidth: number }) {
  for (let i = 0; i < values.length % 8; i++) {
    values.push(0);
  }

  const buf = Buffer.alloc(Math.ceil(opts.bitWidth * (values.length / 8)));
  for (let b = 0; b < opts.bitWidth * values.length; ++b) {
    const value = values[Math.floor(b / opts.bitWidth)];
    const bitIndex = b % opts.bitWidth;
    const hasBit =
      bitIndex < 32 ? (value & (1 << bitIndex)) !== 0 : Math.floor(value / 2 ** bitIndex) % 2 !== 0;
    if (hasBit) {
      buf[Math.floor(b / 8)] |= 1 << b % 8;
    }
  }

  return Buffer.concat([Buffer.from(varint.encode(((values.length / 8) << 1) | 1)), buf]);
}

function encodeRunRepeated(value: number, count: number, opts: { bitWidth: number }) {
  const buf = Buffer.alloc(Math.ceil(opts.bitWidth / 8));
  let remainingValue = value;

  // This is encoded LSB to MSB, so we pick off the least
  // significant byte and shift to get the next one.
  for (let i = 0; i < buf.length; ++i) {
    buf.writeUInt8(remainingValue % 256, i);
    remainingValue = Math.floor(remainingValue / 256);
  }

  return Buffer.concat([Buffer.from(varint.encode(count << 1)), buf]);
}

function unknownToParsedInt(value: string | number) {
  if (typeof value === 'string') {
    return parseInt(value, 10);
  } else {
    return value;
  }
}

export const encodeValues = function (
  type: string,
  values: number[],
  opts: { bitWidth: number; disableEnvelope?: boolean }
) {
  if (!('bitWidth' in opts)) {
    throw new Error('bitWidth is required');
  }

  switch (type) {
    case 'BOOLEAN':
    case 'INT32':
    case 'INT64':
      values = values.map((x) => unknownToParsedInt(x));
      break;

    default:
      throw new Error('unsupported type: ' + type);
  }

  let buf = Buffer.alloc(0);
  let run = [];
  let repeats = 0;

  for (let i = 0; i < values.length; i++) {
    // If we are at the beginning of a run and the next value is same we start
    // collecting repeated values
    if (repeats === 0 && run.length % 8 === 0 && values[i] === values[i + 1]) {
      // If we have any data in runs we need to encode them
      if (run.length) {
        buf = Buffer.concat([buf, encodeRunBitpacked(run, opts)]);
        run = [];
      }
      repeats = 1;
    } else if (repeats > 0 && values[i] === values[i - 1]) {
      repeats += 1;
    } else {
      // If values changes we need to post any previous repeated values
      if (repeats) {
        buf = Buffer.concat([buf, encodeRunRepeated(values[i - 1], repeats, opts)]);
        repeats = 0;
      }
      run.push(values[i]);
    }
  }

  if (repeats) {
    buf = Buffer.concat([buf, encodeRunRepeated(values[values.length - 1], repeats, opts)]);
  } else if (run.length) {
    buf = Buffer.concat([buf, encodeRunBitpacked(run, opts)]);
  }

  if (opts.disableEnvelope) {
    return buf;
  }

  const envelope = Buffer.alloc(buf.length + 4);
  envelope.writeUInt32LE(buf.length);
  buf.copy(envelope, 4);

  return envelope;
};

function remainingBytes(cursor: Cursor) {
  return cursor.buffer.length - cursor.offset;
}

function assertValidBitWidth(bitWidth: number) {
  if (!Number.isInteger(bitWidth) || bitWidth < 0 || bitWidth > 64) {
    throw new Error('invalid RLE bit width');
  }
}

function decodeRunBitpacked(cursor: Cursor, count: number, opts: { bitWidth: number }, outputCount = count) {
  if (!Number.isSafeInteger(count) || count < 0 || count % 8 !== 0) {
    throw new Error('invalid bit-packed run length');
  }

  outputCount = Math.min(count, outputCount);
  const paddedOutputCount = Math.ceil(outputCount / 8) * 8;
  const fullByteCount = opts.bitWidth * (count / 8);
  const requiredByteCount = Math.ceil((opts.bitWidth * outputCount) / 8);
  const bytesRemaining = remainingBytes(cursor);

  let byteCount;
  if (Number.isSafeInteger(fullByteCount) && fullByteCount <= bytesRemaining) {
    byteCount = fullByteCount;
  } else if (count <= paddedOutputCount && requiredByteCount <= bytesRemaining) {
    // Some writers omit the zero-valued padding bits at the end of a page.
    byteCount = requiredByteCount;
  } else {
    throw new Error('truncated bit-packed run');
  }

  const values = new Array(outputCount).fill(0);
  for (let b = 0; b < opts.bitWidth * outputCount; ++b) {
    if (cursor.buffer[cursor.offset + Math.floor(b / 8)] & (1 << b % 8)) {
      values[Math.floor(b / opts.bitWidth)] += 2 ** (b % opts.bitWidth);
    }
  }

  cursor.offset += byteCount;
  return values;
}

function decodeRunRepeated(cursor: Cursor, count: number, opts: { bitWidth: number }, outputCount = count) {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('invalid repeated run length');
  }

  const bytesNeededForFixedBitWidth = Math.ceil(opts.bitWidth / 8);
  if (bytesNeededForFixedBitWidth > remainingBytes(cursor)) {
    throw new Error('truncated repeated run');
  }

  let value = 0;
  for (let i = 0; i < bytesNeededForFixedBitWidth; ++i) {
    const byte = cursor.buffer[cursor.offset];
    // Bytes are stored LSB to MSB, so we need to shift
    // each new byte appropriately.
    value += byte * 2 ** (i * 8);
    cursor.offset += 1;
  }

  return new Array(Math.min(count, outputCount)).fill(value);
}

export const decodeValues = function (
  _: string,
  cursor: Cursor,
  count: number,
  opts: { bitWidth: number; disableEnvelope?: boolean }
) {
  if (!('bitWidth' in opts)) {
    throw new Error('bitWidth is required');
  }
  assertValidBitWidth(opts.bitWidth);

  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('invalid RLE value count');
  }

  if (!opts.disableEnvelope) {
    if (remainingBytes(cursor) < 4) {
      throw new Error('truncated RLE envelope');
    }
    cursor.offset += 4;
  }

  const values = [];
  let res;

  while (values.length < count) {
    if (remainingBytes(cursor) === 0) {
      throw new Error('truncated RLE encoding');
    }

    const header = varint.decode(cursor.buffer, cursor.offset);
    if (!Number.isSafeInteger(header) || header < 0) {
      throw new Error('invalid RLE run header');
    }
    cursor.offset += varint.encodingLength(header);

    const outputCount = count - values.length;
    const bitpacked = header % 2 === 1;
    const runLength = (header - (bitpacked ? 1 : 0)) / 2;
    if (bitpacked) {
      res = decodeRunBitpacked(cursor, runLength * 8, opts, outputCount);
    } else {
      res = decodeRunRepeated(cursor, runLength, opts, outputCount);
    }

    for (let i = 0; i < res.length; i++) {
      values.push(res[i]);
    }
  }

  if (values.length !== count) {
    throw new Error('invalid RLE encoding');
  }

  return values;
};
