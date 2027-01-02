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
import { syncEmp005StrategiesToCanonicalRegistry } from './server/engines/strategicResearchOrchestrator.ts';
import {
  closePostgresPool,
  flushPostgresSync,
  getPostgresPoolHealth,
  hydrateFromPostgresOnDemand,
  isPostgresConfigured,
} from './server/persistence/postgresStore.ts';
import { assertProductionSessionSecret } from './server/auth.ts';
import { registerApiRoutes } from './server/routes.ts';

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
assertProductionSessionSecret();

type StageStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'SKIPPED' | 'FAILED';

let startupHydrationStatus: 'PENDING' | 'RUNNING' | 'HYDRATED' | 'SKIPPED_NOT_CONFIGURED' | 'FAILED' = 'PENDING';
let startupHydrationError: string | null = null;
let schemaBootstrapStatus: 'PENDING' | 'READY' | 'DEGRADED' = 'PENDING';
let marketFeedStatus: StageStatus = 'PENDING';
let autonomousStatus: StageStatus = 'PENDING';
let startupStartedAtMs = Date.now();
let startupCompletedAtMs: number | null = null;
let isShuttingDown = false;
let resolveHydrationBarrier: (() => void) | null = null;
let hydrationBarrierPromise: Promise<void> | null = null;

function toMb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

function getLiveMemorySnapshot() {
  const mu = process.memoryUsage();
  return {
    rssMb: toMb(mu.rss),
    heapUsedMb: toMb(mu.heapUsed),
    heapTotalMb: toMb(mu.heapTotal),
    externalMb: toMb(mu.external),
    arrayBuffersMb: toMb(mu.arrayBuffers),
  };
}

function computeReadiness(pgConfigured: boolean): 'INITIALIZING' | 'READY' | 'DEGRADED' | 'SQLITE_ONLY' {
  if (startupHydrationStatus === 'PENDING' || startupHydrationStatus === 'RUNNING') {
    return 'INITIALIZING';
  }
  if (schemaBootstrapStatus === 'PENDING') {
    return 'INITIALIZING';
  }
  if (!pgConfigured) {
    return schemaBootstrapStatus === 'DEGRADED' ? 'DEGRADED' : 'SQLITE_ONLY';
  }
  if (startupHydrationStatus === 'FAILED' || schemaBootstrapStatus === 'DEGRADED') {
    return 'DEGRADED';
  }
  if (marketFeedStatus === 'PENDING' || marketFeedStatus === 'RUNNING' || autonomousStatus === 'PENDING' || autonomousStatus === 'RUNNING') {
    return 'INITIALIZING';
  }
  return 'READY';
}

function buildHealthPayload() {
  db.prepare('SELECT 1').get();
  const pgConfigured = isPostgresConfigured();
  const postgresqlStatus = !pgConfigured
    ? 'not_configured'
    : startupHydrationStatus === 'HYDRATED'
      ? 'hydrated_dual_persistence'
      : startupHydrationStatus === 'FAILED'
        ? 'fallback_sqlite_only'
        : startupHydrationStatus === 'RUNNING'
          ? 'hydrating'
          : 'pending';
  const readiness = computeReadiness(pgConfigured);
  return {
    status: readiness === 'DEGRADED' ? 'degraded' : readiness === 'INITIALIZING' ? 'initializing' : 'healthy',
    readiness,
    database: 'connected',
    sqlite: 'connected',
    postgresql: postgresqlStatus,
    storageMode: pgConfigured ? 'DUAL_PERSISTENCE_CONFIGURED' : 'SQLITE_ONLY',
    startupHydrationStatus,
    startupHydrationError,
    stages: {
      sqlite: 'CONNECTED',
      schemas: schemaBootstrapStatus,
      postgresHydration: startupHydrationStatus,
      marketFeedSync: marketFeedStatus,
      autonomousSystem: autonomousStatus,
    },
    startupDurationMs: startupCompletedAtMs !== null ? startupCompletedAtMs - startupStartedAtMs : Date.now() - startupStartedAtMs,
    uptimeSec: Math.round(process.uptime() * 100) / 100,
    memory: getLiveMemorySnapshot(),
    postgres: pgConfigured ? getPostgresPoolHealth() : null,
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
      readiness: 'DEGRADED',
      database: 'disconnected',
      sqlite: 'disconnected',
      postgresql: isPostgresConfigured() ? 'not_verified' : 'not_configured',
      memory: getLiveMemorySnapshot(),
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
      readiness: 'DEGRADED',
      database: 'disconnected',
      sqlite: 'disconnected',
      postgresql: isPostgresConfigured() ? 'not_verified' : 'not_configured',
      memory: getLiveMemorySnapshot(),
      timestamp: new Date().toISOString(),
    });
  }
});

async function startServer() {
  startupStartedAtMs = Date.now();
  initDatabase();
  const schemaBootstrap = ensureAllEmployeeSchemas();
  if (schemaBootstrap.failed.length > 0) {
    schemaBootstrapStatus = 'DEGRADED';
    console.warn(
      `[SchemaBootstrap] ${schemaBootstrap.failed.length} module schema(s) reported init errors:`,
      schemaBootstrap.failed.map((f) => `${f.module}: ${f.error}`).join('; ')
    );
  } else {
    schemaBootstrapStatus = 'READY';
  }
  if (!isPostgresConfigured()) {
    startupHydrationStatus = 'SKIPPED_NOT_CONFIGURED';
    startupHydrationError = null;
    hydrationBarrierPromise = null;
    resolveHydrationBarrier = null;
  } else {
    startupHydrationStatus = 'PENDING';
    startupHydrationError = null;
    hydrationBarrierPromise = new Promise<void>((resolve) => {
      resolveHydrationBarrier = resolve;
    });
  }

  app.set('trust proxy', 1);
  app.use(
    express.json({
      limit: '5mb',
      verify: (req, _res, buf) => {
        const url = String((req as { originalUrl?: string; url?: string }).originalUrl || req.url || '');
        if (url.startsWith('/api/research/external-results/import')) {
          (req as { rawBody?: string }).rawBody = buf.toString('utf8');
        }
      },
    })
  );

  app.locals.isStartupHydrationPending = () =>
    isPostgresConfigured() && (startupHydrationStatus === 'PENDING' || startupHydrationStatus === 'RUNNING');

  // Prevent cold-boot API requests (/api/auth/session/restore, /api/dashboard, etc.) from racing ahead
  // of Stage 1 PostgreSQL hydration on ephemeral Render containers. /health & /api/health bypass this above.
  app.use('/api', async (_req, _res, next) => {
    if (
      hydrationBarrierPromise &&
      isPostgresConfigured() &&
      (startupHydrationStatus === 'PENDING' || startupHydrationStatus === 'RUNNING')
    ) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        hydrationBarrierPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 30_000);
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    next();
  });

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

  const clearStartupTimers = () => {
    // Immediate cooperative startup requires no artificial delay timers
  };

  const runDeferredHydration = async () => {
    if (!isPostgresConfigured() || isShuttingDown) return;
    startupHydrationStatus = 'RUNNING';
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
    } finally {
      if (resolveHydrationBarrier) {
        resolveHydrationBarrier();
        resolveHydrationBarrier = null;
      }
    }
  };

  const runStartupPipeline = async () => {
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (isShuttingDown) {
        if (resolveHydrationBarrier) {
          resolveHydrationBarrier();
          resolveHydrationBarrier = null;
        }
        return;
      }

      // Stage 1: PostgreSQL streaming hydration (when configured) so API requests see restored state
      if (isPostgresConfigured()) {
        await runDeferredHydration();
      } else if (resolveHydrationBarrier) {
        resolveHydrationBarrier();
        resolveHydrationBarrier = null;
      }
      if (isShuttingDown) return;

      // Stage 2 & Stage 3 readiness: execute market feed quote, MTF candle sync, and Gemini check concurrently
      marketFeedStatus = 'RUNNING';
      autonomousStatus = 'RUNNING';

      const [quoteRes, mtfSyncRes, geminiRes] = await Promise.allSettled([
        getUnifiedXauusdQuote({ forceRefresh: true }),
        syncUnifiedXauusdTimeframes({ timeframes: ['M15', 'H1', 'H4'], count: 200 }),
        probeGeminiConnectivity(),
      ]);

      if (quoteRes.status === 'fulfilled' && mtfSyncRes.status === 'fulfilled') {
        const quote = quoteRes.value;
        const importedSummary = mtfSyncRes.value.results
          .map((r) => `${r.timeframe}:${r.candlesImported}`)
          .join(',');
        console.log(
          `[MarketFeed] Unified XAUUSD active ($${quote.mid} via ${quote.dataSource}, live=${quote.isLive}, fallback=${quote.fallbackActive}) | Synced [${importedSummary}].`
        );
        if (!isShuttingDown) {
          startUnifiedMarketAutoRefresh(60_000);
        }
        marketFeedStatus = 'COMPLETED';
      } else {
        marketFeedStatus = 'FAILED';
        const reason = quoteRes.status === 'rejected' ? quoteRes.reason : (mtfSyncRes as PromiseRejectedResult).reason;
        console.warn('[MarketFeed] Startup auto-sync skipped:', reason instanceof Error ? reason.message : reason);
      }

      if (isShuttingDown) return;

      const gemini = geminiRes.status === 'fulfilled' ? geminiRes.value : null;
      console.log(`[Startup] Gemini=${gemini?.connected ? `CONNECTED(${gemini.model})` : 'STANDBY'}.`);

      try {
        initAutonomousSystem();
        autonomousStatus = 'COMPLETED';
      } catch (err) {
        autonomousStatus = 'FAILED';
        console.warn('[Startup] Autonomous initialization warning:', err instanceof Error ? err.message : err);
      }

      try {
        syncEmp005StrategiesToCanonicalRegistry('SYSTEM_BOOT');
      } catch (err) {
        console.warn('[Startup] EMP-005 strategy registry sync warning:', err instanceof Error ? err.message : err);
      }

      startupCompletedAtMs = Date.now();
      const mem = getLiveMemorySnapshot();
      console.log(
        `[Startup] Pipeline complete in ${startupCompletedAtMs - startupStartedAtMs}ms | readiness=${computeReadiness(isPostgresConfigured())} | rss=${mem.rssMb}MB heap=${mem.heapUsedMb}/${mem.heapTotalMb}MB ext=${mem.externalMb}MB`
      );
    } catch (err) {
      startupCompletedAtMs = Date.now();
      console.warn('[Startup] Startup pipeline error:', err instanceof Error ? err.message : err);
    }
  };

  let startupScheduled = false;
  const listenWithRetry = () => {
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`SUPREME GOLD AI INSTITUTION server running on http://0.0.0.0:${PORT}`);
      if (startupScheduled) return;
      startupScheduled = true;
      void runStartupPipeline();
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
      clearStartupTimers();
      if (resolveHydrationBarrier) {
        resolveHydrationBarrier();
        resolveHydrationBarrier = null;
      }
      stopUnifiedMarketAutoRefresh();
      stopAutonomousSystem();
      if (startupHydrationStatus !== 'PENDING' && startupHydrationStatus !== 'RUNNING') {
        await flushPostgresSync(db, 4000).catch((err) => {
          console.warn('[Server] PostgreSQL shutdown flush warning:', err instanceof Error ? err.message : err);
        });
      }
      await closePostgresPool().catch((err) => {
        console.warn('[Server] PostgreSQL pool close warning:', err instanceof Error ? err.message : err);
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
