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
