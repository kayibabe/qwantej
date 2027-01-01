import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { getHealth, publishRefreshedResults } from './server/api.ts';
import { getApiFootballLimits } from './server/lib/apiFootball.ts';
import { createRateLimiter } from './server/lib/cache.ts';
import { settlePendingResults } from './server/lib/resultSettlement.ts';
import { attachUser, requireAuth, requirePlan, requireSameOrigin } from './server/lib/auth.ts';
import { aiRouter } from './server/routes/ai.ts';
import { analyticsRouter } from './server/routes/analytics.ts';
import { authRouter } from './server/routes/auth.ts';
import { adminUsersRouter } from './server/routes/adminUsers.ts';
import { billingRouter } from './server/routes/billing.ts';
import { alertsRouter } from './server/routes/alerts.ts';
import { fixturesRouter } from './server/routes/fixtures.ts';
import { ledgerRouter } from './server/routes/ledger.ts';
import { ticketsRouter } from './server/routes/tickets.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const RATE_LIMIT_PER_MIN = Number(process.env.API_RATE_LIMIT_PER_MIN) || 60;

const SETTLEMENT_INTERVAL_OVERRIDE = (() => {
  const raw = process.env.QWANTEJ_SETTLEMENT_INTERVAL_MS;
  if (raw === undefined) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
})();
const SETTLEMENT_DISABLED =
  SETTLEMENT_INTERVAL_OVERRIDE === 0 ||
  process.env.QWANTEJ_SETTLEMENT_DISABLED === '1';

let settlementTimer: ReturnType<typeof setTimeout> | null = null;
let settlementRunning = false;

/**
 * Finished matches must settle without waiting for someone to open that
 * matchday. A live fixture is checked every minute; an unresolved feed or a
 * limited plan backs off automatically so the loop cannot exhaust the quota.
 */
function settlementDelayMs(): number {
  if (SETTLEMENT_INTERVAL_OVERRIDE !== null) return SETTLEMENT_INTERVAL_OVERRIDE;
  const limits = getApiFootballLimits();
  if (
    limits?.planHint === 'free-or-limited' ||
    (limits?.requestsRemaining !== null &&
      limits?.requestsRemaining !== undefined &&
      limits.requestsRemaining <= 20)
  ) {
    return 5 * 60_000;
  }
  return 60_000;
}

function scheduleSettlementSweep(): void {
  if (SETTLEMENT_DISABLED) return;
  settlementTimer = setTimeout(() => {
    void runSettlementSweep();
  }, settlementDelayMs());
  settlementTimer.unref?.();
}

async function runSettlementSweep(): Promise<void> {
  if (SETTLEMENT_DISABLED || settlementRunning) return;
  settlementRunning = true;
  const started = Date.now();
  try {
    const result = await settlePendingResults({
      captureClosing: true,
      onFixturesUpdated: publishRefreshedResults,
    });
    if (result.errors.length > 0) {
      console.warn('[settlement] sweep completed with errors', result.errors);
    }
    if (
      result.changedDates.length > 0 ||
      result.settledTickets > 0 ||
      result.closingTickets > 0 ||
      result.o25.files > 0
    ) {
      console.log(
        `[settlement] ${result.changedDates.length} date(s) updated · ` +
          `${result.finished} finished · ${result.voided} void · ` +
          `${result.stillOpen} still open · ${result.requests} request(s) · ` +
          `${result.settledTickets} ledger ticket(s) settled · ` +
          `${result.closingTickets} closing quote(s) refreshed · ` +
          `${result.o25.files} O25 scan file(s) settled · ` +
          `${Date.now() - started}ms`
      );
    }
  } catch (error) {
    console.error('[settlement] sweep failed', error);
  } finally {
    settlementRunning = false;
    scheduleSettlementSweep();
  }
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  // One proxy hop (AI Studio / Cloud Run) so req.ip is the real client.
  app.set('trust proxy', 1);
  // Saved-ticket backups can carry hundreds of slips; other routes stay tiny.
  app.use(express.json({ limit: '1mb' }));
  app.use(attachUser);
  app.use('/api', requireSameOrigin);

  app.get('/api/health', (_req, res) => {
    const result = getHealth();
    res.status(result.status).json(result.body);
  });

  app.use(
    '/api/fixtures',
    createRateLimiter({
      windowMs: 60_000,
      max: RATE_LIMIT_PER_MIN,
      message:
        'Too many slate requests from this device. Please wait a moment before refreshing again.',
    }),
    fixturesRouter
  );

  app.use('/api/auth', createRateLimiter({ windowMs: 60_000, max: 20, message: 'Too many auth attempts. Please wait a moment.' }), authRouter);
  app.use('/api/admin/users', adminUsersRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/alerts', alertsRouter);
  app.use('/api/analytics', analyticsRouter);
  const maybeRequirePro = (req:any,res:any,next:any) => {
    if (process.env.QWANTEJ_AUTH_DISABLED === '1') return next();
    if (!req.user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const rank:any = { free: 0, pro: 1, admin: 2 };
    if ((rank[req.user.role] ?? 0) < 1) { res.status(403).json({ error: 'Pro plan required.', code: 'PLAN_REQUIRED' }); return; }
    next();
  };
  app.use('/api/ai', maybeRequirePro, aiRouter);
  app.use('/api/ledger', ledgerRouter);
  app.use('/api/tickets', ticketsRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Unknown API endpoint.' });
  });

  // Created before Vite so HMR can attach its WebSocket to this server.
  // Listening starts only after all middleware is registered (see below).
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Attach HMR's WebSocket to the Express server instead of letting Vite
        // open its default HMR port (24678). On Windows that port can fall in a
        // reserved/excluded range, which fails with EACCES: permission denied.
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Keep API failures JSON-shaped and avoid leaking stack traces.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const isBodyError = err instanceof SyntaxError && 'body' in (err as object);
    console.error('Unhandled request error:', err);
    res.status(isBodyError ? 400 : 500).json({
      error: isBodyError ? 'Malformed JSON request body.' : 'Internal server error.',
    });
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`QwantEj server listening on http://localhost:${PORT}`);
    if (SETTLEMENT_DISABLED) {
      console.log('[settlement] automatic result settlement is disabled.');
    } else {
      void runSettlementSweep();
    }
  });
}

createServer();
