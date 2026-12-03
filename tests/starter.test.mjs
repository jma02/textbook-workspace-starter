import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateCatalog } from '../scripts/validate-data.mjs';
import { serveTextbook, uploadTextbook } from '../worker/textbook.mjs';

const catalog = JSON.parse(await readFile(new URL('../public/exercises.json', import.meta.url), 'utf8'));
const sample = await readFile(new URL('../examples/sample.pdf', import.meta.url));
const origin = 'https://study.example.test';

function memoryBucket() {
  let stored;
  return {
    async head() { return stored ? { size: stored.length } : null; },
    async get(_key, options) {
      if (!stored) return null;
      const range = options?.range;
      const bytes = range ? stored.subarray(range.offset, range.offset + range.length) : stored;
      return { size: stored.length, body: new Response(bytes).body };
    },
    async put(_key, stream, options) {
      if (stored) return null;
      assert.equal(options.onlyIf.get('If-None-Match'), '*');
      const content = Buffer.from(await new Response(stream).arrayBuffer());
      assert.equal(createHash('sha256').update(content).digest('hex'), options.sha256);
      stored = content;
      return { size: stored.length };
    },
  };
}

test('catalog validates separate printed and physical page numbers', () => {
  assert.deepEqual(validateCatalog(catalog), []);
  const custom = structuredClone(catalog);
  custom.exercises[0].id = 'review-A1';
  custom.exercises[0].page = 107;
  assert.deepEqual(validateCatalog(custom), []);
  custom.exercises[0].references[0].pdfPage = custom.book.pageCount + 1;
  assert.match(validateCatalog(custom).join(' '), /physical PDF page/);
});

test('authorized upload and anonymous same-origin range reads preserve the supplied PDF', async t => {
  const mockStream = class extends TransformStream {
    constructor(expected) {
      let bytes = 0;
      super({
        transform(chunk, controller) { bytes += chunk.byteLength; controller.enqueue(chunk); },
        flush() { assert.equal(bytes, expected); },
      });
    }
  };
  const platformStream = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = mockStream;
  t.after(() => {
    if (platformStream === undefined) delete globalThis.FixedLengthStream;
    else globalThis.FixedLengthStream = platformStream;
  });
  const token = 'a'.repeat(64);
  const env = { BOOKS: memoryBucket(), TEXTBOOK_UPLOAD_TOKEN: token };
  const checksum = createHash('sha256').update(sample).digest('hex');
  const makeUpload = authorization => new Request(origin + '/api/textbook', {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer ' + authorization,
      'Content-Length': String(sample.length),
      'X-Content-SHA256': checksum,
    },
    body: new Blob([sample]),
  });
  assert.equal((await uploadTextbook(makeUpload('b'.repeat(64)), env)).status, 401);
  assert.equal((await uploadTextbook(makeUpload(token), env)).status, 201);
  assert.equal((await uploadTextbook(makeUpload(token), env)).status, 409);
  const url = origin + '/textbook.pdf';
  const response = await serveTextbook(new Request(url), env);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), sample);
  const range = await serveTextbook(new Request(url, { headers: { Range: 'bytes=0-4' } }), env);
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 0-4/' + sample.length);
  assert.equal(await range.text(), '%PDF-');
});
