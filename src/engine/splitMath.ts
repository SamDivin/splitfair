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

  for (let i = 0; i < leftoverUnits; i += 1) {
    const winner = rankedForRemainder[i];
    if (!winner) throw new Error('ERR_REMAINDER_ALLOCATION_INTERNAL');
    winner.extraUnit = 1n;
  }

  const finalAllocations: MemberAllocation[] = provisional
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((p) => ({
      memberId: p.memberId,
      shareMinor: Number(p.baseShare + p.extraUnit),
      remainderApplied: p.extraUnit === 1n,
      ...(p.basisPoints !== undefined ? { basisPoints: p.basisPoints } : {}),
    }));

  const checkSum = finalAllocations.reduce((acc, a) => acc + a.shareMinor, 0);
  if (checkSum !== amountMinor) {
    throw new Error(`ERR_CONSERVATION_VIOLATION: ${checkSum} !== ${amountMinor}`);
  }

  return finalAllocations;
}

/**
 * Minimum-transfer debt simplification algorithm over exact integer net balances.
 * Pairs largest debtor with largest creditor iteratively so every transfer settles
 * at least one participant completely (producing at most N - 1 transfers).
 */
export function simplifyMinimumTransfers(params: {
  memberBalances: readonly MemberBalanceSummary[];
  currency: CurrencyCode;
}): SettlementTransfer[] {
  const { memberBalances, currency } = params;

  const netSum = memberBalances.reduce((acc, m) => acc + m.netMinor, 0);
  if (netSum !== 0) {
    throw new Error(`ERR_NET_BALANCE_IMBALANCE: sum=${netSum}`);
  }

  const creditors = memberBalances
    .filter((m) => m.netMinor > 0)
    .map((m) => ({ ...m, remaining: m.netMinor }));
  const debtors = memberBalances
    .filter((m) => m.netMinor < 0)
    .map((m) => ({ ...m, remaining: -m.netMinor }));

  const transfers: SettlementTransfer[] = [];
  let step = 1;

  while (creditors.length > 0 && debtors.length > 0) {
    creditors.sort(
      (a, b) => b.remaining - a.remaining || a.memberId.localeCompare(b.memberId)
    );
    debtors.sort(
      (a, b) => b.remaining - a.remaining || a.memberId.localeCompare(b.memberId)
    );

    const topCreditor = creditors[0]!;
    const topDebtor = debtors[0]!;
    const settleAmount = Math.min(topCreditor.remaining, topDebtor.remaining);

    transfers.push({
      stepNumber: step,
      fromMemberId: topDebtor.memberId,
      fromName: topDebtor.displayName,
      toMemberId: topCreditor.memberId,
      toName: topCreditor.displayName,
      amountMinor: settleAmount,
      explanation: `Step ${step}: ${topDebtor.displayName} (net debtor ${formatMinorUnits(
        -topDebtor.remaining,
        currency
      )}) pays ${formatMinorUnits(settleAmount, currency)} to ${
        topCreditor.displayName
      } (net creditor +${formatMinorUnits(topCreditor.remaining, currency)}).`,
    });

    topCreditor.remaining -= settleAmount;
    topDebtor.remaining -= settleAmount;

    if (topCreditor.remaining === 0) creditors.shift();
    if (topDebtor.remaining === 0) debtors.shift();
    step += 1;
  }

  return transfers;
}

export function computeGroupAuditReport(params: {
  groupId: string;
  groupName: string;
  currency: CurrencyCode;
  members: readonly MemberSeat[];
  entries: readonly LedgerEntryView[];
}): GroupAuditReport {
  const { groupId, groupName, currency, members, entries } = params;

  const paidByMember = new Map<string, number>();
  const owedByMember = new Map<string, number>();
  for (const m of members) {
    paidByMember.set(m.memberId, 0);
    owedByMember.set(m.memberId, 0);
  }

  let totalSpendMinor = 0;
  for (const entry of entries) {
    totalSpendMinor += entry.amountMinor;
    paidByMember.set(
      entry.payerMemberId,
      (paidByMember.get(entry.payerMemberId) ?? 0) + entry.amountMinor
    );
    for (const alloc of entry.allocations) {
      owedByMember.set(
        alloc.memberId,
        (owedByMember.get(alloc.memberId) ?? 0) + alloc.shareMinor
      );
    }
  }

  const memberBalances: MemberBalanceSummary[] = [...members]
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((m) => {
      const paidMinor = paidByMember.get(m.memberId) ?? 0;
      const owedMinor = owedByMember.get(m.memberId) ?? 0;
      return {
        memberId: m.memberId,
        displayName: m.displayName,
        paidMinor,
        owedMinor,
        netMinor: paidMinor - owedMinor,
      };
    });

  const netConservationSumMinor = memberBalances.reduce((acc, m) => acc + m.netMinor, 0);
  const minimumTransfers = simplifyMinimumTransfers({ memberBalances, currency });

  return {
    groupId,
    groupName,
    currency,
    totalSpendMinor,
    netConservationSumMinor,
    memberBalances,
    minimumTransfers,
    entries,
  };
}
