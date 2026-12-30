import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { HttpError, RelayQEngine } from './server/engine.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

const engine = new RelayQEngine();
const CONSOLE_COOKIE_NAME = 'relayq_console_sid';
const CONSOLE_SESSION_TOKEN = crypto.randomBytes(32).toString('hex');

function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function timingSafeEquals(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr, 'utf8');
  const b = Buffer.from(bStr, 'utf8');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

// Correlation ID middleware + HttpOnly console cookie for same-origin HTML loads
app.use((req: Request, res: Response, next: NextFunction) => {
  const incoming = req.header('X-Request-Id');
  const reqId = incoming && incoming.trim() ? incoming.trim() : crypto.randomUUID();
  res.setHeader('X-Request-Id', reqId);
  (req as Request & { requestId?: string }).requestId = reqId;

  if (req.method === 'GET' && !req.path.startsWith('/api/') && !req.path.includes('.')) {
    const isHttps = req.secure || req.header('x-forwarded-proto') === 'https';
    res.cookie(CONSOLE_COOKIE_NAME, CONSOLE_SESSION_TOKEN, {
      httpOnly: true,
      sameSite: isHttps ? 'none' : 'lax',
      secure: isHttps,
      path: '/',
    });
  }
  next();
});

// Constant-time API key auth (external callers) OR HttpOnly console session cookie (embedded UI)
function requireAuth(req: Request, res: Response, next: NextFunction) {
  const presentedKey = req.header('X-API-Key') || '';
  if (timingSafeEquals(presentedKey, engine.config.apiKey)) {
    return next();
  }
  const cookieToken = parseCookieValue(req.header('cookie'), CONSOLE_COOKIE_NAME) || '';
  if (timingSafeEquals(cookieToken, CONSOLE_SESSION_TOKEN)) {
    return next();
  }
  return res.status(401).json({
    error: 'unauthorized',
    message: 'Missing or invalid X-API-Key header',
    requestId: (req as Request & { requestId?: string }).requestId,
  });
}

// Fail-open Redis fixed-window rate limiter on mutating API routes
function rateLimit(req: Request, res: Response, next: NextFunction) {
  const rl = engine.checkRateLimit(req.ip || 'local');
  res.setHeader('X-RateLimit-Status', rl.status);
  res.setHeader('X-RateLimit-Limit', String(rl.limit));
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
  if (!rl.allowed) {
    return res.status(429).json({
      error: 'rate_limited',
      message: 'Too many requests in current minute window',
    });
  }
  return next();
}

function getRequestId(req: Request): string | undefined {
  return (req as Request & { requestId?: string }).requestId;
}

// Health & Prometheus (unauthenticated like Spring Boot Actuator)
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'UP',
    redis: engine.redisOnline ? 'UP' : 'DOWN (fail-open active)',
    workers: engine.listWorkers().map((w) => ({ id: w.id, state: w.state })),
  });
});

app.get('/api/v1/prometheus', (_req, res) => {
  res.type('text/plain').send(engine.getPrometheusText());
});

// Live state snapshot for the console UI
app.get('/api/v1/state', requireAuth, (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
  res.json(engine.getSnapshot(status));
});

// Jobs API
app.post('/api/v1/jobs', requireAuth, rateLimit, (req, res, next) => {
  try {
    const body = req.body ?? {};
    const headerKey = req.header('Idempotency-Key');
    const result = engine.submitJob({
      type: String(body.type || ''),
      payload: body.payload,
      priority: body.priority,
      maxAttempts: body.maxAttempts,
      runAt: body.runAt ? Date.parse(body.runAt) : undefined,
      idempotencyKey: headerKey && headerKey.trim() ? headerKey : body.idempotencyKey,
      requestId: getRequestId(req),
    });
    res
      .status(result.deduplicated ? 200 : 202)
      .setHeader('X-Idempotent-Replay', String(result.deduplicated))
      .json(result.job);
  } catch (err) {
    next(err);
  }
});

app.get('/api/v1/jobs', requireAuth, (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
  res.json(engine.listJobs(status));
});

app.get('/api/v1/jobs/:id', requireAuth, (req, res, next) => {
  try {
    res.json(engine.getJob(req.params.id));
  } catch (err) {
    next(err);
  }
});

app.get('/api/v1/jobs/:id/events', requireAuth, (req, res, next) => {
  try {
    res.json(engine.getJobEvents(req.params.id));
  } catch (err) {
    next(err);
  }
});

app.post('/api/v1/jobs/:id/cancel', requireAuth, (req, res, next) => {
  try {
    res.json(engine.cancelJob(req.params.id));
  } catch (err) {
    next(err);
  }
});

// Workflows API
app.post('/api/v1/workflows', requireAuth, rateLimit, (req, res, next) => {
  try {
    const body = req.body ?? {};
    const headerKey = req.header('Idempotency-Key');
    const result = engine.submitWorkflow({
      name: String(body.name || ''),
      steps: Array.isArray(body.steps) ? body.steps : [],
      idempotencyKey: headerKey && headerKey.trim() ? headerKey : body.idempotencyKey,
      requestId: getRequestId(req),
    });
    res
      .status(result.deduplicated ? 200 : 202)
      .setHeader('X-Idempotent-Replay', String(result.deduplicated))
      .json(result);
  } catch (err) {
    next(err);
  }
});

app.get('/api/v1/workflows', requireAuth, (_req, res) => {
  res.json(engine.listWorkflows());
});

app.post('/api/v1/workflows/:id/cancel', requireAuth, (req, res, next) => {
  try {
    res.json(engine.cancelWorkflow(req.params.id));
  } catch (err) {
    next(err);
  }
});

// Dead-letter queue API
app.get('/api/v1/dlq', requireAuth, (_req, res) => {
  res.json(engine.listJobs('DEAD_LETTER'));
});

app.post('/api/v1/dlq/:id/replay', requireAuth, (req, res, next) => {
  try {
    res.json(engine.replayDeadLetter(req.params.id));
  } catch (err) {
    next(err);
  }
});

// Fake payment service ledger API
app.get('/api/v1/fake-payments', requireAuth, (_req, res) => {
  res.json(engine.listPayments());
});

app.post('/api/v1/fake-payments/charge', requireAuth, (req, res, next) => {
  try {
    const body = req.body ?? {};
    const result = engine.chargePayment({
      idempotencyKey: String(body.idempotencyKey || ''),
      customerId: String(body.customerId || 'cust-manual'),
      amountCents: Number(body.amountCents || 0),
      currency: body.currency ? String(body.currency) : 'USD',
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Fault injection & cluster control API (prototype console controls)
app.post('/api/v1/workers/:id/:action', requireAuth, (req, res, next) => {
  try {
    const action = req.params.action as 'kill' | 'freeze' | 'drain' | 'start';
    if (!['kill', 'freeze', 'drain', 'start'].includes(action)) {
      throw new HttpError(400, 'bad_request', `Unsupported worker action: ${action}`);
    }
    const freezeMs = req.body?.freezeMs ? Number(req.body.freezeMs) : 9500;
    res.json(engine.controlWorker(req.params.id, action, freezeMs));
  } catch (err) {
    next(err);
  }
});

app.post('/api/v1/redis/toggle', requireAuth, (req, res) => {
  const online = Boolean(req.body?.online);
  engine.setRedisOnline(online);
  res.json({ redisOnline: engine.redisOnline });
});

app.post('/api/v1/reset', requireAuth, (_req, res) => {
  engine.resetStore();
  res.json({ ok: true });
});

// Error handler
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: err.code,
      message: err.message,
      requestId: getRequestId(req),
      timestamp: new Date().toISOString(),
    });
  }
  console.error('Unhandled API error:', err);
  return res.status(500).json({
    error: 'internal_error',
    message: err instanceof Error ? err.message : 'Unexpected server error',
    requestId: getRequestId(req),
  });
});

async function start() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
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

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`RelayQ working prototype listening on http://localhost:${PORT}`);
  });

  const shutdown = () => {
    engine.stopAll();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
