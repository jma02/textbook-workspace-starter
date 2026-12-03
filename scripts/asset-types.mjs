import { extname } from 'node:path';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
};

export function assetType(file) {
  return types[extname(file).toLowerCase()] || 'application/octet-stream';
}

// Books are served through /textbook.pdf, outside the embedded asset bundle.
export function publicAsset(file) {
  return extname(file).toLowerCase() !== '.pdf' &&
    file.split('/').every(part => !part.startsWith('.') && !part.includes('\\') && !part.includes('\0'));
}
