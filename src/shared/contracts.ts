import { z } from 'zod';

export const CURRENCIES = ['RWF', 'USD', 'EUR'] as const;
export type CurrencyCode = (typeof CURRENCIES)[number];

export const LOCALES = ['en', 'rw', 'fr'] as const;
export type Locale = (typeof LOCALES)[number];

const SAFE_LABEL_REGEX = /^[^\u0000-\u001F\u007F<>]+$/;

export function formatMinorUnits(amountMinor: number, currency: CurrencyCode): string {
  const sign = amountMinor < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(amountMinor));

  if (currency === 'RWF') {
    return `${sign}${abs.toLocaleString('en-US')} RWF`;
  }

  const major = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  const symbol = currency === 'USD' ? '$' : '€';
  return `${sign}${symbol}${major.toLocaleString('en-US')}.${cents}`;
}

export const CreateGroupSchema = z
  .object({
    name: z.string().trim().min(2).max(100).regex(SAFE_LABEL_REGEX),
    currency: z.enum(CURRENCIES),
    members: z
      .array(z.string().trim().min(2).max(80).regex(SAFE_LABEL_REGEX))
      .min(2)
      .max(20),
  })
  .strict();

export const EqualSplitSpecSchema = z
  .object({
    mode: z.literal('EQUAL'),
    participantMemberIds: z.array(z.string().trim().min(2)).min(1).max(20),
  })
  .strict();

export const PercentSplitSpecSchema = z
  .object({
    mode: z.literal('PERCENT_BPS'),
    shares: z
      .array(
        z
          .object({
            memberId: z.string().trim().min(2),
            basisPoints: z.number().int().min(0).max(10_000),
          })
          .strict()
      )
      .min(1)
      .max(20),
  })
  .strict();

export const ExactSplitSpecSchema = z
  .object({
    mode: z.literal('EXACT'),
    shares: z
      .array(
        z
          .object({
            memberId: z.string().trim().min(2),
            shareMinor: z.number().int().min(0).max(5_000_000_000),
          })
          .strict()
      )
      .min(1)
      .max(20),
  })
  .strict();

export const PostExpenseSchema = z
  .object({
    description: z.string().trim().min(2).max(140).regex(SAFE_LABEL_REGEX),
    payerMemberId: z.string().trim().min(2),
    amountMinor: z
      .number({ invalid_type_error: 'ERR_INTEGER_MINOR_REQUIRED' })
      .int('ERR_INTEGER_MINOR_REQUIRED')
      .min(1)
      .max(5_000_000_000),
    split: z.discriminatedUnion('mode', [
      EqualSplitSpecSchema,
      PercentSplitSpecSchema,
      ExactSplitSpecSchema,
    ]),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.split.mode === 'PERCENT_BPS') {
      const sum = val.split.shares.reduce((acc, s) => acc + s.basisPoints, 0);
      if (sum !== 10_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'ERR_BPS_SUM_MUST_EQUAL_10000',
          path: ['split', 'shares'],
        });
      }
    } else if (val.split.mode === 'EXACT') {
      const sum = val.split.shares.reduce((acc, s) => acc + s.shareMinor, 0);
      if (sum !== val.amountMinor) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'ERR_EXACT_SUM_MISMATCH',
          path: ['split', 'shares'],
        });
      }
    }
  });

export const PostReversalSchema = z
  .object({
    reason: z.string().trim().min(3).max(120).regex(SAFE_LABEL_REGEX),
  })
  .strict();

export type PostExpenseInput = z.infer<typeof PostExpenseSchema>;

export interface MemberAllocation {
  readonly memberId: string;
  readonly shareMinor: number;
  readonly remainderApplied: boolean;
  readonly basisPoints?: number;
}

export interface LedgerEntryView {
  readonly entryId: string;
  readonly sequenceNo: number;
  readonly entryKind: 'EXPENSE' | 'REVERSAL';
  readonly description: string;
  readonly payerMemberId: string;
  readonly amountMinor: number;
  readonly splitMode: 'EQUAL' | 'PERCENT_BPS' | 'EXACT' | 'REVERSAL';
  readonly reversesEntryId: string | null;
  readonly createdAt: string;
  readonly allocations: readonly MemberAllocation[];
}

export interface MemberBalanceSummary {
  readonly memberId: string;
  readonly displayName: string;
  readonly paidMinor: number;
  readonly owedMinor: number;
  readonly netMinor: number;
}

export interface SettlementTransfer {
  readonly stepNumber: number;
  readonly fromMemberId: string;
  readonly fromName: string;
  readonly toMemberId: string;
  readonly toName: string;
  readonly amountMinor: number;
  readonly explanation: string;
}

export interface GroupAuditReport {
  readonly groupId: string;
  readonly groupName: string;
  readonly currency: CurrencyCode;
  readonly totalSpendMinor: number;
  readonly netConservationSumMinor: number;
  readonly memberBalances: readonly MemberBalanceSummary[];
  readonly minimumTransfers: readonly SettlementTransfer[];
  readonly entries: readonly LedgerEntryView[];
}

export const SPLITFAIR_I18N: Record<
  Locale,
  {
    title: string;
    subtitle: string;
    addExpenseTitle: string;
    descLabel: string;
    payerLabel: string;
    amountLabel: (c: CurrencyCode) => string;
    modeLabel: string;
    modes: { EQUAL: string; PERCENT_BPS: string; EXACT: string };
    postBtn: string;
    balancesTitle: string;
    paidCol: string;
    owedCol: string;
    netCol: string;
    settlementsTitle: string;
    allSettled: string;
    auditTrailTitle: string;
    reverseBtn: string;
    reversedTag: string;
    remainderBadge: string;
    zeroLossBadge: string;
  }
> = {
  en: {
    title: 'SplitFair · Zero-Penny-Loss Group Expense Ledger',
    subtitle:
      'Strict integer minor-unit splits, minimum-transfer debt simplification, and PostgreSQL append-only audit proof.',
    addExpenseTitle: 'Record Shared Expense',
    descLabel: 'Expense Description',
    payerLabel: 'Paid By',
    amountLabel: (c) =>
      c === 'RWF' ? 'Total Amount (Whole RWF)' : `Total Amount in Cents (${c} minor units)`,
    modeLabel: 'Split Method',
    modes: {
      EQUAL: 'Equal Split (Largest-Remainder)',
      PERCENT_BPS: 'Custom Percentages (100.00% = 10,000 bps)',
      EXACT: 'Exact Minor-Unit Shares',
