import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetType, publicAsset } from './asset-types.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = path.join(root, 'public');
const dist = path.join(root, 'dist');
const manifestFile = path.join(root, '.openai', 'hosting.json');
const assets = Object.create(null);

function addPublicAssets(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const filename = path.join(dir, entry.name);
    const key = '/' + path.relative(publicDir, filename).split(path.sep).join('/');
    if (!publicAsset(key)) continue;
    if (entry.isDirectory()) addPublicAssets(filename);
    else if (entry.isFile()) {
      assets[key] = { type: assetType(filename), body: fs.readFileSync(filename).toString('base64') };
    }
  }
}

addPublicAssets(publicDir);
const catalog = assets['/exercises.json'];
if (!catalog) throw new Error('The workspace needs public/exercises.json.');
JSON.parse(Buffer.from(catalog.body, 'base64').toString('utf8'));

if (fs.existsSync(manifestFile)) {
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest.static || !manifest.project_id || manifest.r2 !== 'BOOKS' ||
      (manifest.d1 != null && manifest.d1 !== 'DB')) {
    throw new Error('Set project_id and r2: "BOOKS" in .openai/hosting.json. Use d1: "DB" to enable GitHub sync.');
  }
}

function moduleBlock(file, names) {
  const contents = fs.readFileSync(path.join(root, 'worker', file), 'utf8').replace(/^export /gm, '');
  const exported = names.join(', ');
  return `const { ${exported} } = (() => {\n${contents}\nreturn { ${exported} };\n})();\n`;
}

const main = fs.readFileSync(path.join(root, 'worker', 'index.mjs'), 'utf8')
  .replace(/^import .*;\n/gm, '')
  .replace(/^export /gm, '');
const bootstrap = `
function decode(base64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
const workspace = JSON.parse(new TextDecoder().decode(decode(assets['/exercises.json'].body)));
function readAsset(file, head) {
  if (!Object.hasOwn(assets, file)) return null;
  const asset = assets[file];
  return { type: asset.type, body: head ? null : decode(asset.body) };
}
export default createWorkspaceWorker({ workspace, readAsset });
`;

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'server'), { recursive: true });
fs.writeFileSync(path.join(dist, 'server', 'index.js'),
  `const assets = ${JSON.stringify(assets)};\n` +
  moduleBlock('github.mjs', ['handleGithub']) +
  moduleBlock('textbook.mjs', ['serveTextbook', 'uploadTextbook']) +
  main + bootstrap);
fs.mkdirSync(path.join(dist, '.openai'), { recursive: true });
fs.cpSync(path.join(root, 'drizzle'), path.join(dist, '.openai', 'drizzle'), { recursive: true });
if (fs.existsSync(manifestFile)) fs.copyFileSync(manifestFile, path.join(dist, '.openai', 'hosting.json'));
console.log(`Built dist/server/index.js with ${Object.keys(assets).length} embedded assets.`);
