import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'path';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { db, initDatabase } from './server/db.ts';
import {
  fetchFreeLiveGoldQuote,
  syncFreeGoldCandlesToDb,
} from './server/engines/freeGoldFeedEngine.ts';
import { probeGeminiConnectivity } from './server/engines/geminiEngine.ts';
import {
  initAutonomousSystem,
  stopAutonomousSystem,
} from './server/engines/autonomousLoopEngine.ts';
import { hydrateFromPostgresOnDemand } from './server/persistence/postgresStore.ts';
import { registerApiRoutes } from './server/routes.ts';

async function startServer() {
  initDatabase();
  await hydrateFromPostgresOnDemand(db).catch((err) => {
    console.warn('[Persistence] PostgreSQL startup hydration skipped:', err instanceof Error ? err.message : err);
  });

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  // Register GET /api/health directly on the Express app before any other routes, middleware, or SPA fallback
  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      ok: true,
      status: 'healthy',
      system: 'SUPREME CEO V3.0',
      timestamp: new Date().toISOString(),
    });
  });

  registerApiRoutes(app);

  const httpServer = http.createServer(app);
  const isProd = process.env.NODE_ENV === 'production';
  let vite: ViteDevServer | null = null;

  if (!isProd) {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !disableHmr,
        ws: disableHmr ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  let retriesLeft = 20;

  const listenWithRetry = () => {
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`SUPREME GOLD AI INSTITUTION server running on http://0.0.0.0:${PORT}`);
      void (async () => {
        try {
          const [quote, m15, gemini] = await Promise.all([
            fetchFreeLiveGoldQuote(true),
            syncFreeGoldCandlesToDb('M15', 180),
            probeGeminiConnectivity().catch(() => null),
          ]);
          console.log(
            `[MarketFeed] Startup live XAU/USD quote ($${quote.mid} via ${quote.dataSource}) & ${m15.candlesImported} M15 candles synced. Gemini=${gemini?.connected ? `CONNECTED(${gemini.model})` : 'STANDBY'}.`
          );
        } catch (err) {
          console.warn('[MarketFeed] Startup auto-sync skipped:', err instanceof Error ? err.message : err);
        }
      })();
      initAutonomousSystem();
    });
  };

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && retriesLeft > 0) {
      retriesLeft -= 1;
      console.warn(`Port ${PORT} busy during restart, retrying in 500ms (${retriesLeft} left)...`);
      setTimeout(listenWithRetry, 500);
      return;
    }
    console.error('Server listen error:', err);
    process.exit(1);
  });

  const shutdown = async () => {
    try {
      stopAutonomousSystem();
      if (vite) {
        await vite.close();
      }
      httpServer.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    } catch {
      process.exit(0);
    }
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  listenWithRetry();
}

process.on('unhandledRejection', (reason) => {
  console.warn('[Server] Unhandled promise rejection prevented crash:', reason instanceof Error ? reason.message : reason);
});

process.on('uncaughtException', (err) => {
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === 'EADDRINUSE' || code === 'ECONNRESET' || code === 'EPIPE') {
    console.warn('[Server] Transient socket exception handled:', err.message);
    return;
  }
  console.error('[Server] Uncaught exception:', err);
});

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
