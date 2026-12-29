// For questions about RLE encoding, see the spec:
//
// https://github.com/apache/parquet-format/blob/master/Encodings.md

import varint from 'varint';
import { Cursor } from './types';

type RleValue = number | bigint;

interface RleOptions {
  bitWidth: number;
  disableEnvelope?: boolean;
  unsigned?: boolean;
  originalType?: string;
}

function encodeRunBitpacked(values: RleValue[], opts: RleOptions) {
  for (let i = 0; i < values.length % 8; i++) {
    values.push(0);
  }

  const use32BitMath = opts.bitWidth <= 32;
  const encodedValues = values.map((value) => (use32BitMath ? Number(value) : BigInt(value)));
  const buf = Buffer.alloc(Math.ceil(opts.bitWidth * (values.length / 8)));
  for (let b = 0; b < opts.bitWidth * values.length; ++b) {
    const value = encodedValues[Math.floor(b / opts.bitWidth)];
    const bitIndex = b % opts.bitWidth;
    const hasBit = use32BitMath
      ? ((value as number) & (1 << bitIndex)) !== 0
      : (((value as bigint) >> BigInt(bitIndex)) & 1n) === 1n;
    if (hasBit) {
      buf[Math.floor(b / 8)] |= 1 << b % 8;
    }
  }

  return Buffer.concat([Buffer.from(varint.encode(((values.length / 8) << 1) | 1)), buf]);
}

function encodeRunRepeated(value: RleValue, count: number, opts: RleOptions) {
  const buf = Buffer.alloc(Math.ceil(opts.bitWidth / 8));
  let remainingValue = BigInt(value);

  // Bytes are encoded LSB to MSB. BigInt shifts sign-extend negative values,
  // giving their two's-complement low bits.
  for (let i = 0; i < buf.length; ++i) {
    buf.writeUInt8(Number(remainingValue & 0xffn), i);
    remainingValue >>= 8n;
  }

  return Buffer.concat([Buffer.from(varint.encode(count << 1)), buf]);
}

function unknownToParsedInt(value: string | number | bigint): RleValue {
  if (typeof value === 'string') {
    return BigInt(value);
  }
  return value;
}

export const encodeValues = function (
  type: string,
  values: RleValue[],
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
  let run: RleValue[] = [];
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

function signedValue(unsignedValue: bigint, bitWidth: number, signed: boolean) {
  if (!signed || bitWidth === 0) {
    return unsignedValue;
  }

  const signBit = 1n << BigInt(bitWidth - 1);
  if ((unsignedValue & signBit) === 0n) {
    return unsignedValue;
  }
  return unsignedValue - (1n << BigInt(bitWidth));
}

function decodeRunBitpacked(
  cursor: Cursor,
  count: number,
  opts: RleOptions,
  outputCount = count,
  signed = false
) {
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
  const use32BitMath = opts.bitWidth <= 32;
  for (let valueIndex = 0; valueIndex < outputCount; ++valueIndex) {
    let unsignedNumber = 0;
    let unsignedBigInt = 0n;
    for (let bitIndex = 0; bitIndex < opts.bitWidth; ++bitIndex) {
      const bitPosition = valueIndex * opts.bitWidth + bitIndex;
      if (cursor.buffer[cursor.offset + Math.floor(bitPosition / 8)] & (1 << bitPosition % 8)) {
        if (use32BitMath) {
          unsignedNumber += 2 ** bitIndex;
        } else {
          unsignedBigInt |= 1n << BigInt(bitIndex);
        }
      }
    }

    if (use32BitMath) {
      const signBit = 2 ** (opts.bitWidth - 1);
      values[valueIndex] = signed && unsignedNumber >= signBit ? unsignedNumber - 2 ** opts.bitWidth : unsignedNumber;
    } else {
      values[valueIndex] = Number(signedValue(unsignedBigInt, opts.bitWidth, signed));
    }
  }

  cursor.offset += byteCount;
  return values;
}

function decodeRunRepeated(cursor: Cursor, count: number, opts: RleOptions, outputCount = count, signed = false) {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('invalid repeated run length');
  }

  const bytesNeededForFixedBitWidth = Math.ceil(opts.bitWidth / 8);
  if (bytesNeededForFixedBitWidth > remainingBytes(cursor)) {
    throw new Error('truncated repeated run');
  }

  let unsignedValue = 0n;
  for (let i = 0; i < bytesNeededForFixedBitWidth; ++i) {
    unsignedValue |= BigInt(cursor.buffer[cursor.offset]) << BigInt(i * 8);
    cursor.offset += 1;
  }

  const value = Number(signedValue(unsignedValue, opts.bitWidth, signed));
  return new Array(Math.min(count, outputCount)).fill(value);
}

export const decodeValues = function (
  type: string,
  cursor: Cursor,
  count: number,
  opts: RleOptions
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
  const fullWidth = (type === 'INT32' || type === 'INT64') && (opts.bitWidth === 32 || opts.bitWidth === 64);
  const unsignedLogicalType = opts.originalType?.startsWith('UINT_') === true;
  const signed = !opts.unsigned && fullWidth && !unsignedLogicalType;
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
      res = decodeRunBitpacked(cursor, runLength * 8, opts, outputCount, signed);
    } else {
      res = decodeRunRepeated(cursor, runLength, opts, outputCount, signed);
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
