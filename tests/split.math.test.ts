import { describe, expect, it } from 'vitest';
import {
  allocateExpenseShares,
  computeGroupAuditReport,
  type MemberSeat,
} from '../src/engine/splitMath.js';
import type { LedgerEntryView } from '../src/shared/contracts.js';

function createSeededRng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

describe('SplitFair Zero-Penny-Loss Proof (1,000 Randomized Multi-Party Splits)', () => {
  it('proves zero minor-unit loss and exact zero post-settlement balance across 1,000 random groups', () => {
    const rng = createSeededRng(20220323);

    for (let trial = 0; trial < 1000; trial += 1) {
      const memberCount = 2 + Math.floor(rng() * 12); // 2 to 13 members
      const seats: MemberSeat[] = Array.from({ length: memberCount }, (_, idx) => ({
        memberId: `m_${idx}`,
        displayName: `Member ${idx}`,
        seatIndex: idx,
      }));

      const billCount = 1 + Math.floor(rng() * 5);
      const entries: LedgerEntryView[] = [];

      for (let seq = 1; seq <= billCount; seq += 1) {
        const amountMinor = 1 + Math.floor(rng() * 9_999_999);
        const payerIdx = Math.floor(rng() * memberCount);
        const usePercent = rng() > 0.5;

        let allocations;
        if (!usePercent) {
          // Random subset of at least 1 participant
          const subset = seats.filter(() => rng() > 0.25);
          const participants = subset.length > 0 ? subset : [seats[0]!];
          allocations = allocateExpenseShares({
            amountMinor,
            sequenceNo: seq,
            memberSeats: seats,
            split: {
              mode: 'EQUAL',
              participantMemberIds: participants.map((p) => p.memberId),
            },
          });
        } else {
          // Random basis points summing to exact 10,000
          const rawWeights = seats.map(() => Math.floor(rng() * 1000) + 1);
          const rawSum = rawWeights.reduce((a, b) => a + b, 0);
          let assigned = 0;
          const bpsShares = seats.map((s, idx) => {
            if (idx === seats.length - 1) {
              return { memberId: s.memberId, basisPoints: 10_000 - assigned };
            }
            const bps = Math.floor((rawWeights[idx]! * 10_000) / rawSum);
            assigned += bps;
            return { memberId: s.memberId, basisPoints: bps };
          });

          allocations = allocateExpenseShares({
            amountMinor,
            sequenceNo: seq,
            memberSeats: seats,
            split: {
              mode: 'PERCENT_BPS',
              shares: bpsShares,
            },
          });
        }

        // Invariant 1: Exact minor-unit conservation per bill
        const allocSum = allocations.reduce((acc, a) => acc + a.shareMinor, 0);
        expect(allocSum).toBe(amountMinor);
        for (const a of allocations) {
          expect(Number.isSafeInteger(a.shareMinor)).toBe(true);
          expect(a.shareMinor).toBeGreaterThanOrEqual(0);
        }

        entries.push({
          entryId: `e_${trial}_${seq}`,
          sequenceNo: seq,
          entryKind: 'EXPENSE',
          description: `Bill ${seq}`,
          payerMemberId: seats[payerIdx]!.memberId,
          amountMinor,
          splitMode: usePercent ? 'PERCENT_BPS' : 'EQUAL',
          reversesEntryId: null,
          createdAt: '2022-03-23T12:00:00Z',
          allocations,
        });
      }

      const audit = computeGroupAuditReport({
        groupId: `grp_${trial}`,
        groupName: `Trial ${trial}`,
        currency: 'USD',
        members: seats,
        entries,
      });

      // Invariant 2: Net balances across group sum to exact zero
      expect(audit.netConservationSumMinor).toBe(0);

      // Invariant 3: Minimum transfers bounded by N - 1
      expect(audit.minimumTransfers.length).toBeLessThanOrEqual(memberCount - 1);

      // Invariant 4: Executing minimumTransfers brings every participant's balance to exact 0
      const postSettlement = new Map<string, number>();
      for (const mb of audit.memberBalances) {
        postSettlement.set(mb.memberId, mb.netMinor);
      }
      for (const tx of audit.minimumTransfers) {
        expect(tx.amountMinor).toBeGreaterThan(0);
        // Debtor pays (+amount toward zero), creditor receives (-amount toward zero)
        postSettlement.set(tx.fromMemberId, postSettlement.get(tx.fromMemberId)! + tx.amountMinor);
        postSettlement.set(tx.toMemberId, postSettlement.get(tx.toMemberId)! - tx.amountMinor);
      }

      for (const finalNet of postSettlement.values()) {
        expect(finalNet).toBe(0);
      }
    }
  });
});
