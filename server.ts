import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'path';
import type { ViteDevServer } from 'vite';
import { db, initDatabase } from './server/db.ts';
import { ensureAllEmployeeSchemas } from './server/bootstrap/ensureAllEmployeeSchemas.ts';
import {
  getUnifiedXauusdQuote,
  startUnifiedMarketAutoRefresh,
  stopUnifiedMarketAutoRefresh,
  syncUnifiedXauusdTimeframes,
} from './server/engines/unifiedMarketDataHub.ts';
import { probeGeminiConnectivity } from './server/engines/geminiEngine.ts';
import {
  initAutonomousSystem,
  stopAutonomousSystem,
} from './server/engines/autonomousLoopEngine.ts';
import {
  flushPostgresSync,
  hydrateFromPostgresOnDemand,
  isPostgresConfigured,
} from './server/persistence/postgresStore.ts';
import { requireAuth, requirePermission } from './server/auth.ts';
import { mindStatusHandler, registerApiRoutes } from './server/routes.ts';

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  if (process.env.NODE_ENV === 'production' && isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET?.trim()) {
  console.warn('[Security] WARNING: SESSION_SECRET env var is unset in production. Set a strong SESSION_SECRET in Render environment settings.');
}

let startupHydrationStatus: 'PENDING' | 'HYDRATED' | 'SKIPPED_NOT_CONFIGURED' | 'FAILED' = 'PENDING';
let startupHydrationError: string | null = null;
let isShuttingDown = false;

function buildHealthPayload() {
  db.prepare('SELECT 1').get();
  const pgConfigured = isPostgresConfigured();
  const postgresqlStatus = !pgConfigured
    ? 'not_configured'
    : startupHydrationStatus === 'HYDRATED'
      ? 'hydrated_dual_persistence'
      : startupHydrationStatus === 'FAILED'
        ? 'fallback_sqlite_only'
        : 'not_verified';
  return {
    status: 'healthy',
    database: 'connected',
    sqlite: 'connected',
    postgresql: postgresqlStatus,
    storageMode: pgConfigured ? 'DUAL_PERSISTENCE_CONFIGURED' : 'SQLITE_ONLY',
    startupHydrationStatus,
    startupHydrationError,
    timestamp: new Date().toISOString(),
  };
}

// Register GET /health and GET /api/health at the top of the main server before any global middleware, 404 handler, or SPA fallback
app.get('/health', (_req, res) => {
  try {
    res.status(200).json(buildHealthPayload());
  } catch {
    res.status(500).json({
      status: 'unhealthy',
      database: 'disconnected',
      sqlite: 'disconnected',
      postgresql: isPostgresConfigured() ? 'not_verified' : 'not_configured',
      timestamp: new Date().toISOString(),
    });
  }
});

app.get('/api/health', (_req, res) => {
  try {
    res.status(200).json(buildHealthPayload());
  } catch {
    res.status(500).json({
      status: 'unhealthy',
      database: 'disconnected',
      sqlite: 'disconnected',
      postgresql: isPostgresConfigured() ? 'not_verified' : 'not_configured',
      timestamp: new Date().toISOString(),
    });
  }
});

app.get('/api/mind/status', requireAuth, requirePermission('manage_memory'), mindStatusHandler);

async function startServer() {
  initDatabase();
  const schemaBootstrap = ensureAllEmployeeSchemas();
  if (schemaBootstrap.failed.length > 0) {
    console.warn(
      `[SchemaBootstrap] ${schemaBootstrap.failed.length} module schema(s) reported init errors:`,
      schemaBootstrap.failed.map((f) => `${f.module}: ${f.error}`).join('; ')
    );
  }
  if (!isPostgresConfigured()) {
    startupHydrationStatus = 'SKIPPED_NOT_CONFIGURED';
    startupHydrationError = null;
  } else {
    try {
      const hyd = await hydrateFromPostgresOnDemand(db);
      if (hyd && typeof hyd === 'object' && 'hydrated' in hyd && hyd.hydrated) {
        startupHydrationStatus = 'HYDRATED';
        startupHydrationError = null;
      } else {
        startupHydrationStatus = 'FAILED';
        startupHydrationError =
          hyd && typeof hyd === 'object' && 'reason' in hyd && hyd.reason
            ? String(hyd.reason)
            : 'Startup PostgreSQL hydration did not complete; running on local SQLite.';
        console.warn('[Persistence] PostgreSQL startup hydration incomplete:', startupHydrationError);
      }
    } catch (err) {
      startupHydrationStatus = 'FAILED';
      startupHydrationError = err instanceof Error ? err.message : String(err);
      console.warn('[Persistence] PostgreSQL startup hydration failed:', startupHydrationError);
    }
  }

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  registerApiRoutes(app);

  const httpServer = http.createServer(app);
  // Keep Node idle keep-alive sockets open longer than Render/reverse-proxy pooled connections (prevents intermittent 502 ECONNRESET on POST).
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  const isProd = process.env.NODE_ENV === 'production';
  let vite: ViteDevServer | null = null;

  if (!isProd) {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const { createServer: createViteServer } = await import('vite');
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

  const portArgIdx = process.argv.indexOf('--port');
  const rawPortArg = portArgIdx !== -1 && process.argv[portArgIdx + 1] ? Number(process.argv[portArgIdx + 1]) : NaN;
  const portFromArg = Number.isFinite(rawPortArg) && rawPortArg > 0 ? rawPortArg : null;
  const envPort = Number(process.env.PORT);
  const PORT = portFromArg ?? (Number.isFinite(envPort) && envPort > 0 ? envPort : 3000);
  let retriesLeft = 20;

  const listenWithRetry = () => {
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`SUPREME GOLD AI INSTITUTION server running on http://0.0.0.0:${PORT}`);
      void (async () => {
        try {
          const [quote, mtfSync, gemini] = await Promise.all([
            getUnifiedXauusdQuote({ forceRefresh: true }),
            syncUnifiedXauusdTimeframes({ timeframes: ['M15', 'H1', 'H4'], count: 240 }),
            probeGeminiConnectivity().catch(() => null),
          ]);
          const importedSummary = mtfSync.results
            .map((r) => `${r.timeframe}:${r.candlesImported}`)
            .join(',');
          console.log(
            `[MarketFeed] Unified XAUUSD active ($${quote.mid} via ${quote.dataSource}, live=${quote.isLive}, fallback=${quote.fallbackActive}) | Synced [${importedSummary}]. Gemini=${gemini?.connected ? `CONNECTED(${gemini.model})` : 'STANDBY'}.`
          );
          startUnifiedMarketAutoRefresh(60_000);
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
    if (isShuttingDown) return;
    isShuttingDown = true;
    try {
      console.log('[Server] Shutdown signal received, flushing PostgreSQL sync...');
      stopUnifiedMarketAutoRefresh();
      stopAutonomousSystem();
      await flushPostgresSync(db, 4000).catch((err) => {
        console.warn('[Server] PostgreSQL shutdown flush warning:', err instanceof Error ? err.message : err);
      });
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
