import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { handleApiRequest } from './server/api-router.ts';
import { createNodeSqliteAdapter } from './server/db-adapter.ts';
import { ensureDatabaseSchemaAndSeed } from './server/schema.ts';

async function bootstrapNodeServer() {
  const dataDir = path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const dbPath = path.join(dataDir, 'hammasir.sqlite');
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  const asyncDb = createNodeSqliteAdapter(sqlite);
  const sessionSecret = await ensureDatabaseSchemaAndSeed(asyncDb, process.env.SESSION_SECRET);

  const app = express();
  app.set('trust proxy', 1);

  // Security headers (preserve iframe compatibility for preview & Telegram Mini App)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use('/api', express.raw({ type: '*/*', limit: '4mb' }), async (req, res) => {
    try {
      const protocol = req.protocol || 'http';
      const host = req.get('host') || '127.0.0.1:3000';
      const fullUrl = `${protocol}://${host}${req.originalUrl}`;

      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers)) {
        if (val === undefined) continue;
        if (Array.isArray(val)) {
          for (const item of val) headers.append(key, item);
        } else {
          headers.set(key, val);
        }
      }

      const method = req.method.toUpperCase();
      const rawBody =
        method !== 'GET' && method !== 'HEAD' && Buffer.isBuffer(req.body) && req.body.length > 0
          ? new Uint8Array(req.body)
          : undefined;

      const webRequest = new Request(fullUrl, {
        method,
        headers,
        body: rawBody,
      });

      const clientIp = (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
      const webResponse = await handleApiRequest(webRequest, {
        db: asyncDb,
        env: {
          ADMIN_PASSCODE: process.env.ADMIN_PASSCODE,
          ADMIN_ALLOWLIST_IDS: process.env.ADMIN_ALLOWLIST_IDS,
          SESSION_SECRET: process.env.SESSION_SECRET,
          TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
          ADMIN_TELEGRAM_CHAT_ID: process.env.ADMIN_TELEGRAM_CHAT_ID,
        },
        sessionSecret,
        clientIp,
      });

      res.status(webResponse.status);
      webResponse.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const buf = Buffer.from(await webResponse.arrayBuffer());
      res.send(buf);
    } catch (err) {
      console.error('Express /api bridge error:', err);
      res.status(500).json({ error: 'Internal server error.' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  const port = isProd ? Number(process.env.PORT) || 3000 : 3000;

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

bootstrapNodeServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
