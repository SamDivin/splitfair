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
    } catch (err) {
      if (err instanceof IdempotencyMismatchError) {
        res.status(422).json({ error: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH', message: err.message, correlationId });
        return;
      }
      res.status(500).json({ error: 'INTERNAL_ERROR', correlationId });
    }
  });

  app.get('/api/groups/:groupId/audit', async (req: Request, res: Response) => {
    const correlationId = (req as Request & { correlationId: string }).correlationId;
    try {
      const audit = await repo.getGroupAudit(String(req.params.groupId));
      res.json({ audit });
    } catch {
      res.status(404).json({ error: 'GROUP_NOT_FOUND', correlationId });
    }
  });

  app.post('/api/groups/:groupId/expenses', async (req: Request, res: Response) => {
    const correlationId = (req as Request & { correlationId: string }).correlationId;
    const idemKey = requireIdempotencyKey(req, res);
    if (!idemKey) return;

    const parsed = PostExpenseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_FAILED',
        message:
          'Expense requires positive integer minor units and balanced participant splits.',
        issues: parsed.error.issues.map((i) => i.message),
        correlationId,
      });
      return;
    }

    try {
      const posted = await repo.postExpense({
        groupId: String(req.params.groupId),
        idempotencyKey: idemKey,
        correlationId,
        input: parsed.data,
      });
      res.status(posted.replayed ? 200 : 201).json(posted);
    } catch (err) {
      if (err instanceof IdempotencyMismatchError) {
        res.status(422).json({
          error: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
          message: err.message,
          correlationId,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : 'ERR_UNKNOWN';
      if (msg.startsWith('ERR_')) {
        res.status(400).json({ error: msg, message: msg, correlationId });
        return;
      }
      res.status(500).json({ error: 'INTERNAL_ERROR', correlationId });
    }
  });

  app.post(
    '/api/groups/:groupId/expenses/:entryId/reverse',
    async (req: Request, res: Response) => {
      const correlationId = (req as Request & { correlationId: string }).correlationId;
      const idemKey = requireIdempotencyKey(req, res);
      if (!idemKey) return;

      const parsed = PostReversalSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_FAILED',
          message: 'Reversal reason is required (3–120 chars).',
          correlationId,
        });
        return;
      }

      try {
        const result = await repo.reverseExpense({
          groupId: String(req.params.groupId),
          targetEntryId: String(req.params.entryId),
          reason: parsed.data.reason,
          idempotencyKey: idemKey,
          correlationId,
        });
        res.status(result.replayed ? 200 : 201).json(result);
      } catch (err) {
        if (err instanceof IdempotencyMismatchError) {
          res.status(422).json({
            error: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
            message: err.message,
            correlationId,
          });
          return;
        }
        res.status(409).json({
          error: 'REVERSAL_REJECTED',
          message: 'Entry was already reversed or cannot be reversed.',
          correlationId,
        });
      }
    }
  );

  const publicDir = path.resolve(__dirname, '../../public');
  app.use(express.static(publicDir));

  app.use((err: Error & { status?: number; type?: string }, req: Request, res: Response, _next: NextFunction) => {
    const correlationId = (req as Request & { correlationId?: string }).correlationId ?? 'corr_unknown';
    if (err.type === 'entity.too.large' || err.status === 413) {
      res.status(413).json({
        error: 'PAYLOAD_TOO_LARGE',
        message: 'Payload exceeds 16KB limit.',
        correlationId,
      });
      return;
    }
    res.status(400).json({
      error: 'MALFORMED_REQUEST',
      message: 'Malformed or disallowed JSON payload.',
      correlationId,
    });
  });

  return { app, repo };
}
