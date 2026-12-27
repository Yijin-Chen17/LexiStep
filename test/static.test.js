import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createStaticHandler } from '../server/static.js';

const serve = await createStaticHandler();

async function request(path, headers = {}, method = 'GET') {
  const response = {
    writeHead(status, headers) { this.status = status; this.headers = headers; return this; },
    end(body) { this.body = body; },
  };
  await serve({ method, headers }, response, path);
  return response;
}

test('static HTML and vocabulary revalidate via ETag and support bodyless HEAD and 304 responses', async () => {
  for (const path of ['/', '/gre-words1300.csv', '/vendor/pdfjs/build/pdf.mjs']) {
    const head = await request(path, {}, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, undefined);
    assert.equal(head.headers['Cache-Control'], 'no-cache');
    assert.ok(head.headers['Content-Length'] > 0);
    const tag = head.headers.ETag;
    assert.match(tag, /^W\/"[^"]+"$/);
    const hit = await request(path, { 'if-none-match': `"other", ${tag}`, 'accept-encoding': 'gzip' });
    assert.equal(hit.status, 304);
    assert.equal(hit.headers.ETag, tag);
    assert.equal(hit.body, undefined);
    assert.equal((await request(path, { 'if-none-match': '"old"' })).status, 200);
  }
});

test('hashed Vite assets are immutable and use the correct media type', async () => {
  const assets = await readdir(new URL('../client/dist/assets/', import.meta.url));
  for (const [ext, type] of [['.json', 'application/json'], ['.js', 'text/javascript'], ['.css', 'text/css']]) {
    const file = assets.find((name) => name.endsWith(ext));
    const response = await request(`/assets/${file}`, {}, 'HEAD');
    assert.equal(response.status, 200);
    assert.match(response.headers['Cache-Control'], /immutable/);
    assert.equal(response.headers['Content-Type'].split(';')[0], type);
  }
});

test('concurrent gzip and identity responses preserve CSV bytes and respect disabled gzip', async () => {
  const path = '/gre-words1300.csv';
  const [plain, ...compressed] = await Promise.all(['*;q=1, gzip;q=0', 'br, gzip', 'GZIP;q=0.8']
    .map((encoding) => request(path, { 'accept-encoding': encoding })));
  assert.equal(plain.headers['Content-Encoding'], undefined);
  assert.equal(plain.headers.Vary, 'Accept-Encoding');
  for (const result of compressed) {
    assert.equal(result.headers['Content-Encoding'], 'gzip');
    assert.equal(result.headers['Content-Length'], result.body.length);
    assert.equal(result.headers.ETag, plain.headers.ETag);
    assert.ok(result.body.length < plain.body.length);
    assert.deepEqual(gunzipSync(result.body), plain.body);
  }
});
