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
import {
  flushPostgresSync,
  hydrateFromPostgresOnDemand,
  getPostgresPool,
  isPostgresConfigured,
} from './server/persistence/postgresStore.ts';
import { registerApiRoutes } from './server/routes.ts';

const app = express();

// Register GET /health and GET /api/health at the top of the main server before any global middleware, 404 handler, or SPA fallback
app.get('/health', (_req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.status(200).json({
      status: 'healthy',
      database: 'connected',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({
      status: 'unhealthy',
      database: 'disconnected',
      timestamp: new Date().toISOString(),
    });
  }
});

app.get('/api/health', (_req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.status(200).json({
      status: 'healthy',
      database: 'connected',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({
      status: 'unhealthy',
      database: 'disconnected',
      timestamp: new Date().toISOString(),
    });
  }
});

app.get('/api/mind/status', async (_req, res) => {
  const minds = ['CEO-001', 'MGR-001', 'MGR-002', 'EMP-005', 'EMP-006', 'EMP-007'];
  let dataSource = 'SQLITE';
  let pgPool: any = null;

  try {
    if (isPostgresConfigured()) {
      pgPool = await getPostgresPool();
      if (pgPool) {
        dataSource = 'POSTGRESQL';
      }
    }
  } catch {
    dataSource = 'SQLITE';
  }

  const results: Record<string, any> = {};

  for (const mindId of minds) {
    let activeVersion: string | null = null;
    let latestShadowVersion: string | null = null;
    let activeEvalsCount = 0;
    let shadowEvalsCount = 0;
    let comparisonsCount = 0;

    try {
      if (dataSource === 'POSTGRESQL' && pgPool) {
        const activeRes = await pgPool.query(
          `SELECT version_number FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'ACTIVE' ORDER BY version_number DESC LIMIT 1`,
          [mindId]
        );
        if (activeRes.rows.length > 0) activeVersion = `v${activeRes.rows[0].version_number}`;

        const shadowRes = await pgPool.query(
          `SELECT version_number FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'SHADOW' ORDER BY version_number DESC LIMIT 1`,
          [mindId]
        );
        if (shadowRes.rows.length > 0) latestShadowVersion = `v${shadowRes.rows[0].version_number}`;

        const evalsRes = await pgPool.query(
          `SELECT evaluation_mode, COUNT(*) as cnt FROM pg_mind_reward_evaluations WHERE mind_id = $1 GROUP BY evaluation_mode`,
          [mindId]
        );
        for (const row of evalsRes.rows) {
          const mode = String(row.evaluation_mode || '').toUpperCase();
          const cnt = Number(row.cnt || 0);
          if (mode === 'ACTIVE') activeEvalsCount = cnt;
          else shadowEvalsCount += cnt;
        }

        const cmpRes = await pgPool.query(
          `SELECT COUNT(*) as cnt FROM pg_mind_shadow_comparisons WHERE mind_id = $1`,
          [mindId]
        );
        comparisonsCount = Number(cmpRes.rows[0]?.cnt || 0);
      } else {
        const activeRow = db.prepare(
          `SELECT version_number FROM pg_mind_weight_versions WHERE mind_id = ? AND status = 'ACTIVE' ORDER BY version_number DESC LIMIT 1`
        ).get(mindId) as { version_number?: number } | undefined;
        if (activeRow?.version_number) activeVersion = `v${activeRow.version_number}`;

        const shadowRow = db.prepare(
          `SELECT version_number FROM pg_mind_weight_versions WHERE mind_id = ? AND status = 'SHADOW' ORDER BY version_number DESC LIMIT 1`
        ).get(mindId) as { version_number?: number } | undefined;
        if (shadowRow?.version_number) latestShadowVersion = `v${shadowRow.version_number}`;

        const evalsRows = db.prepare(
          `SELECT evaluation_mode, COUNT(*) as cnt FROM pg_mind_reward_evaluations WHERE mind_id = ? GROUP BY evaluation_mode`
        ).all(mindId) as Array<{ evaluation_mode?: string; cnt: number }>;
        for (const row of evalsRows) {
          const mode = String(row.evaluation_mode || '').toUpperCase();
          const cnt = Number(row.cnt || 0);
          if (mode === 'ACTIVE') activeEvalsCount = cnt;
          else shadowEvalsCount += cnt;
        }

        const cmpRow = db.prepare(
          `SELECT COUNT(*) as cnt FROM pg_mind_shadow_comparisons WHERE mind_id = ?`
        ).get(mindId) as { cnt: number } | undefined;
        comparisonsCount = Number(cmpRow?.cnt || 0);
      }
    } catch {
      // fallback
    }

    const totalEvals = activeEvalsCount + shadowEvalsCount;
    const remainingEvals = Math.max(0, 15 - totalEvals);
    const remainingComparisons = Math.max(0, 10 - comparisonsCount);
    const conditionsMet = totalEvals >= 15 && comparisonsCount >= 10;

    results[mindId] = {
      activeVersion: activeVersion ?? 'v1 (Baseline)',
      latestShadowVersion: latestShadowVersion ?? 'None',
      activeEvaluationsCount: activeEvalsCount,
      shadowEvaluationsCount: shadowEvalsCount,
      totalEvaluationsCount: totalEvals,
      shadowComparisonsCount: comparisonsCount,
      thresholds: {
        requiredEvaluations: 15,
        requiredComparisons: 10,
        remainingEvaluations: remainingEvals,
        remainingComparisons,
        conditionsMet,
      },
    };
  }

  res.status(200).json({
    dataSource,
    timestamp: new Date().toISOString(),
    minds: results,
  });
});

async function startServer() {
  initDatabase();
  await hydrateFromPostgresOnDemand(db).catch((err) => {
    console.warn('[Persistence] PostgreSQL startup hydration skipped:', err instanceof Error ? err.message : err);
  });

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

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

  const PORT = Number(process.env.PORT) || 3000;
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
      console.log('[Server] Shutdown signal received, flushing PostgreSQL sync...');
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
