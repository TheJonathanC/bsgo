import { defineConfig, Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';

type WebHandlerModule = {
  GET?: (req: Request) => Promise<Response>;
  POST?: (req: Request) => Promise<Response>;
  PUT?: (req: Request) => Promise<Response>;
  DELETE?: (req: Request) => Promise<Response>;
};

/**
 * Mounts the exact Vercel /api/* Web-Standard handlers inside Vite's local dev server
 * so multi-tab WebRTC multiplayer works identically in `npm run dev` and on Vercel.
 */
function localVercelApiPlugin(): Plugin {
  return {
    name: 'bsgo-local-api',
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const rawUrl = req.url ?? '';
        const pathname = rawUrl.split('?')[0] ?? '';
        if (!pathname.startsWith('/api/')) {
          next();
          return;
        }

        const route = pathname.slice('/api/'.length);
        const allowedRoutes = new Set(['room', 'join', 'signal', 'turn']);
        if (!allowedRoutes.has(route)) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Unknown API route' }));
          return;
        }

        try {
          const mod = (await server.ssrLoadModule(`/api/${route}.ts`)) as WebHandlerModule;
          const method = (req.method ?? 'GET').toUpperCase() as keyof WebHandlerModule;
          const handler = mod[method];
          if (!handler) {
            res.statusCode = 405;
            res.end(JSON.stringify({ error: `Method ${method} not allowed` }));
            return;
          }

          const chunks: Buffer[] = [];
          if (method !== 'GET' && method !== 'HEAD') {
            for await (const chunk of req) {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
          }

          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === 'string') headers.set(k, v);
            else if (Array.isArray(v)) headers.set(k, v.join(', '));
          }

          const fullUrl = `http://${req.headers.host ?? 'localhost:5173'}${rawUrl}`;
          const webReq = new Request(fullUrl, {
            method,
            headers,
            body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
          });

          const webRes = await handler(webReq);
          res.statusCode = webRes.status;
          webRes.headers.forEach((value, key) => res.setHeader(key, value));
          const buf = Buffer.from(await webRes.arrayBuffer());
          res.end(buf);
        } catch (err) {
          console.error('[bsgo-local-api]', err);
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Local API handler error' }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [localVercelApiPlugin()],
});
