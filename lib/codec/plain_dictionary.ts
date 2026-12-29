import * as rle from './rle';
import { Cursor, Options } from './types';

export const decodeValues = function (type: string, cursor: Cursor, count: number, opts: Options) {
  if (cursor.offset >= cursor.buffer.length) {
    throw new Error('truncated dictionary bit width');
  }
  const bitWidth = cursor.buffer.readUInt8(cursor.offset);
  if (bitWidth > 32) {
    throw new Error('invalid dictionary bit width');
  }
  cursor.offset += 1;
  return rle.decodeValues(
    type,
    cursor,
    count,
    Object.assign({}, opts, { disableEnvelope: true, bitWidth, unsigned: true })
  );
};

export const encodeValues = function () {
  throw new Error('PLAIN_DICTIONARY encoding not supported');
};
