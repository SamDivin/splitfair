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
