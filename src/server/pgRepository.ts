import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import {
  allocateExpenseShares,
  computeGroupAuditReport,
  type MemberSeat,
} from '../engine/splitMath.js';
import type {
  CurrencyCode,
  GroupAuditReport,
  LedgerEntryView,
  MemberAllocation,
  PostExpenseInput,
} from '../shared/contracts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export class IdempotencyMismatchError extends Error {
  public readonly statusCode = 422;
  constructor(message: string) {
    super(message);
    this.name = 'IdempotencyMismatchError';
  }
}

export function hashPayload(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export class SplitFairPgRepository {
  public readonly db: PGlite;

  private constructor(db: PGlite) {
    this.db = db;
  }

  public static async create(seedDefault = true): Promise<SplitFairPgRepository> {
    const db = new PGlite();
    const ddlPath = path.resolve(__dirname, '../../db/schema.sql');
    const ddlSql = fs.readFileSync(ddlPath, 'utf8');
    await db.exec(ddlSql);

    const repo = new SplitFairPgRepository(db);
    if (seedDefault) {
      await repo.seedLakeKivuDemo();
    }
    return repo;
  }

  private async seedLakeKivuDemo(): Promise<void> {
    const group = await this.createGroup({
      idempotencyKey: 'sf-seed-group-kivu-202203',
      name: 'Lake Kivu Weekend Trip (Rubavu)',
      currency: 'RWF',
      members: ['Aline Uwase', 'Eric Mugisha', 'Diane Ingabire', 'Patrick Habimana'],
    });

    const m = group.members;
    // 100,000 RWF split equally across 3 members -> 33,334 + 33,333 + 33,333 = 100,000 RWF
    await this.postExpense({
      groupId: group.groupId,
      idempotencyKey: 'sf-seed-exp-boat-0001',
      correlationId: 'corr_seed_sf_1',
      input: {
        description: 'Nyamyumba Boat Charter & Fuel (3 riders)',
        payerMemberId: m[0]!.memberId,
        amountMinor: 100_000,
        split: {
          mode: 'EQUAL',
          participantMemberIds: [m[0]!.memberId, m[1]!.memberId, m[2]!.memberId],
        },
      },
    });

    // 47,500 RWF dinner split across all 4 members
    await this.postExpense({
      groupId: group.groupId,
      idempotencyKey: 'sf-seed-exp-dinner-0002',
      correlationId: 'corr_seed_sf_2',
      input: {
        description: 'Sambaza & Grilled Tilapia Dinner (All 4)',
        payerMemberId: m[1]!.memberId,
        amountMinor: 47_500,
        split: {
          mode: 'EQUAL',
          participantMemberIds: m.map((x) => x.memberId),
        },
      },
    });
  }

  public async listGroups(): Promise<
    { groupId: string; name: string; currency: CurrencyCode }[]
  > {
    const res = await this.db.query<{
      group_id: string;
      name: string;
      currency: CurrencyCode;
    }>('SELECT group_id, name, currency FROM expense_groups ORDER BY created_at ASC');
    return res.rows.map((r) => ({
      groupId: r.group_id,
      name: r.name,
      currency: r.currency,
    }));
  }

  public async createGroup(params: {
    idempotencyKey: string;
    name: string;
    currency: CurrencyCode;
    members: string[];
  }): Promise<{ groupId: string; members: MemberSeat[]; replayed: boolean }> {
