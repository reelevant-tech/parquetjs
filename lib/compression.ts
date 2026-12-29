// NOTICE: This is the NodeJS implementation.
// The browser implementation is ./browser/compression.ts
import zlib from 'zlib';
import { promisify } from 'util';
import snappy from 'snappyjs';
import varint from 'varint';

const gzipAsync = promisify(zlib.gzip);

type PARQUET_COMPRESSION_METHODS = Record<
  string,
  {
    deflate: (value: any) => Buffer | Promise<Buffer>;
    inflate: (value: any, maxOutputLength?: number) => Buffer | Promise<Buffer>;
  }
>;
// LZO compression is disabled. See: https://github.com/LibertyDSNP/parquetjs/issues/18
export const PARQUET_COMPRESSION_METHODS: PARQUET_COMPRESSION_METHODS = {
  UNCOMPRESSED: {
    deflate: deflate_identity,
    inflate: inflate_identity,
  },
  GZIP: {
    deflate: deflate_gzip,
    inflate: inflate_gzip,
  },
  SNAPPY: {
    deflate: deflate_snappy,
    inflate: inflate_snappy,
  },
  BROTLI: {
    deflate: deflate_brotli,
    inflate: inflate_brotli,
  },
  ZSTD: {
    deflate: deflate_zstd,
    inflate: inflate_zstd,
  },
};

/**
 * Deflate a value using compression method `method`
 */
export async function deflate(method: string, value: unknown): Promise<Buffer> {
  if (!(method in PARQUET_COMPRESSION_METHODS)) {
    throw new Error('invalid compression method: ' + method);
  }

  return PARQUET_COMPRESSION_METHODS[method].deflate(value);
}

function deflate_identity(value: ArrayBuffer | Buffer | Uint8Array) {
  return buffer_from_result(value);
}

function deflate_gzip(value: ArrayBuffer | Buffer | string) {
  return gzipAsync(value);
}

function deflate_snappy(value: ArrayBuffer | Buffer | Uint8Array) {
  const compressedValue = snappy.compress(value);
  return buffer_from_result(compressedValue);
}

async function deflate_brotli(value: Uint8Array) {
  return zlib.brotliCompressSync(value);
}
async function deflate_zstd(value: Uint8Array) {
  return zlib.zstdCompressSync(value);
}

/**
 * Inflate a value using compression method `method`
 */
export async function inflate(method: string, value: unknown, maxOutputLength?: number): Promise<Buffer> {
  if (!(method in PARQUET_COMPRESSION_METHODS)) {
    throw new Error('invalid compression method: ' + method);
  }

  if (maxOutputLength !== undefined && (!Number.isSafeInteger(maxOutputLength) || maxOutputLength < 0)) {
    throw new Error('invalid maximum output length');
  }

  let result;
  try {
    result = await PARQUET_COMPRESSION_METHODS[method].inflate(value, maxOutputLength);
  } catch (error) {
    if (maxOutputLength !== undefined && isMaximumOutputError(error)) {
      throw new Error('decompressed page size exceeds page metadata');
    }
    throw error;
  }
  if (maxOutputLength !== undefined && result.length !== maxOutputLength) {
    throw new Error('decompressed page size does not match page metadata');
  }
  return result;
}

function isMaximumOutputError(error: unknown) {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const zlibError = error as { code?: string; message?: string };
  return zlibError.code === 'ERR_BUFFER_TOO_LARGE' || /Cannot create a Buffer larger than/.test(zlibError.message || '');
}

async function inflate_identity(value: ArrayBuffer | Buffer | Uint8Array): Promise<Buffer> {
  return buffer_from_result(value);
}

async function inflate_gzip(value: Buffer | ArrayBuffer | string, maxOutputLength?: number): Promise<Buffer> {
  const options = maxOutputLength === undefined ? {} : { maxOutputLength: Math.max(maxOutputLength, 1) };
  return new Promise((resolve, reject) => {
    zlib.gunzip(value, options, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function inflate_snappy(value: ArrayBuffer | Buffer | Uint8Array, maxOutputLength?: number) {
  if (maxOutputLength !== undefined) {
    const compressedValue = buffer_from_result(value);
    const uncompressedLength = varint.decode(compressedValue, 0);
    if (!Number.isSafeInteger(uncompressedLength) || uncompressedLength > maxOutputLength) {
      throw new Error('decompressed page size exceeds page metadata');
    }
  }

  const uncompressedValue = snappy.uncompress(value);
  return buffer_from_result(uncompressedValue);
}

async function inflate_brotli(value: Uint8Array, maxOutputLength?: number) {
  const options = maxOutputLength === undefined ? {} : { maxOutputLength: Math.max(maxOutputLength, 1) };
  return zlib.brotliDecompressSync(value, options);
}

async function inflate_zstd(value: Uint8Array, maxOutputLength?: number) {
  const options = maxOutputLength === undefined ? {} : { maxOutputLength: Math.max(maxOutputLength, 1) };
  return zlib.zstdDecompressSync(value, options);
}

function buffer_from_result(result: ArrayBuffer | Buffer | Uint8Array): Buffer {
  if (Buffer.isBuffer(result)) {
    return result;
  } else {
    return Buffer.from(new Uint8Array(result));
  }
}
