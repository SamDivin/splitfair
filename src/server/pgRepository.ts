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
    const reqHash = hashPayload({
      op: 'CREATE_GROUP',
      name: params.name,
      currency: params.currency,
      members: params.members,
    });

    const cached = await this.checkIdempotency<{
      groupId: string;
      members: MemberSeat[];
    }>(params.idempotencyKey, reqHash);
    if (cached) {
      return { ...cached, replayed: true };
    }

    const groupId = `grp_${crypto.randomBytes(6).toString('hex')}`;
    const seats: MemberSeat[] = [];

    await this.db.exec('BEGIN');
    try {
      await this.db.query(
        'INSERT INTO expense_groups (group_id, name, currency) VALUES ($1, $2, $3)',
        [groupId, params.name, params.currency]
      );

      for (let i = 0; i < params.members.length; i += 1) {
        const memberId = `mem_${crypto.randomBytes(5).toString('hex')}`;
        const displayName = params.members[i]!;
        await this.db.query(
          'INSERT INTO group_members (member_id, group_id, display_name, seat_index) VALUES ($1, $2, $3, $4)',
          [memberId, groupId, displayName, i]
        );
        seats.push({ memberId, displayName, seatIndex: i });
      }

      const payloadToStore = { groupId, members: seats };
      await this.saveIdempotency(params.idempotencyKey, reqHash, 201, payloadToStore);
      await this.db.exec('COMMIT');
      return { ...payloadToStore, replayed: false };
    } catch (err) {
      await this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public async postExpense(params: {
    groupId: string;
    idempotencyKey: string;
    correlationId: string;
    input: PostExpenseInput;
  }): Promise<{ entryId: string; replayed: boolean; audit: GroupAuditReport }> {
    const reqHash = hashPayload({
      op: 'POST_EXPENSE',
      groupId: params.groupId,
      input: params.input,
    });

    const cached = await this.checkIdempotency<{ entryId: string }>(
      params.idempotencyKey,
      reqHash
    );
    if (cached) {
      const audit = await this.getGroupAudit(params.groupId);
      return { entryId: cached.entryId, replayed: true, audit };
    }

    const seats = await this.getGroupSeats(params.groupId);
    if (seats.length === 0) {
      throw new Error('ERR_GROUP_NOT_FOUND');
    }
    if (!seats.some((s) => s.memberId === params.input.payerMemberId)) {
      throw new Error('ERR_UNKNOWN_PAYER');
    }

    const seqRes = await this.db.query<{ next_seq: number }>(
      'SELECT COALESCE(MAX(sequence_no), 0) + 1 AS next_seq FROM expense_entries WHERE group_id = $1',
      [params.groupId]
    );
    const sequenceNo = Number(seqRes.rows[0]?.next_seq ?? 1);

    const allocations = allocateExpenseShares({
      amountMinor: params.input.amountMinor,
      split: params.input.split,
      memberSeats: seats,
      sequenceNo,
    });

    const entryId = `exp_${crypto.randomBytes(6).toString('hex')}`;

    await this.db.exec('BEGIN');
    try {
      await this.db.query(
        `INSERT INTO expense_entries
          (entry_id, group_id, sequence_no, entry_kind, description, payer_member_id, amount_minor, split_mode, correlation_id)
         VALUES ($1, $2, $3, 'EXPENSE', $4, $5, $6, $7, $8)`,
        [
          entryId,
          params.groupId,
          sequenceNo,
          params.input.description,
          params.input.payerMemberId,
          params.input.amountMinor,
          params.input.split.mode,
          params.correlationId,
        ]
      );

      for (const alloc of allocations) {
        await this.db.query(
          `INSERT INTO expense_allocations
            (entry_id, member_id, share_minor, remainder_applied, basis_points)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            entryId,
            alloc.memberId,
            alloc.shareMinor,
            alloc.remainderApplied,
            alloc.basisPoints ?? null,
          ]
        );
      }

      await this.saveIdempotency(params.idempotencyKey, reqHash, 201, { entryId });
      await this.db.exec('COMMIT');
    } catch (err) {
      await this.db.exec('ROLLBACK');
      throw err;
    }

    const audit = await this.getGroupAudit(params.groupId);
    return { entryId, replayed: false, audit };
  }

  public async reverseExpense(params: {
    groupId: string;
    targetEntryId: string;
    reason: string;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<{ reversalEntryId: string; replayed: boolean; audit: GroupAuditReport }> {
    const reqHash = hashPayload({
      op: 'REVERSE_EXPENSE',
      groupId: params.groupId,
      targetEntryId: params.targetEntryId,
      reason: params.reason,
    });

    const cached = await this.checkIdempotency<{ reversalEntryId: string }>(
      params.idempotencyKey,
      reqHash
    );
    if (cached) {
      const audit = await this.getGroupAudit(params.groupId);
      return { reversalEntryId: cached.reversalEntryId, replayed: true, audit };
    }

    const origRes = await this.db.query<{
      entry_id: string;
      entry_kind: string;
      description: string;
      payer_member_id: string;
      amount_minor: string;
    }>(
      'SELECT entry_id, entry_kind, description, payer_member_id, amount_minor FROM expense_entries WHERE entry_id = $1 AND group_id = $2',
      [params.targetEntryId, params.groupId]
    );
    const orig = origRes.rows[0];
    if (!orig) throw new Error('ERR_ENTRY_NOT_FOUND');
    if (orig.entry_kind !== 'EXPENSE') throw new Error('ERR_CANNOT_REVERSE_REVERSAL');

    const allocRes = await this.db.query<{
      member_id: string;
      share_minor: string;
    }>('SELECT member_id, share_minor FROM expense_allocations WHERE entry_id = $1', [
      params.targetEntryId,
    ]);

    const seqRes = await this.db.query<{ next_seq: number }>(
      'SELECT COALESCE(MAX(sequence_no), 0) + 1 AS next_seq FROM expense_entries WHERE group_id = $1',
      [params.groupId]
    );
    const sequenceNo = Number(seqRes.rows[0]?.next_seq ?? 1);
    const reversalEntryId = `rev_${crypto.randomBytes(6).toString('hex')}`;

    await this.db.exec('BEGIN');
    try {
      await this.db.query(
        `INSERT INTO expense_entries
          (entry_id, group_id, sequence_no, entry_kind, description, payer_member_id, amount_minor, split_mode, reverses_entry_id, correlation_id)
         VALUES ($1, $2, $3, 'REVERSAL', $4, $5, $6, 'REVERSAL', $7, $8)`,
        [
          reversalEntryId,
          params.groupId,
          sequenceNo,
          `Reversal of ${orig.description}: ${params.reason}`,
          orig.payer_member_id,
          -Number(orig.amount_minor),
          orig.entry_id,
          params.correlationId,
        ]
      );

      for (const a of allocRes.rows) {
        await this.db.query(
          `INSERT INTO expense_allocations (entry_id, member_id, share_minor, remainder_applied)
           VALUES ($1, $2, $3, FALSE)`,
          [reversalEntryId, a.member_id, -Number(a.share_minor)]
        );
      }

      await this.saveIdempotency(params.idempotencyKey, reqHash, 201, { reversalEntryId });
      await this.db.exec('COMMIT');
    } catch (err) {
      await this.db.exec('ROLLBACK');
      throw err;
    }

    const audit = await this.getGroupAudit(params.groupId);
    return { reversalEntryId, replayed: false, audit };
  }

  public async getGroupAudit(groupId: string): Promise<GroupAuditReport> {
    const grpRes = await this.db.query<{
      group_id: string;
      name: string;
      currency: CurrencyCode;
    }>('SELECT group_id, name, currency FROM expense_groups WHERE group_id = $1', [groupId]);
    const grp = grpRes.rows[0];
    if (!grp) throw new Error('ERR_GROUP_NOT_FOUND');

    const seats = await this.getGroupSeats(groupId);

    const entriesRes = await this.db.query<{
      entry_id: string;
      sequence_no: number;
      entry_kind: 'EXPENSE' | 'REVERSAL';
      description: string;
      payer_member_id: string;
      amount_minor: string;
      split_mode: 'EQUAL' | 'PERCENT_BPS' | 'EXACT' | 'REVERSAL';
      reverses_entry_id: string | null;
      created_at: Date;
    }>(
      `SELECT entry_id, sequence_no, entry_kind, description, payer_member_id, amount_minor, split_mode, reverses_entry_id, created_at
       FROM expense_entries
       WHERE group_id = $1
       ORDER BY sequence_no ASC`,
      [groupId]
    );

    const allocsRes = await this.db.query<{
      entry_id: string;
      member_id: string;
      share_minor: string;
      remainder_applied: boolean;
      basis_points: number | null;
    }>(
      `SELECT a.entry_id, a.member_id, a.share_minor, a.remainder_applied, a.basis_points
       FROM expense_allocations a
       JOIN expense_entries e ON e.entry_id = a.entry_id
       WHERE e.group_id = $1`,
      [groupId]
    );

    const allocMap = new Map<string, MemberAllocation[]>();
    for (const row of allocsRes.rows) {
      const list = allocMap.get(row.entry_id) ?? [];
      list.push({
        memberId: row.member_id,
        shareMinor: Number(row.share_minor),
        remainderApplied: row.remainder_applied,
        ...(row.basis_points !== null ? { basisPoints: row.basis_points } : {}),
      });
      allocMap.set(row.entry_id, list);
    }

    const entries: LedgerEntryView[] = entriesRes.rows.map((r) => ({
      entryId: r.entry_id,
      sequenceNo: Number(r.sequence_no),
      entryKind: r.entry_kind,
      description: r.description,
      payerMemberId: r.payer_member_id,
      amountMinor: Number(r.amount_minor),
      splitMode: r.split_mode,
      reversesEntryId: r.reverses_entry_id,
      createdAt: new Date(r.created_at).toISOString(),
      allocations: allocMap.get(r.entry_id) ?? [],
    }));

    return computeGroupAuditReport({
      groupId: grp.group_id,
      groupName: grp.name,
      currency: grp.currency,
      members: seats,
      entries,
    });
  }

  private async getGroupSeats(groupId: string): Promise<MemberSeat[]> {
    const res = await this.db.query<{
      member_id: string;
      display_name: string;
      seat_index: number;
    }>(
      'SELECT member_id, display_name, seat_index FROM group_members WHERE group_id = $1 ORDER BY seat_index ASC',
      [groupId]
    );
    return res.rows.map((r) => ({
      memberId: r.member_id,
      displayName: r.display_name,
      seatIndex: Number(r.seat_index),
    }));
  }

  private async checkIdempotency<T>(
    idempotencyKey: string,
    requestSha256: string
  ): Promise<T | null> {
    const res = await this.db.query<{
      request_sha256: string;
      response_json: T;
    }>('SELECT request_sha256, response_json FROM idempotency_receipts WHERE idempotency_key = $1', [
      idempotencyKey,
    ]);
    const row = res.rows[0];
    if (!row) return null;
    if (row.request_sha256 !== requestSha256) {
      throw new IdempotencyMismatchError(
        'Idempotency-Key reuse detected with modified payload.'
      );
    }
    return row.response_json;
  }

  private async saveIdempotency(
    idempotencyKey: string,
    requestSha256: string,
    statusCode: number,
    payload: unknown
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO idempotency_receipts (idempotency_key, request_sha256, status_code, response_json)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [idempotencyKey, requestSha256, statusCode, JSON.stringify(payload)]
    );
  }
}
