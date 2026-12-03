import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

const maxBytes = 50 * 1024 * 1024;

async function upload() {
  const [address, path] = process.argv.slice(2);
  if (!address || !path) throw new Error('Usage: node scripts/upload-textbook.mjs SITE_URL PDF_PATH');
  const site = new URL(address);
  if (site.protocol !== 'https:' || site.username || site.password || site.search || site.hash || site.pathname !== '/') {
    throw new Error('Use the HTTPS origin returned by Sites.');
  }
  const file = await stat(path);
  if (!file.isFile() || file.size < 5 || file.size > maxBytes) throw new Error('Use a PDF between 5 bytes and 50 MiB.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const checksum = hash.digest('hex');

  const muted = new Writable({ write(_chunk, _encoding, complete) { complete(); } });
  const input = createInterface({ input: process.stdin, output: muted, terminal: !!process.stdin.isTTY });
  let credentials;
  try {
    process.stdout.write('Ready for upload credentials JSON on stdin (input is hidden).\n');
    credentials = JSON.parse(await input.question(''));
  } finally {
    input.close();
  }
  const { uploadToken, sitesToken } = credentials;
  if (typeof uploadToken !== 'string' || !/^[a-f0-9]{64}$/.test(uploadToken)) throw new Error('Supply the configured upload token.');
  if (sitesToken && (typeof sitesToken !== 'string' || !/^[A-Za-z0-9._~+\/=-]+$/.test(sitesToken))) throw new Error('Invalid Sites authorization token.');

  const headers = [
    'Authorization: Bearer ' + uploadToken,
    'Content-Type: application/pdf',
    'X-Content-SHA256: ' + checksum,
  ];
  if (sitesToken) headers.push('OAI-Sites-Authorization: Bearer ' + sitesToken);
  const command = spawn('curl', [
    '--config', '-', '--silent', '--show-error', '--output', '/dev/null',
    '--connect-timeout', '15', '--max-time', '110', '--write-out', '%{http_code}',
    '--request', 'PUT', '--data-binary', '@' + resolve(path),
    new URL('/api/textbook', site).href,
  ], { stdio: ['pipe', 'pipe', 'inherit'] });
  let status = '';
  command.stdout.setEncoding('utf8');
  command.stdout.on('data', chunk => { status += chunk; });
  const exit = await new Promise((done, fail) => {
    command.once('error', fail);
    command.once('close', done);
    command.stdin.once('error', fail);
    command.stdin.end(headers.map(header => 'header = ' + JSON.stringify(header)).join('\n') + '\n');
  });
  if (exit !== 0 || status !== '201') {
    throw new Error('Upload failed with HTTP ' + (status || 'unavailable') + '. Check the site and upload settings.');
  }
  console.log(JSON.stringify({ stored: true, bytes: file.size, sha256: checksum }));
}

try {
  await upload();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
