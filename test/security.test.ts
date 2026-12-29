import { assert } from 'chai';
import path from 'path';
import zlib from 'zlib';
import parquet_thrift from '../gen-nodejs/parquet_types';
import parquet from '../parquet';
import * as parquet_util from '../lib/util';

async function assertRejects(promise: Promise<unknown>, pattern: RegExp) {
  let error: unknown;
  try {
    await promise;
  } catch (e) {
    error = e;
  }

  assert.instanceOf(error, Error);
  assert.match((error as Error).message, pattern);
}

function dataPageBuffer(compressedPageSize: number, uncompressedPageSize: number, numValues: number) {
  const pageHeader = new parquet_thrift.PageHeader();
  pageHeader.type = parquet_thrift.PageType.DATA_PAGE;
  pageHeader.compressed_page_size = compressedPageSize;
  pageHeader.uncompressed_page_size = uncompressedPageSize;
  pageHeader.data_page_header = new parquet_thrift.DataPageHeader();
  pageHeader.data_page_header.num_values = numValues;
  pageHeader.data_page_header.encoding = parquet_thrift.Encoding.PLAIN;
  pageHeader.data_page_header.definition_level_encoding = parquet_thrift.Encoding.RLE;
  pageHeader.data_page_header.repetition_level_encoding = parquet_thrift.Encoding.RLE;
  return parquet_util.serializeThrift(pageHeader);
}

function dictionaryPageBuffer(numValues: number) {
  const pageHeader = new parquet_thrift.PageHeader();
  pageHeader.type = parquet_thrift.PageType.DICTIONARY_PAGE;
  pageHeader.compressed_page_size = numValues * 4;
  pageHeader.uncompressed_page_size = numValues * 4;
  pageHeader.dictionary_page_header = new parquet_thrift.DictionaryPageHeader();
  pageHeader.dictionary_page_header.num_values = numValues;
  pageHeader.dictionary_page_header.encoding = parquet_thrift.Encoding.PLAIN;
  return parquet_util.serializeThrift(pageHeader);
}

function pageDecoder() {
  return Object.create(parquet.ParquetReader.prototype) as parquet.ParquetReader;
}

describe('security regressions', function () {
  it('materializes a constructor group as data without changing Object builtins', function () {
    const originalKeys = Object.keys;
    try {
      const schema = new parquet.ParquetSchema({
        constructor: {
          fields: {
            keys: { type: 'UTF8' },
          },
        },
      });
      const buffer = {
        columnData: {
          'constructor,keys': {
            dlevels: [0],
            rlevels: [0],
            values: [Buffer.from('owned')],
            count: 1,
          },
        },
      };

      const records = parquet.ParquetShredder.materializeRecords(schema, buffer);
      const row = records[0] as Record<string, any>;

      assert.strictEqual(Object.keys, originalKeys);
      assert.isTrue(Object.prototype.hasOwnProperty.call(row, 'constructor'));
      assert.strictEqual(row.constructor.keys, 'owned');
    } finally {
      Object.keys = originalKeys;
    }
  });

  it('rejects a negative compressed page size instead of rewinding the cursor', async function () {
    await assertRejects(
      pageDecoder().decodePages(dataPageBuffer(-4, 0, 0), { typeLength: 0, bitWidth: 0 }),
      /invalid compressed page size/
    );
  });

  it('rejects a compressed page size larger than the available bytes', async function () {
    await assertRejects(
      pageDecoder().decodePages(dataPageBuffer(1, 0, 0), { typeLength: 0, bitWidth: 0 }),
      /compressed page size exceeds available page data/
    );
  });

  it('rejects an oversized page value count before allocating level arrays', async function () {
    await assertRejects(
      pageDecoder().decodePages(dataPageBuffer(0, 0, 2_000_000), { typeLength: 0, bitWidth: 0 }),
      /page value count exceeds reader limit/
    );
  });

  it('rejects a page value count larger than its column chunk', async function () {
    await assertRejects(
      pageDecoder().decodePages(dataPageBuffer(0, 0, 2), { typeLength: 0, bitWidth: 0, num_values: 1 }),
      /page value count exceeds column value count/
    );
  });

  it('accepts dictionary entries not referenced by the column values', async function () {
    const values = Buffer.alloc(8);
    values.writeInt32LE(10, 0);
    values.writeInt32LE(20, 4);
    const page = Buffer.concat([dictionaryPageBuffer(2), values]);

    const result = await pageDecoder().decodePages(page, {
      typeLength: 0,
      bitWidth: 0,
      compression: 'UNCOMPRESSED',
      num_values: 1,
      column: { primitiveType: 'INT32', encoding: 'PLAIN' } as any,
    });

    assert.deepEqual(result.values, []);
  });

  it('rejects a gzip page that expands beyond its declared uncompressed size', async function () {
    const uncompressed = Buffer.alloc(1024, 1);
    const compressed = zlib.gzipSync(uncompressed);
    const page = Buffer.concat([
      dataPageBuffer(compressed.length, uncompressed.length - 1, 0),
      compressed,
    ]);

    await assertRejects(
      pageDecoder().decodePages(page, { typeLength: 0, bitWidth: 0, compression: 'GZIP' }),
      /decompressed page size exceeds page metadata/
    );
  });

  it('rejects an uncompressed page size over the reader limit before inflating', async function () {
    await assertRejects(
      pageDecoder().decodePages(dataPageBuffer(0, 64 * 1024 * 1024 + 1, 0), { typeLength: 0, bitWidth: 0 }),
      /uncompressed page size exceeds reader limit/
    );
  });

  it('caps metadata read lengths at the end of the file', async function () {
    const envelopeReader = await parquet.ParquetEnvelopeReader.openBuffer(Buffer.alloc(4));
    const data = await envelopeReader.read(2, 10);
    assert.lengthOf(data, 2);
    await assertRejects(envelopeReader.read(5, 1), /read range exceeds file size/);
  });

  it('rejects the malformed nation reference file instead of reading past its column chunk', async function () {
    const reader = await parquet.ParquetReader.openFile(
      path.join(__dirname, 'reference-test/files/nation.dict-malformed.parquet')
    );
    const cursor = reader.getCursor();

    await assertRejects(cursor.next(), /compressed page size exceeds available page data/);
    await reader.close();
  });
});
