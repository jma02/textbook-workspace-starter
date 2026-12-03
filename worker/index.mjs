import { handleGithub } from './github.mjs';
import { serveTextbook, uploadTextbook } from './textbook.mjs';

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

function safeResponse(response) {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy',
    response.headers.get('Content-Type')?.startsWith('text/html') ? 'strict-origin' : 'no-referrer');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  return response;
}

export function createWorkspaceWorker({ workspace, readAsset, hosted = true }) {
  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      const path = url.pathname;
      const userId = hosted ? request.headers.get('oai-authenticated-user-id')?.trim() || null : null;
      const identity = userId ? { userId } : null;
      const read = request.method === 'GET' || request.method === 'HEAD';
      const head = request.method === 'HEAD';

      const handle = async () => {
        if (path === '/textbook.pdf') return serveTextbook(request, env);
        if (path === '/api/textbook') return uploadTextbook(request, env);
        if (path.startsWith('/api/') && !read && request.headers.get('Origin') !== url.origin) {
          return json({ error: 'same_origin_required' }, 403);
        }
        if (Number(request.headers.get('Content-Length') || 0) > 400_000) {
          return json({ error: 'request_too_large' }, 413);
        }
        if (path === '/api/session') {
          if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
          const status = await handleGithub(new Request(new URL('/api/github/status', url)), env, identity, workspace);
          const github = await status.json();
          return json({
            signedIn: !!identity,
            userId,
            signInUrl: hosted ? '/signin-with-chatgpt?return_to=%2F' : null,
            githubConfigured: !!github.configured,
          });
        }
        if (path === '/setup/github' && !hosted) {
          return new Response('GitHub sync is available when the workspace is hosted and configured.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
        if (path.startsWith('/api/github/') || path === '/setup/github') {
          return handleGithub(request, env, identity, workspace);
        }
        if (path.startsWith('/api/')) return json({ error: 'not_found' }, 404);
        if (!read) return json({ error: 'method_not_allowed' }, 405);
        let file;
        try { file = decodeURIComponent(path === '/' ? '/index.html' : path); }
        catch { return json({ error: 'invalid_path' }, 400); }
        const asset = await readAsset(file, head);
        if (!asset) return json({ error: 'not_found' }, 404);
        return new Response(head ? null : asset.body, {
          headers: { 'Content-Type': asset.type, 'Cache-Control': 'no-cache' },
        });
      };

      try {
        const response = await handle();
        if (head && response.body) {
          await response.body.cancel();
          return safeResponse(new Response(null, { status: response.status, headers: response.headers }));
        }
        return safeResponse(response);
      } catch (error) {
        console.error('Workspace request failed', request.method, error?.name || 'Error');
        return safeResponse(json({ error: 'workspace_service_unavailable' }, 500));
      }
    },
  };
}
