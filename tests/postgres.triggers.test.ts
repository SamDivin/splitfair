import { describe, expect, it } from 'vitest';
import { SplitFairPgRepository } from '../src/server/pgRepository.js';

describe('SplitFair PostgreSQL Append-Only Triggers & Reversal Integrity', () => {
  it('raises a PostgreSQL trigger exception on UPDATE or DELETE of confirmed expenses and allocations', async () => {
    const repo = await SplitFairPgRepository.create(true);
    const groups = await repo.listGroups();
    const audit = await repo.getGroupAudit(groups[0]!.groupId);
    const firstEntryId = audit.entries[0]!.entryId;

    await expect(
      repo.db.query('UPDATE expense_entries SET amount_minor = 1 WHERE entry_id = $1', [
        firstEntryId,
      ])
    ).rejects.toThrow(/Append-only violation/);

    await expect(
      repo.db.query('DELETE FROM expense_entries WHERE entry_id = $1', [firstEntryId])
    ).rejects.toThrow(/Append-only violation/);

    await expect(
      repo.db.query('UPDATE expense_allocations SET share_minor = 0 WHERE entry_id = $1', [
        firstEntryId,
      ])
    ).rejects.toThrow(/Append-only violation/);
  });

  it('zeros out net effect via linked REVERSAL entry and blocks double-reversal of the same bill', async () => {
    const repo = await SplitFairPgRepository.create(false);
    const grp = await repo.createGroup({
      idempotencyKey: 'sf-pg-test-grp-0001',
      name: 'Kigali Shared House',
      currency: 'RWF',
      members: ['Alice', 'Bruno', 'Chantal'],
    });

    const posted = await repo.postExpense({
      groupId: grp.groupId,
      idempotencyKey: 'sf-pg-test-exp-0001',
      correlationId: 'corr_pg_1',
      input: {
        description: 'REG CashPower Electricity Token',
        payerMemberId: grp.members[0]!.memberId,
        amountMinor: 10_000,
        split: {
          mode: 'EQUAL',
          participantMemberIds: grp.members.map((m) => m.memberId),
        },
      },
    });
    expect(posted.audit.totalSpendMinor).toBe(10_000);

    const reversed = await repo.reverseExpense({
      groupId: grp.groupId,
      targetEntryId: posted.entryId,
      reason: 'Entered wrong meter amount',
      idempotencyKey: 'sf-pg-test-rev-0001',
      correlationId: 'corr_pg_2',
    });

    expect(reversed.audit.totalSpendMinor).toBe(0);
    expect(reversed.audit.minimumTransfers).toHaveLength(0);
    expect(reversed.audit.entries).toHaveLength(2);

    // Second reversal attempt on same bill MUST fail via UNIQUE(reverses_entry_id)
    await expect(
      repo.reverseExpense({
        groupId: grp.groupId,
        targetEntryId: posted.entryId,
        reason: 'Duplicate reversal attack',
        idempotencyKey: 'sf-pg-test-rev-0002',
        correlationId: 'corr_pg_3',
      })
    ).rejects.toThrow();
  });
});
