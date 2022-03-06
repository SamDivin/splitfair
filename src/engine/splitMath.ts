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
