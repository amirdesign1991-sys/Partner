import { handleApiRequest, type AppRuntimeEnv } from './server/api-router.ts';
import { createD1Adapter, type D1DatabaseLike } from './server/db-adapter.ts';
import { ensureDatabaseSchemaAndSeed } from './server/schema.ts';

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv extends AppRuntimeEnv {
  DB: D1DatabaseLike;
  ASSETS: AssetsBinding;
}

let cachedReadyPromise: Promise<string> | null = null;

function getInitPromise(env: WorkerEnv): Promise<string> {
  if (!cachedReadyPromise) {
    const db = createD1Adapter(env.DB);
    cachedReadyPromise = ensureDatabaseSchemaAndSeed(db, env.SESSION_SECRET).catch((err) => {
      cachedReadyPromise = null;
      throw err;
    });
  }
  return cachedReadyPromise;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      try {
        const sessionSecret = await getInitPromise(env);
        const db = createD1Adapter(env.DB);
        const clientIp =
          request.headers.get('cf-connecting-ip') ||
          request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
          'unknown';

        return await handleApiRequest(request, {
          db,
          env,
          sessionSecret,
          clientIp,
        });
      } catch (err) {
        console.error('Worker API error:', err);
        return new Response(JSON.stringify({ error: 'Internal Worker error.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
    }

    const assetRes = await env.ASSETS.fetch(request);
    const headers = new Headers(assetRes.headers);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'no-referrer');
    return new Response(assetRes.body, {
      status: assetRes.status,
      statusText: assetRes.statusText,
      headers,
    });
  },
};
