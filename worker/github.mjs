const GITHUB_API = 'https://api.github.com';
const GITHUB_WEB = 'https://github.com';
const GITHUB_API_VERSION = '2022-11-28';
const STATE_TTL_SECONDS = 10 * 60;
const MAX_NOTEBOOK_FILE_BYTES = 64 * 1024;

const headers = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': GITHUB_API_VERSION,
  'user-agent': 'Textbook-Workspace',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, private',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}

function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store, private',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin',
    },
  });
}

function redirect(url, status = 303) {
  return new Response(null, {
    status,
    headers: { location: url, 'cache-control': 'no-store, private', 'referrer-policy': 'no-referrer' },
  });
}

function text(value) { return typeof value === 'string' ? value : ''; }
function escapeHtml(value) {
  return text(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

function userIdOf(identity) {
  const id = identity?.userId;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

function requireOrigin(request) {
  const origin = request.headers.get('origin');
  return !!origin && origin === new URL(request.url).origin;
}

async function readJsonBounded(request, maxBytes) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return { error: 'body_too_large' };
  if (!request.body) return { error: 'invalid_json' };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return { error: 'body_too_large' };
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  try { return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(joined)) }; }
  catch { return { error: 'invalid_json' }; }
}

function signInUrl(request) {
  const returnTo = new URL(request.url).pathname + new URL(request.url).search;
  return `/signin-with-chatgpt?return_to=${encodeURIComponent(returnTo)}`;
}

function githubCallbackUrl(request, env) {
  const configured = env.GITHUB_OAUTH_CALLBACK_URL;
  const callback = configured ? new URL(configured) : new URL('/api/github/callback', request.url);
  if (configured && (callback.protocol !== 'https:' || callback.username || callback.password ||
      callback.pathname !== '/api/github/callback' || callback.search || callback.hash)) {
    throw new Error('github_callback_url_invalid');
  }
  return callback.href;
}

function requireDb(env) {
  if (!env?.DB?.prepare) throw new Error('database_unavailable');
  return env.DB;
}

function b64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

function unb64(value) {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, ch => ch.charCodeAt(0));
}

function utf8Base64(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

function fromUtf8Base64(value) {
  return new TextDecoder('utf-8', { fatal: true }).decode(unb64(value));
}

async function encryptionKey(env) {
  const raw = text(env?.TOKEN_ENCRYPTION_KEY);
  if (!raw) throw new Error('encryption_key_unavailable');
  let bytes;
  try { bytes = unb64(raw); } catch { throw new Error('encryption_key_invalid'); }
  if (bytes.byteLength !== 32) throw new Error('encryption_key_invalid');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encrypt(env, value, aad) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) }, key, new TextEncoder().encode(value));
  return `v1.${b64(iv)}.${b64(new Uint8Array(encrypted))}`;
}

async function decrypt(env, value, aad) {
  const [version, ivPart, cipherPart] = text(value).split('.');
  if (version !== 'v1' || !ivPart || !cipherPart) throw new Error('ciphertext_invalid');
  const key = await encryptionKey(env);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivPart), additionalData: new TextEncoder().encode(aad) }, key, unb64(cipherPart));
  return new TextDecoder('utf-8', { fatal: true }).decode(plain);
}

async function randomState() {
  return b64(crypto.getRandomValues(new Uint8Array(32)));
}

async function hashState(value) {
  return b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
}

async function pkcePair() {
  const verifier = b64(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

async function appConfig(env) {
  return env?.DB?.prepare('SELECT * FROM github_app_config WHERE id = 1').first() ?? null;
}

async function connection(env, userId) {
  return requireDb(env).prepare('SELECT * FROM github_user_connections WHERE user_id = ?1').bind(userId).first();
}

async function secret(env, row) {
  return decrypt(env, row.encrypted_client_secret, 'github-app-client-secret');
}

async function accessToken(env, row) {
  return decrypt(env, row.encrypted_access_token, `github-user-token:${row.user_id}`);
}

function safeRepo(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(value)) return null;
  const [owner, repo] = value.split('/');
  if (!owner || !repo || repo === '.' || repo === '..') return null;
  return `${owner}/${repo}`;
}

function knownId(items, id) {
  return /^[A-Za-z0-9][A-Za-z0-9.-]{0,79}$/.test(id) &&
    Array.isArray(items) && items.some(item => String(item?.id) === id);
}

function setupOwnerId(env) {
  const id = text(env.GITHUB_SETUP_OWNER_ID).trim();
  return /^[1-9][0-9]*$/.test(id) ? id : null;
}

function contentUrl(repo, path) {
  const [owner, name] = repo.split('/');
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  return `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${encodedPath}`;
}

async function githubFetch(url, token, init = {}) {
  return fetch(url, {
    ...init,
    headers: {
      ...headers,
      authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  });
}

async function githubJson(url, token, init = {}) {
  const response = await githubFetch(url, token, init);
  let payload = null;
  try { payload = await response.json(); } catch {}
  return { response, payload };
}

async function repoDetails(repo, token, login) {
  const [owner, name] = repo.split('/');
  const { response, payload } = await githubJson(`${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, token);
  if (!response.ok || !payload) return null;
  const ownerLogin = text(payload.owner?.login);
  if (payload.full_name?.toLowerCase() !== repo.toLowerCase() || payload.private !== true || ownerLogin.toLowerCase() !== login.toLowerCase() || payload.permissions?.push !== true) return null;
  return payload;
}

async function getTokenAndRefresh(env, row, config) {
  if (!row) return null;
  const now = Math.floor(Date.now() / 1000);
  if (row.access_expires_at == null || Number(row.access_expires_at) > now + 60) return accessToken(env, row);
  if (!row.encrypted_refresh_token || (row.refresh_expires_at != null && Number(row.refresh_expires_at) <= now + 60)) {
    await requireDb(env).prepare('DELETE FROM github_user_connections WHERE user_id = ?1').bind(row.user_id).run();
    return null;
  }
  const clientSecret = await secret(env, config);
  const refreshToken = await decrypt(env, row.encrypted_refresh_token, `github-refresh-token:${row.user_id}`);
  const body = new URLSearchParams({
    client_id: config.client_id,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  const response = await fetch(`${GITHUB_WEB}/login/oauth/access_token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.access_token) {
    await requireDb(env).prepare('DELETE FROM github_user_connections WHERE user_id = ?1').bind(row.user_id).run();
    return null;
  }
  const encryptedAccess = await encrypt(env, payload.access_token, `github-user-token:${row.user_id}`);
  const encryptedRefresh = payload.refresh_token ? await encrypt(env, payload.refresh_token, `github-refresh-token:${row.user_id}`) : row.encrypted_refresh_token;
  const expiresAt = Number.isFinite(Number(payload.expires_in)) ? now + Number(payload.expires_in) : null;
  const refreshExpiresAt = Number.isFinite(Number(payload.refresh_token_expires_in)) ? now + Number(payload.refresh_token_expires_in) : row.refresh_expires_at;
  await requireDb(env).prepare(`UPDATE github_user_connections SET encrypted_access_token = ?1, encrypted_refresh_token = ?2,
    access_expires_at = ?3, refresh_expires_at = ?4, updated_at = ?5 WHERE user_id = ?6`)
    .bind(encryptedAccess, encryptedRefresh, expiresAt, refreshExpiresAt, new Date().toISOString(), row.user_id).run();
  return payload.access_token;
}

async function configForUser(env, userId) {
  // The owner-created app can serve multiple authenticated Site visitors. Each
  // visitor still receives a separate encrypted GitHub user token/connection.
  return appConfig(env);
}

async function requireConnection(env, userId) {
  const config = await configForUser(env, userId);
  if (!config) return { error: json({ error: 'github_not_configured', setupUrl: '/setup/github' }, 409) };
  const row = await connection(env, userId);
  if (!row) return { error: json({ error: 'github_not_connected', connectUrl: '/api/github/connect' }, 401) };
  const token = await getTokenAndRefresh(env, row, config);
  if (!token) return { error: json({ error: 'github_reconnect_required', connectUrl: '/api/github/connect' }, 401) };
  return { config, row: await connection(env, userId), token };
}

async function insertState(env, state, userId, flow, verifier) {
  const hash = await hashState(state);
  const encryptedVerifier = verifier ? await encrypt(env, verifier, `github-pkce:${hash}`) : null;
  const now = Math.floor(Date.now() / 1000);
  await requireDb(env).prepare(`INSERT INTO github_oauth_states (state_hash, user_id, flow, encrypted_code_verifier, expires_at, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
    .bind(hash, userId, flow, encryptedVerifier, now + STATE_TTL_SECONDS, new Date().toISOString()).run();
  return hash;
}

async function consumeState(env, value, userId, flow) {
  if (!value || value.length > 200) return null;
  const hash = await hashState(value);
  const db = requireDb(env);
  const row = await db.prepare(`SELECT * FROM github_oauth_states WHERE state_hash = ?1 AND user_id = ?2 AND flow = ?3 AND expires_at > ?4`)
    .bind(hash, userId, flow, Math.floor(Date.now() / 1000)).first();
  if (!row) return null;
  const result = await db.prepare(`DELETE FROM github_oauth_states WHERE state_hash = ?1 AND user_id = ?2 AND flow = ?3 AND expires_at > ?4`)
    .bind(hash, userId, flow, Math.floor(Date.now() / 1000)).run();
  if (result?.meta?.changes !== 1) return null;
  if (row.encrypted_code_verifier) row.code_verifier = await decrypt(env, row.encrypted_code_verifier, `github-pkce:${hash}`);
  return row;
}

async function listPrivateOwnedRepos(token, login) {
  const repos = [];
  for (let page = 1; page <= 10; page += 1) {
    const { response, payload } = await githubJson(`${GITHUB_API}/user/repos?affiliation=owner&visibility=private&sort=updated&per_page=100&page=${page}`, token);
    if (!response.ok || !Array.isArray(payload)) throw new Error('github_request_failed');
    const own = payload.filter(repo => repo.private === true && repo.owner?.login?.toLowerCase() === login.toLowerCase() && repo.permissions?.push === true);
    repos.push(...own.map(repo => ({ full_name: repo.full_name, private: true, default_branch: repo.default_branch })));
    if (payload.length < 100) break;
  }
  return repos;
}

async function setupPage(request, env, userId) {
  const config = await configForUser(env, userId);
  const connectionRow = config ? await connection(env, userId) : null;
  const base = new URL(request.url).origin;
  const appInstallLink = config ? `${GITHUB_WEB}/apps/${encodeURIComponent(config.app_slug)}/installations/new` : null;
  return html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect a private GitHub notebook</title><body style="font:16px system-ui;max-width:42rem;margin:4rem auto;padding:0 1.2rem;color:#182230"><h1>GitHub notebook setup</h1><p>The workspace can save LaTeX drafts and chapter notes to a private repository you own. Its GitHub App asks only for repository contents read/write. Your token stays encrypted on the Site server.</p>${queryNotice(request)}${config ? `<p>GitHub App <strong>${escapeHtml(config.app_slug)}</strong> is configured for the account owner.</p><p>${connectionRow ? `Connected as <strong>${escapeHtml(connectionRow.github_login)}</strong>.` : 'Install the app on your GitHub account, then connect it.'}</p><p><a href="${escapeHtml(appInstallLink)}">Install or update the GitHub App</a></p><p><a href="${base}/api/github/connect">Connect GitHub</a></p><p>After connecting, select a private repository and explicitly turn on automatic commits.</p>` : env.DB && setupOwnerId(env) ? `<p>First, register the narrowly scoped GitHub App under your GitHub account.</p><form method="post" action="/api/github/setup/start"><button type="submit">Register my GitHub App</button></form><p>The Site never displays or asks you to paste a GitHub token.</p>` : '<p>GitHub sync requires a configured database and GitHub App owner.</p>'}<p><a href="/">Return to the workspace</a></p></body></html>`);
}

function queryNotice(request) {
  const url = new URL(request.url);
  if (url.searchParams.get('connected') === '1') return '<p role="status">GitHub is connected. Return to the workspace to select a repository.</p>';
  if (url.searchParams.get('configured') === '1') return '<p role="status">The GitHub App is registered. Install it, then connect your account.</p>';
  const errors = {
    setup_state_invalid: 'GitHub setup expired or the callback could not be verified. Start setup again.',
    already_configured: 'The GitHub App is already configured.',
    app_owner_or_permission_check_failed: 'GitHub did not return the expected app owner and Contents write permission. No credentials were saved.',
    authorization_state_invalid: 'GitHub authorization expired or the callback could not be verified. Connect again.',
    github_not_configured: 'Register the GitHub App before connecting.',
    github_authorization_failed: 'GitHub authorization did not complete. Try connecting again.',
    github_identity_failed: 'GitHub identity could not be verified. Try connecting again.',
  };
  const error = errors[url.searchParams.get('error')];
  return error ? `<p role="alert">${escapeHtml(error)}</p>` : '';
}

async function setupStart(request, env, userId, workspace) {
  if (!requireOrigin(request)) return json({ error: 'same_origin_required' }, 403);
  if (!env.DB || !setupOwnerId(env)) return json({ error: 'github_setup_not_configured' }, 503);
  if (await appConfig(env)) return json({ error: 'github_already_configured', setupUrl: '/setup/github' }, 409);
  const state = await randomState();
  await insertState(env, state, userId, 'setup', null);
  const origin = new URL(request.url).origin;
  const manifest = {
    name: (text(env.GITHUB_APP_NAME).trim() || workspace?.title || 'Textbook Workspace').slice(0, 34),
    url: origin,
    hook_attributes: { url: `${origin}/api/github/webhook`, active: false },
    redirect_url: `${origin}/api/github/setup/callback`,
    callback_urls: [githubCallbackUrl(request, env)],
    setup_url: `${origin}/setup/github`,
    description: 'Save LaTeX drafts and chapter notes from a textbook workspace.',
    public: true,
    default_events: [],
    default_permissions: { contents: 'write' },
    request_oauth_on_install: false,
  };
  const endpoint = new URL(`${GITHUB_WEB}/settings/apps/new`);
  endpoint.searchParams.set('state', state);
  return html(`<!doctype html><meta charset="utf-8"><title>Continue to GitHub</title><p>Continue to GitHub to register an app with Contents write access only.</p><form id="github-setup" method="post" action="${escapeHtml(endpoint.toString())}"><input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}"><button type="submit">Continue to GitHub</button></form>`);
}

async function setupCallback(request, env, userId) {
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const expectedOwner = setupOwnerId(env);
  if (!env.DB || !expectedOwner) return json({ error: 'github_setup_not_configured' }, 503);
  const consumed = await consumeState(env, state, userId, 'setup');
  if (!consumed || !code || code.length > 200) return redirect('/setup/github?error=setup_state_invalid');
  if (await appConfig(env)) return redirect('/setup/github?error=already_configured');
  const response = await fetch(`${GITHUB_API}/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: 'POST',
    headers: { ...headers },
  });
  const app = await response.json().catch(() => null);
  if (!response.ok || !app?.client_id || !app?.client_secret || !app?.slug || String(app.owner?.id) !== expectedOwner || app.permissions?.contents !== 'write') {
    return redirect('/setup/github?error=app_owner_or_permission_check_failed');
  }
  const encryptedClientSecret = await encrypt(env, app.client_secret, 'github-app-client-secret');
  const result = await requireDb(env).prepare(`INSERT INTO github_app_config (id, owner_user_id, owner_github_id, app_slug, client_id, encrypted_client_secret, created_at)
    VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(id) DO NOTHING`)
    .bind(userId, expectedOwner, app.slug, app.client_id, encryptedClientSecret, new Date().toISOString()).run();
  if (result?.meta?.changes !== 1) return redirect('/setup/github?error=already_configured');
  return redirect('/setup/github?configured=1');
}

async function connect(request, env, userId) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  const config = await configForUser(env, userId);
  if (!config) return json({ error: 'github_not_configured', setupUrl: '/setup/github' }, 409);
  const { verifier, challenge } = await pkcePair();
  const state = await randomState();
  await insertState(env, state, userId, 'oauth', verifier);
  const callback = githubCallbackUrl(request, env);
  const authorize = new URL(`${GITHUB_WEB}/login/oauth/authorize`);
  authorize.searchParams.set('client_id', config.client_id);
  authorize.searchParams.set('redirect_uri', callback);
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('code_challenge', challenge);
  authorize.searchParams.set('code_challenge_method', 'S256');
  authorize.searchParams.set('scope', 'offline_access');
  return redirect(authorize.toString(), 302);
}

async function oauthCallback(request, env, userId) {
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const consumed = await consumeState(env, state, userId, 'oauth');
  if (!consumed || !code || code.length > 200 || !consumed.code_verifier) return redirect('/setup/github?error=authorization_state_invalid');
  const config = await configForUser(env, userId);
  if (!config) return redirect('/setup/github?error=github_not_configured');
  const clientSecret = await secret(env, config);
  const callback = githubCallbackUrl(request, env);
  const body = new URLSearchParams({
    client_id: config.client_id,
    client_secret: clientSecret,
    code,
    redirect_uri: callback,
    code_verifier: consumed.code_verifier,
  });
  const tokenResponse = await fetch(`${GITHUB_WEB}/login/oauth/access_token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const tokenResult = await tokenResponse.json().catch(() => null);
  if (!tokenResponse.ok || !tokenResult?.access_token) return redirect('/setup/github?error=github_authorization_failed');
  const meResult = await githubJson(`${GITHUB_API}/user`, tokenResult.access_token);
  const me = meResult.payload;
  if (!meResult.response.ok || !me?.id || !me?.login) return redirect('/setup/github?error=github_identity_failed');
  const encryptedAccess = await encrypt(env, tokenResult.access_token, `github-user-token:${userId}`);
  const encryptedRefresh = tokenResult.refresh_token ? await encrypt(env, tokenResult.refresh_token, `github-refresh-token:${userId}`) : null;
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = Number.isFinite(Number(tokenResult.expires_in)) ? now + Number(tokenResult.expires_in) : null;
  const refreshExpiresAt = Number.isFinite(Number(tokenResult.refresh_token_expires_in)) ? now + Number(tokenResult.refresh_token_expires_in) : null;
  await requireDb(env).prepare(`INSERT INTO github_user_connections
    (user_id, github_user_id, github_login, encrypted_access_token, encrypted_refresh_token, access_expires_at, refresh_expires_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
    ON CONFLICT(user_id) DO UPDATE SET github_user_id = excluded.github_user_id, github_login = excluded.github_login,
      encrypted_access_token = excluded.encrypted_access_token, encrypted_refresh_token = excluded.encrypted_refresh_token,
      access_expires_at = excluded.access_expires_at, refresh_expires_at = excluded.refresh_expires_at,
      selected_repo = NULL, selected_branch = NULL, autosave_enabled = 0, consented_at = NULL, updated_at = excluded.updated_at`)
    .bind(userId, String(me.id), me.login, encryptedAccess, encryptedRefresh, expiresAt, refreshExpiresAt, new Date().toISOString()).run();
  return redirect('/setup/github?connected=1');
}

async function routeStatus(env, identity) {
  const config = await appConfig(env);
  const userId = userIdOf(identity);
  if (!userId) return json({ configured: !!config, connected: false });
  const configured = !!config;
  const row = configured ? await connection(env, userId) : null;
  return json({
    configured,
    connected: !!row,
    repo: row?.selected_repo || null,
    autosave: !!row?.autosave_enabled && !!row?.consented_at,
    login: row?.github_login || null,
    connectUrl: configured ? '/api/github/connect' : null,
    installUrl: config ? `${GITHUB_WEB}/apps/${encodeURIComponent(config.app_slug)}/installations/new` : null,
    setupUrl: !config ? '/setup/github' : null,
  });
}

async function routeRepos(env, userId) {
  const auth = await requireConnection(env, userId);
  if (auth.error) return auth.error;
  try {
    const repos = await listPrivateOwnedRepos(auth.token, auth.row.github_login);
    return json({ repos });
  } catch { return json({ error: 'github_repository_list_failed' }, 502); }
}

async function routeSelect(request, env, userId) {
  if (!requireOrigin(request)) return json({ error: 'same_origin_required' }, 403);
  const auth = await requireConnection(env, userId);
  if (auth.error) return auth.error;
  const parsed = await readJsonBounded(request, 2048);
  if (parsed.error) return json({ error: parsed.error }, parsed.error === 'body_too_large' ? 413 : 400);
  const body = parsed.value;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'invalid_request' }, 400);
  const repo = safeRepo(body.repo);
  if (!repo) return json({ error: 'invalid_repository' }, 400);
  const repoInfo = await repoDetails(repo, auth.token, auth.row.github_login).catch(() => null);
  if (!repoInfo) return json({ error: 'repository_must_be_private_owned_and_writable' }, 403);
  const autosave = body.autosave === true;
  const now = new Date().toISOString();
  await requireDb(env).prepare(`UPDATE github_user_connections SET selected_repo = ?1, selected_branch = ?2,
    autosave_enabled = ?3, consented_at = ?4, updated_at = ?5 WHERE user_id = ?6`)
    .bind(repoInfo.full_name, repoInfo.default_branch || 'main', autosave ? 1 : 0, autosave ? now : null, now, userId).run();
  return json({ repo: repoInfo.full_name, branch: repoInfo.default_branch || 'main', autosave, consented: autosave });
}

async function currentRepo(auth) {
  if (!auth.row?.selected_repo) return null;
  return repoDetails(auth.row.selected_repo, auth.token, auth.row.github_login);
}

async function notebookFile(putUrl, branch, token) {
  const { response, payload } = await githubJson(`${putUrl}?ref=${encodeURIComponent(branch)}`, token);
  if (response.status === 404) return null;
  if (response.ok && payload?.type === 'file' && typeof payload.sha === 'string') return payload;
}

function hasBase64Content(file) {
  return typeof file?.content === 'string' && (file.encoding == null || file.encoding === 'base64');
}

async function routeGetNotebookFile(request, env, userId, field, path) {
  const auth = await requireConnection(env, userId);
  if (auth.error) return auth.error;
  if (!auth.row.selected_repo) return json({ error: 'repository_not_selected' }, 409);
  if (new URL(request.url).searchParams.get('repo') !== auth.row.selected_repo) return json({ error: 'repository_selection_changed' }, 409);
  const repoInfo = await currentRepo(auth);
  if (!repoInfo) return json({ error: 'selected_repository_unavailable' }, 403);
  const result = await notebookFile(contentUrl(auth.row.selected_repo, path), repoInfo.default_branch, auth.token);
  if (result === null) return json({ found: false, [field]: '', sha: null });
  if (!hasBase64Content(result)) return json({ error: `github_${field}_read_failed` }, 502);
  try {
    return json({ found: true, [field]: fromUtf8Base64(result.content.replace(/\s+/g, '')), sha: result.sha });
  } catch { return json({ error: `github_${field}_encoding_invalid` }, 502); }
}

async function routePutNotebookFile(request, env, userId, field, path, message) {
  const auth = await requireConnection(env, userId);
  if (auth.error) return auth.error;
  if (!auth.row.selected_repo) return json({ error: 'repository_not_selected' }, 409);
  if (!auth.row.autosave_enabled || !auth.row.consented_at) return json({ error: 'autosave_consent_required' }, 403);
  const parsed = await readJsonBounded(request, MAX_NOTEBOOK_FILE_BYTES + 2048);
  if (parsed.error) return json({ error: parsed.error }, parsed.error === 'body_too_large' ? 413 : 400);
  const body = parsed.value;
  if (!body || typeof body[field] !== 'string' || !Object.prototype.hasOwnProperty.call(body, 'expectedSha')) return json({ error: `${field}_and_expected_sha_required` }, 400);
  if (body.repo !== auth.row.selected_repo) return json({ error: 'repository_selection_changed' }, 409);
  if (new TextEncoder().encode(body[field]).byteLength > MAX_NOTEBOOK_FILE_BYTES) return json({ error: `${field}_too_large` }, 413);
  const expectedSha = body.expectedSha;
  if (expectedSha !== null && (typeof expectedSha !== 'string' || !/^[0-9a-f]{40}$/i.test(expectedSha))) return json({ error: 'invalid_expected_sha' }, 400);
  const repoInfo = await currentRepo(auth);
  if (!repoInfo) return json({ error: 'selected_repository_unavailable' }, 403);
  const putUrl = contentUrl(auth.row.selected_repo, path);
  const contents = {
    message,
    content: utf8Base64(body[field]),
    branch: repoInfo.default_branch,
  };
  if (expectedSha) contents.sha = expectedSha;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      const currentSelection = await connection(env, userId);
      if (currentSelection?.selected_repo !== body.repo) return json({ error: 'repository_selection_changed' }, 409);
      if (!currentSelection.autosave_enabled || !currentSelection.consented_at) return json({ error: 'autosave_consent_required' }, 403);
    }
    const latest = await notebookFile(putUrl, repoInfo.default_branch, auth.token);
    if (latest === undefined) return json({ error: `github_${field}_read_failed` }, 502);
    const latestSha = latest?.sha ?? null;
    if (latestSha !== expectedSha) return json({ error: `${field}_conflict`, expectedSha, currentSha: latestSha }, 409);
    if (hasBase64Content(latest) && latest.content.replace(/\s+/g, '') === contents.content) {
      return json({ sha: latestSha, commitSha: null, blobSha: latestSha, unchanged: true });
    }

    // GitHub may reject a commit when a concurrent update moves the branch.
    // Read our file again before retrying and keep the original SHA guard.
    // After two attempts the final read above still reports any file conflict.
    if (attempt === 2) break;
    const saved = await githubJson(putUrl, auth.token, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(contents),
    });
    if (saved.response.status === 409 || saved.response.status === 422) continue;
    if (!saved.response.ok) return json({ error: `github_${field}_write_failed` }, saved.response.status === 401 ? 401 : 502);
    const commitSha = saved.payload?.commit?.sha;
    const blobSha = saved.payload?.content?.sha;
    if (!commitSha || !blobSha) return json({ error: 'github_commit_response_incomplete' }, 502);
    return json({ sha: blobSha, commitSha, blobSha });
  }
  return json({ error: `github_${field}_write_failed` }, 502);
}

export async function handleGithub(request, env, identity, workspace) {
  const url = new URL(request.url);
  const path = url.pathname;
  try {
    if (path === '/api/github/status' && request.method === 'GET') return await routeStatus(env, identity);

    const userId = userIdOf(identity);
    if (!userId) {
      if (path === '/setup/github' && request.method === 'GET') return redirect(signInUrl(request), 302);
      return json({ error: 'authentication_required', signInUrl: signInUrl(request) }, 401);
    }

    if (path === '/setup/github' && request.method === 'GET') return await setupPage(request, env, userId);
    if (path === '/api/github/setup/start' && request.method === 'POST') return await setupStart(request, env, userId, workspace);
    if (path === '/api/github/setup/callback' && request.method === 'GET') return await setupCallback(request, env, userId);
    if (path === '/api/github/connect' && request.method === 'GET') return await connect(request, env, userId);
    if (path === '/api/github/callback' && request.method === 'GET') return await oauthCallback(request, env, userId);
    if (path === '/api/github/repos' && request.method === 'GET') return await routeRepos(env, userId);
    if (path === '/api/github/select' && request.method === 'POST') return await routeSelect(request, env, userId);

    const fileMatch = /^\/api\/github\/(proof|notes)\/([^/]+)$/.exec(path);
    if (fileMatch && (request.method === 'GET' || request.method === 'PUT')) {
      const writing = request.method === 'PUT';
      if (writing && !requireOrigin(request)) return json({ error: 'same_origin_required' }, 403);
      const field = fileMatch[1];
      let id;
      try { id = decodeURIComponent(fileMatch[2]); }
      catch { return json({ error: 'invalid_path' }, 400); }
      const proof = field === 'proof';
      if (!knownId(proof ? workspace.exercises : workspace.chapters, id)) {
        return json({ error: proof ? 'unknown_exercise' : 'unknown_chapter' }, 404);
      }
      const filePath = proof ? `solutions/${id}.tex` : `notes/chapter-${id}.md`;
      if (!writing) return await routeGetNotebookFile(request, env, userId, field, filePath);
      const message = proof ? `Save exercise ${id} draft` : `Save chapter ${id} notes`;
      return await routePutNotebookFile(request, env, userId, field, filePath, message);
    }
    if (path.startsWith('/api/github/') || path === '/setup/github') return json({ error: 'method_or_route_not_allowed' }, 405);
    return json({ error: 'not_found' }, 404);
  } catch (error) {
    const keyError = ['encryption_key_unavailable', 'encryption_key_invalid'].includes(error?.message);
    if (keyError) return json({ error: 'github_encryption_not_configured' }, 503);
    return json({ error: 'github_service_unavailable' }, 503);
  }
}
