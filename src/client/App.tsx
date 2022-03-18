import React, { useEffect, useState } from 'react';
import {
  LOCALES,
  SPLITFAIR_I18N,
  formatMinorUnits,
  type GroupAuditReport,
  type Locale,
} from '../shared/contracts.js';

function createIdemKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sf-idem-${crypto.randomUUID()}`;
  }
  return `sf-idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}

export function App(): React.ReactElement {
  const [locale, setLocale] = useState<Locale>('en');
  const [groupId, setGroupId] = useState<string>('');
  const [audit, setAudit] = useState<GroupAuditReport | null>(null);

  const [description, setDescription] = useState<string>('');
  const [payerMemberId, setPayerMemberId] = useState<string>('');
  const [amountText, setAmountText] = useState<string>('50000');
  const [splitMode, setSplitMode] = useState<'EQUAL' | 'PERCENT_BPS' | 'EXACT'>('EQUAL');
  const [selectedParticipants, setSelectedParticipants] = useState<Record<string, boolean>>({});
  const [customValues, setCustomValues] = useState<Record<string, string>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const t = SPLITFAIR_I18N[locale];

  useEffect(() => {
    void bootstrap();
  }, []);

  async function bootstrap(): Promise<void> {
    const res = await fetch('./api/groups');
    if (!res.ok) return;
    const data = (await res.json()) as { groups: { groupId: string }[] };
    const first = data.groups[0];
    if (first) {
      setGroupId(first.groupId);
      await loadAudit(first.groupId, true);
    }
  }

  async function loadAudit(targetGroupId: string, initForm = false): Promise<void> {
    const res = await fetch(`./api/groups/${targetGroupId}/audit`);
    if (!res.ok) return;
    const data = (await res.json()) as { audit: GroupAuditReport };
    setAudit(data.audit);

    if (initForm && data.audit.memberBalances.length > 0) {
      const firstMember = data.audit.memberBalances[0]!;
      setPayerMemberId(firstMember.memberId);
      const sel: Record<string, boolean> = {};
      const bps: Record<string, string> = {};
      const count = data.audit.memberBalances.length;
      const baseBps = Math.floor(10_000 / count);
      data.audit.memberBalances.forEach((mb, idx) => {
        sel[mb.memberId] = true;
        bps[mb.memberId] =
          idx === count - 1 ? String(10_000 - baseBps * (count - 1)) : String(baseBps);
      });
      setSelectedParticipants(sel);
      setCustomValues(bps);
    }
  }

  async function handlePostExpense(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!audit || !groupId) return;
    setErrorMsg(null);

    if (!/^\d+$/.test(amountText.trim()) || Number(amountText.trim()) <= 0) {
      setErrorMsg('Enter a positive whole integer in minor units (never decimals/floats).');
      return;
    }
    const amountMinor = Number(amountText.trim());

    let splitPayload: unknown;
    if (splitMode === 'EQUAL') {
      const ids = audit.memberBalances
        .filter((m) => selectedParticipants[m.memberId])
        .map((m) => m.memberId);
      if (ids.length === 0) {
        setErrorMsg('Select at least one participant.');
        return;
      }
      splitPayload = { mode: 'EQUAL', participantMemberIds: ids };
    } else if (splitMode === 'PERCENT_BPS') {
      const shares = audit.memberBalances.map((m) => ({
        memberId: m.memberId,
        basisPoints: Number(customValues[m.memberId] ?? '0'),
      }));
      splitPayload = { mode: 'PERCENT_BPS', shares };
    } else {
      const shares = audit.memberBalances.map((m) => ({
        memberId: m.memberId,
        shareMinor: Number(customValues[m.memberId] ?? '0'),
      }));
      splitPayload = { mode: 'EXACT', shares };
    }

    setSubmitting(true);
    try {
      const res = await fetch(`./api/groups/${groupId}/expenses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': createIdemKey(),
        },
        body: JSON.stringify({
          description: description.trim() || 'Shared Group Expense',
          payerMemberId,
