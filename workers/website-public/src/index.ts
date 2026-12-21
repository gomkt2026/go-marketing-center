interface Env {
  APP_ORIGIN: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 });
    }
    const target = new URL('/api/public/site', env.APP_ORIGIN);
    target.searchParams.set('host', url.hostname);
    target.searchParams.set('path', url.pathname);
    const upstream = await fetch(target.toString(), {
      headers: { 'User-Agent': request.headers.get('User-Agent') ?? 'go-website-public' },
      cf: { cacheTtl: 60, cacheEverything: true },
    } as RequestInit);
    const headers = new Headers(upstream.headers);
    headers.set('X-Powered-By', 'GO Website Studio');
    return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers });
  },
};
