import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  CreateGroupSchema,
  PostExpenseSchema,
  PostReversalSchema,
} from '../shared/contracts.js';
import { IdempotencyMismatchError, SplitFairPgRepository } from './pgRepository.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function createApp(options: {
  seedDefault?: boolean;
  rateLimitMax?: number;
} = {}): Promise<{ app: Express; repo: SplitFairPgRepository }> {
  const repo = await SplitFairPgRepository.create(options.seedDefault !== false);
  const app = express();

  const rateLimitMax = options.rateLimitMax ?? 90;
  const ipBuckets = new Map<string, { count: number; resetAt: number }>();

  app.disable('x-powered-by');

  app.use((req: Request, res: Response, next: NextFunction) => {
    const correlationId = `corr_${crypto.randomBytes(6).toString('hex')}`;
    (req as Request & { correlationId: string }).correlationId = correlationId;
    res.setHeader('X-Correlation-Id', correlationId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline';"
    );
    next();
  });

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const correlationId = (req as Request & { correlationId: string }).correlationId;
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const bucket = ipBuckets.get(ip);
    if (!bucket || now >= bucket.resetAt) {
      ipBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    bucket.count += 1;
    if (bucket.count > rateLimitMax) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many requests. Please retry shortly.',
        correlationId,
      });
      return;
    }
    next();
  });

  app.use(
    express.json({
      limit: '16kb',
      verify: (_req, _res, buf) => {
        const raw = buf.toString('utf8');
        if (
          raw.includes('"__proto__"') ||
          raw.includes('"constructor"') ||
          raw.includes('"prototype"')
        ) {
          const err = new Error('DANGEROUS_JSON_KEY') as Error & { status?: number };
          err.status = 400;
          throw err;
        }
      },
    })
  );

  function requireIdempotencyKey(req: Request, res: Response): string | null {
    const key = req.header('Idempotency-Key')?.trim() ?? '';
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(key)) {
      const correlationId = (req as Request & { correlationId: string }).correlationId;
      res.status(400).json({
        error: 'MISSING_IDEMPOTENCY_KEY',
        message: 'Provide a valid Idempotency-Key header (16–128 characters).',
        correlationId,
      });
      return null;
    }
    return key;
  }

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'splitfair', db: 'postgresql-pglite' });
  });

  app.get('/api/groups', async (_req: Request, res: Response) => {
    const groups = await repo.listGroups();
    res.json({ groups });
  });

  app.post('/api/groups', async (req: Request, res: Response) => {
    const correlationId = (req as Request & { correlationId: string }).correlationId;
    const idemKey = requireIdempotencyKey(req, res);
    if (!idemKey) return;

    const parsed = CreateGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_FAILED',
        message: 'Invalid group name, currency, or member list.',
        correlationId,
      });
      return;
    }

    try {
      const created = await repo.createGroup({
        idempotencyKey: idemKey,
        ...parsed.data,
      });
      const audit = await repo.getGroupAudit(created.groupId);
      res.status(created.replayed ? 200 : 201).json({
        groupId: created.groupId,
        replayed: created.replayed,
        audit,
      });
