import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createWorkspaceWorker } from '../worker/index.mjs';
import { assetType, publicAsset } from './asset-types.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = await realpath(resolve(root, 'public'));
const workspace = JSON.parse(await readFile(resolve(publicDir, 'exercises.json'), 'utf8'));
const textbook = resolve(root, 'content', 'textbook.pdf');
const samplePdf = resolve(root, 'examples', 'sample.pdf');
const sampleCatalog = workspace.book?.sample === true ||
  (workspace.book?.title === 'Workshop timing: An interval exercise sampler' && workspace.book.pageCount === 3);

async function fileStat(file) {
  try {
    const info = await stat(file);
    return info.isFile() ? info : null;
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return null;
  }
}

async function localBook() {
  const info = await fileStat(textbook);
  if (info) return { file: textbook, size: info.size };
  if (!sampleCatalog) return null;
  const sample = await fileStat(samplePdf);
  return sample ? { file: samplePdf, size: sample.size } : null;
}

const BOOKS = {
  async head() { return localBook(); },
  async get(_key, options) {
    const book = await localBook();
    if (!book) return null;
    const range = options?.range;
    const stream = createReadStream(book.file, range ? {
      start: range.offset,
      end: range.offset + range.length - 1,
    } : {});
    return { size: book.size, body: Readable.toWeb(stream) };
  },
};

async function readAsset(file, head) {
  if (!publicAsset(file)) return null;
  try {
    const filename = await realpath(resolve(publicDir, '.' + file));
    if (!filename.startsWith(publicDir + sep) || !await fileStat(filename)) return null;
    return {
      type: assetType(filename),
      body: head ? null : Readable.toWeb(createReadStream(filename)),
    };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

const worker = createWorkspaceWorker({ workspace, readAsset, hosted: false });
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || '3000');
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be between 0 and 65535.');

const server = createServer(async (req, res) => {
  try {
    const addr = req.headers.host || 'localhost';
    const url = new URL('http://' + addr);
    const request = new Request(url.origin + req.url, {
      method: req.method,
      headers: req.headers,
      ...(req.method === 'GET' || req.method === 'HEAD' ? {} : {
        body: Readable.toWeb(req),
        duplex: 'half',
      }),
    });
    const response = await worker.fetch(request, { BOOKS });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(Readable.fromWeb(response.body), res);
    else res.end();
  } catch {
    if (res.headersSent) res.destroy();
    else {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('The request could not be completed.');
    }
  }
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is in use. Set PORT to choose another port.`
    : error.message);
  process.exitCode = 1;
});
server.listen(port, host, () => {
  const hostname = host.includes(':') ? `[${host}]` : host;
  console.log(`Textbook workspace available at http://${hostname}:${server.address().port}`);
});
