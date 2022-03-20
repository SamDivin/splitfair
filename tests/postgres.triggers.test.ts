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
