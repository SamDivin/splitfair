import {
  formatMinorUnits,
  type CurrencyCode,
  type GroupAuditReport,
  type LedgerEntryView,
  type MemberAllocation,
  type MemberBalanceSummary,
  type PostExpenseInput,
  type SettlementTransfer,
} from '../shared/contracts.js';

export interface MemberSeat {
  readonly memberId: string;
  readonly displayName: string;
  readonly seatIndex: number;
}

/**
 * Deterministic Largest-Remainder (Hamilton) integer minor-unit allocator.
 * Guarantees:
 *  1. Zero floating-point operations (uses pure BigInt quotient & remainder math).
 *  2. Exact conservation: sum(allocations.shareMinor) === amountMinor.
 *  3. Fair rotational tie-breaking across consecutive group entries via sequenceNo.
 */
export function allocateExpenseShares(params: {
  amountMinor: number;
  split: PostExpenseInput['split'];
  memberSeats: readonly MemberSeat[];
  sequenceNo?: number;
}): MemberAllocation[] {
  const { amountMinor, split, memberSeats, sequenceNo = 1 } = params;

  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error('ERR_AMOUNT_MUST_BE_POSITIVE_SAFE_INTEGER');
  }

  const seatByMember = new Map<string, MemberSeat>();
  for (const seat of memberSeats) {
    seatByMember.set(seat.memberId, seat);
  }

  if (split.mode === 'EXACT') {
    const seen = new Set<string>();
    let sum = 0;
    const result: MemberAllocation[] = [];
    for (const item of split.shares) {
      if (!seatByMember.has(item.memberId) || seen.has(item.memberId)) {
        throw new Error('ERR_INVALID_OR_DUPLICATE_PARTICIPANT');
      }
      if (!Number.isSafeInteger(item.shareMinor) || item.shareMinor < 0) {
        throw new Error('ERR_INVALID_EXACT_SHARE');
      }
      seen.add(item.memberId);
      sum += item.shareMinor;
      result.push({
        memberId: item.memberId,
        shareMinor: item.shareMinor,
        remainderApplied: false,
      });
    }
    if (sum !== amountMinor) {
      throw new Error('ERR_EXACT_SUM_MISMATCH');
    }
    return result;
  }

  // Build weighted participant list for EQUAL (weight=1 each) or PERCENT_BPS (weight=basisPoints)
  const weighted: {
    memberId: string;
    seatIndex: number;
    weight: bigint;
    basisPoints?: number;
  }[] = [];

  if (split.mode === 'EQUAL') {
    const uniqueIds = Array.from(new Set(split.participantMemberIds));
    if (uniqueIds.length === 0 || uniqueIds.length !== split.participantMemberIds.length) {
      throw new Error('ERR_INVALID_OR_DUPLICATE_PARTICIPANT');
    }
    for (const memberId of uniqueIds) {
      const seat = seatByMember.get(memberId);
      if (!seat) throw new Error('ERR_UNKNOWN_MEMBER');
      weighted.push({
        memberId,
        seatIndex: seat.seatIndex,
        weight: 1n,
      });
    }
  } else {
    const seen = new Set<string>();
    let bpsSum = 0;
    for (const s of split.shares) {
      const seat = seatByMember.get(s.memberId);
      if (!seat || seen.has(s.memberId)) {
        throw new Error('ERR_INVALID_OR_DUPLICATE_PARTICIPANT');
      }
      if (!Number.isInteger(s.basisPoints) || s.basisPoints < 0) {
        throw new Error('ERR_INVALID_BASIS_POINTS');
      }
      seen.add(s.memberId);
      bpsSum += s.basisPoints;
      weighted.push({
        memberId: s.memberId,
        seatIndex: seat.seatIndex,
        weight: BigInt(s.basisPoints),
        basisPoints: s.basisPoints,
      });
    }
    if (bpsSum !== 10_000) {
      throw new Error('ERR_BPS_SUM_MUST_EQUAL_10000');
    }
  }

  const totalBig = BigInt(amountMinor);
  const weightSumBig = weighted.reduce((acc, w) => acc + w.weight, 0n);
  const memberCount = Math.max(1, memberSeats.length);
  const rotationOffset = ((sequenceNo - 1) % memberCount + memberCount) % memberCount;

  const provisional = weighted.map((w) => {
    const numerator = totalBig * w.weight;
    const baseShare = numerator / weightSumBig;
    const remainderNumerator = numerator % weightSumBig;
    const rotatedPriority =
      ((w.seatIndex - rotationOffset) % memberCount + memberCount) % memberCount;
    return {
      ...w,
      baseShare,
      remainderNumerator,
      rotatedPriority,
      extraUnit: 0n,
    };
  });

  const allocatedBase = provisional.reduce((acc, p) => acc + p.baseShare, 0n);
  const leftoverUnits = Number(totalBig - allocatedBase);

  // Rank candidates with positive weight by largest fractional remainder, then rotated seat index
  const rankedForRemainder = [...provisional]
    .filter((p) => p.weight > 0n)
    .sort((a, b) => {
      if (b.remainderNumerator !== a.remainderNumerator) {
        return b.remainderNumerator > a.remainderNumerator ? 1 : -1;
      }
      return a.rotatedPriority - b.rotatedPriority;
    });

