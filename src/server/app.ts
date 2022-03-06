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
