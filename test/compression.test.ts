import { assert } from 'chai';
import sinon from 'sinon';
import zlib from 'zlib';
import { deflate, inflate } from '../lib/compression';

describe('compression', function () {
  afterEach(function () {
    sinon.restore();
  });

  it('performs GZIP operations without synchronous zlib calls', async function () {
    const gzipSyncSpy = sinon.spy(zlib, 'gzipSync');
    const gunzipSyncSpy = sinon.spy(zlib, 'gunzipSync');
    const input = Buffer.from('parquet data '.repeat(100));

    const compressed = await deflate('GZIP', input);
    const decompressed = await inflate('GZIP', compressed);

    assert.deepEqual(decompressed, input);
    sinon.assert.notCalled(gzipSyncSpy);
    sinon.assert.notCalled(gunzipSyncSpy);
  });

  it('enforces the declared output size while inflating', async function () {
    const input = Buffer.from('compressible parquet data '.repeat(100));
    const compressed = await deflate('GZIP', input);

    assert.deepEqual(await inflate('GZIP', compressed, input.length), input);

    let error: unknown;
    try {
      await inflate('GZIP', compressed, input.length - 1);
    } catch (e) {
      error = e;
    }
    assert.instanceOf(error, Error);
    assert.match((error as Error).message, /decompressed page size exceeds page metadata/);
  });

  it('accepts empty compressed output with a zero declared size', async function () {
    const compressed = await deflate('GZIP', Buffer.alloc(0));

    assert.deepEqual(await inflate('GZIP', compressed, 0), Buffer.alloc(0));

    let error: unknown;
    try {
      await inflate('GZIP', await deflate('GZIP', Buffer.from([1])), 0);
    } catch (e) {
      error = e;
    }
    assert.instanceOf(error, Error);
    assert.match((error as Error).message, /decompressed page size/);
  });

  it('rejects a snappy payload whose declared output exceeds the page size', async function () {
    const input = Buffer.from('compressible parquet data '.repeat(100));
    const compressed = await deflate('SNAPPY', input);

    let error: unknown;
    try {
      await inflate('SNAPPY', compressed, input.length - 1);
    } catch (e) {
      error = e;
    }
    assert.instanceOf(error, Error);
    assert.match((error as Error).message, /decompressed page size/);
  });
});
