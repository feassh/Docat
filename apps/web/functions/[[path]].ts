/**
 * Cloudflare Pages Functions Unified Gateway.
 * Routes `/api/*` to the Core API Worker and `/p/*`, `/p-assets/*`, `/sitemap.xml`, `/robots.txt`
 * to the Public Site Worker via zero-latency internal Cloudflare Service Bindings.
 *
 * This enables the ENTIRE Docat full-stack (Web + API + Public SSR + R2 Assets) to run cleanly
 * under a single custom domain — INCLUDING external non-Cloudflare DNS domains (via a single CNAME
 * to `<pages-project>.pages.dev`) with same-origin cookies and zero CORS overhead!
 */

interface FetcherBinding {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

interface PagesGatewayEnv {
  ASSETS: FetcherBinding;
  API_WORKER?: FetcherBinding;
  PUBLIC_WORKER?: FetcherBinding;
}

interface PagesEventContext {
  request: Request;
  env: PagesGatewayEnv;
  next: () => Promise<Response>;
}

const PUBLIC_EXACT_PATHS = new Set(['/sitemap.xml', '/robots.txt']);

function isPublicSitePath(pathname: string): boolean {
  return (
    pathname === '/p' ||
    pathname.startsWith('/p/') ||
    pathname.startsWith('/p-assets/') ||
    PUBLIC_EXACT_PATHS.has(pathname)
  );
}

export async function onRequest(context: PagesEventContext): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const { pathname } = url;

  // 1. Proxy Core API requests via internal Service Binding
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    if (!env.API_WORKER) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: 'SERVICE_BINDING_MISSING',
            message: 'Pages Service Binding API_WORKER is not configured',
          },
        }),
        { status: 502, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
      );
    }
    return env.API_WORKER.fetch(request);
  }

  // 2. Proxy Published Public Pages, Whitelisted R2 Assets & SEO Sitemap
  if (isPublicSitePath(pathname)) {
    if (!env.PUBLIC_WORKER) {
      return new Response('Public Site Worker binding is not configured', { status: 502 });
    }
    return env.PUBLIC_WORKER.fetch(request);
  }

  // 3. Serve Static SPA Assets with fallback to /index.html for client-side routes (e.g. /docs/:id)
  const assetRes = await env.ASSETS.fetch(request);
  if (assetRes.status === 404 && request.method === 'GET') {
    const accept = request.headers.get('Accept') ?? '';
    if (accept.includes('text/html') && !pathname.includes('.')) {
      const indexUrl = new URL('/index.html', url.origin);
      return env.ASSETS.fetch(new Request(indexUrl.toString(), request));
    }
  }
  return assetRes;
}
