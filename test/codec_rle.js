'use strict';
const chai = require('chai');
const assert = chai.assert;
const parquet_codec_rle = require('../lib/codec/rle');
const parquet_codec_plain_dictionary = require('../lib/codec/plain_dictionary');
const varint = require('varint');

describe('ParquetCodec::RLE', function () {
  it('should encode bitpacked values', function () {
    let buf = parquet_codec_rle.encodeValues('INT32', [0, 1, 2, 3, 4, 5, 6, 7], {
      disableEnvelope: true,
      bitWidth: 3,
    });

    assert.deepEqual(buf, Buffer.from([0x03, 0x88, 0xc6, 0xfa]));
  });

  it('should decode bitpacked values', function () {
    let vals = parquet_codec_rle.decodeValues(
      'INT32',
      {
        buffer: Buffer.from([0x03, 0x88, 0xc6, 0xfa]),
        offset: 0,
      },
      8,
      {
        disableEnvelope: true,
        bitWidth: 3,
      }
    );

    assert.deepEqual(vals, [0, 1, 2, 3, 4, 5, 6, 7]);
  });

  describe('number of values not a multiple of 8', function () {
    it('should encode bitpacked values', function () {
      let buf = parquet_codec_rle.encodeValues('INT32', [0, 1, 2, 3, 4, 5, 6, 7, 6, 5], {
        disableEnvelope: true,
        bitWidth: 3,
      });

      assert.deepEqual(buf, Buffer.from([0x05, 0x88, 0xc6, 0xfa, 0x2e, 0x00, 0x00]));
    });

    it('should decode bitpacked values', function () {
      let vals = parquet_codec_rle.decodeValues(
        'INT32',
        {
          buffer: Buffer.from([0x05, 0x88, 0xc6, 0xfa, 0x2e, 0x00, 0x00]),
          offset: 0,
        },
        10,
        {
          disableEnvelope: true,
          bitWidth: 3,
        }
      );

      assert.deepEqual(vals, [0, 1, 2, 3, 4, 5, 6, 7, 6, 5]);
    });
  });

  it('should encode repeated values', function () {
    let buf = parquet_codec_rle.encodeValues(
      'INT32',
      [1234567, 1234567, 1234567, 1234567, 1234567, 1234567, 1234567, 1234567],
      {
        disableEnvelope: true,
        bitWidth: 21,
      }
    );

    assert.deepEqual(buf, Buffer.from([0x10, 0x87, 0xd6, 0x12]));
  });

  it('should decode repeated values', function () {
    let vals = parquet_codec_rle.decodeValues(
      'INT32',
      {
        buffer: Buffer.from([0x10, 0x87, 0xd6, 0x12]),
        offset: 0,
      },
      8,
      {
        disableEnvelope: true,
        bitWidth: 21,
      }
    );

    assert.deepEqual(vals, [1234567, 1234567, 1234567, 1234567, 1234567, 1234567, 1234567, 1234567]);
  });

  it('should encode mixed runs', function () {
    let buf = parquet_codec_rle.encodeValues(
      'INT32',
      [0, 1, 2, 3, 4, 5, 6, 7, 4, 4, 4, 4, 4, 4, 4, 4, 0, 1, 2, 3, 4, 5, 6, 7],
      {
        disableEnvelope: true,
        bitWidth: 3,
      }
    );

    assert.deepEqual(buf, Buffer.from([0x03, 0x88, 0xc6, 0xfa, 0x10, 0x04, 0x03, 0x88, 0xc6, 0xfa]));
  });

  it('should decode mixed runs', function () {
    let vals = parquet_codec_rle.decodeValues(
      'INT32',
      {
        buffer: Buffer.from([0x03, 0x88, 0xc6, 0xfa, 0x10, 0x04, 0x03, 0x88, 0xc6, 0xfa]),
        offset: 0,
      },
      24,
      {
        disableEnvelope: true,
        bitWidth: 3,
      }
    );

    assert.deepEqual(vals, [0, 1, 2, 3, 4, 5, 6, 7, 4, 4, 4, 4, 4, 4, 4, 4, 0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('should clamp a repeated run larger than the requested count', function () {
    const header = Buffer.from(varint.encode(2_000_000_000));
    const buf = Buffer.concat([header, Buffer.from([1])]);

    const vals = parquet_codec_rle.decodeValues(
      'INT32',
      { buffer: buf, offset: 0 },
      8,
      { disableEnvelope: true, bitWidth: 1 }
    );

    assert.deepEqual(vals, [1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('should reject a bit-packed run whose encoded bytes are missing', function () {
    const header = Buffer.from(varint.encode(1_000_000_001));
    const buf = Buffer.concat([header, Buffer.from([0])]);

    assert.throws(
      () =>
        parquet_codec_rle.decodeValues(
          'INT32',
          { buffer: buf, offset: 0 },
          8,
          { disableEnvelope: true, bitWidth: 1 }
        ),
      /bit-packed run/
    );
  });

  it('should round-trip wide repeated runs written for INT64 columns', function () {
    const input = [1, 1, 1, 1, 1, 1, 1, 1];
    const encoded = parquet_codec_rle.encodeValues('INT64', input.slice(), {
      bitWidth: 64,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT64',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 64 }
    );

    assert.deepEqual(decoded, input);
  });

  it('should round-trip wide bit-packed runs written for INT64 columns', function () {
    const input = [0, 1, 2, 3, 4, 5, 6, 7];
    const encoded = parquet_codec_rle.encodeValues('INT64', input.slice(), {
      bitWidth: 64,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT64',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 64 }
    );

    assert.deepEqual(decoded, input);
  });

  it('should round-trip negative repeated runs in signed 32-bit columns', function () {
    const input = [-2, -2, -2, -2, -2, -2, -2, -2];
    const encoded = parquet_codec_rle.encodeValues('INT32', input.slice(), {
      bitWidth: 32,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT32',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 32 }
    );

    assert.deepEqual(decoded, input);
  });

  it('should round-trip negative bit-packed runs in signed 32-bit columns', function () {
    const input = [-1, -2, -3, -4, -5, -6, -7, -8];
    const encoded = parquet_codec_rle.encodeValues('INT32', input.slice(), {
      bitWidth: 32,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT32',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 32 }
    );

    assert.deepEqual(decoded, input);
  });

  it('should round-trip negative repeated runs in signed 64-bit columns', function () {
    const input = [-2, -2, -2, -2, -2, -2, -2, -2];
    const encoded = parquet_codec_rle.encodeValues('INT64', input.slice(), {
      bitWidth: 64,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT64',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 64 }
    );

    assert.deepEqual(decoded, input);
  });

  it('should round-trip negative INT64 values written with a 32-bit width', function () {
    for (const input of [
      [-2, -2, -2, -2, -2, -2, -2, -2],
      [-1, -2, -3, -4, -5, -6, -7, -8],
    ]) {
      const encoded = parquet_codec_rle.encodeValues('INT64', input.slice(), {
        bitWidth: 32,
        disableEnvelope: true,
      });

      const decoded = parquet_codec_rle.decodeValues(
        'INT64',
        { buffer: encoded, offset: 0 },
        input.length,
        { disableEnvelope: true, bitWidth: 32 }
      );

      assert.deepEqual(decoded, input);
    }
  });

  it('should round-trip unsigned 64-bit repeated runs with the top bit set', function () {
    const input = new Array(8).fill(2 ** 63);
    const encoded = parquet_codec_rle.encodeValues('INT64', input.slice(), {
      bitWidth: 64,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT64',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 64, originalType: 'UINT_64' }
    );

    assert.deepEqual(decoded, input);
  });

  it('should round-trip unsigned 64-bit bit-packed runs with the top bit set', function () {
    const input = Array.from({ length: 8 }, (_, i) => 2 ** 63 + i * 16);
    const encoded = parquet_codec_rle.encodeValues('INT64', input.slice(), {
      bitWidth: 64,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT64',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 64, originalType: 'UINT_64' }
    );

    assert.deepEqual(decoded, input);
  });

  it('should round-trip exactly representable negative 64-bit repeated runs', function () {
    const input = new Array(8).fill(-(2 ** 60));
    const encoded = parquet_codec_rle.encodeValues('INT64', input.slice(), {
      bitWidth: 64,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT64',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 64 }
    );

    assert.deepEqual(decoded, input);
  });

  it('should round-trip exactly representable negative 64-bit bit-packed runs', function () {
    const input = Array.from({ length: 8 }, (_, i) => -(2 ** (60 - i)));
    const encoded = parquet_codec_rle.encodeValues('INT64', input.slice(), {
      bitWidth: 64,
      disableEnvelope: true,
    });

    const decoded = parquet_codec_rle.decodeValues(
      'INT64',
      { buffer: encoded, offset: 0 },
      input.length,
      { disableEnvelope: true, bitWidth: 64 }
    );

    assert.deepEqual(decoded, input);
  });

  it('should reject dictionary bit widths above 32', function () {
    assert.throws(
      () =>
        parquet_codec_plain_dictionary.decodeValues(
          'INT32',
          { buffer: Buffer.from([33]), offset: 0 },
          1,
          { bitWidth: 0 }
        ),
      /invalid dictionary bit width/
    );
  });
});
