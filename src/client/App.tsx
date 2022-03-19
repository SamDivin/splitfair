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
          amountMinor,
          split: splitPayload,
        }),
      });
      const data = (await res.json()) as {
        audit?: GroupAuditReport;
        message?: string;
        issues?: string[];
      };
      if (!res.ok || !data.audit) {
        setErrorMsg(data.issues?.join(', ') || data.message || 'Validation failed.');
        return;
      }
      setAudit(data.audit);
      setDescription('');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReverse(entryId: string): Promise<void> {
    if (!groupId) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`./api/groups/${groupId}/expenses/${entryId}/reverse`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': createIdemKey(),
        },
        body: JSON.stringify({ reason: 'Group audit correction' }),
      });
      const data = (await res.json()) as { audit?: GroupAuditReport; message?: string };
      if (res.ok && data.audit) {
        setAudit(data.audit);
      } else {
        setErrorMsg(data.message ?? 'Cannot reverse entry.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  const reversedTargetIds = new Set(
    (audit?.entries ?? [])
      .filter((e) => e.reversesEntryId !== null)
      .map((e) => e.reversesEntryId as string)
  );

  const memberNameMap = new Map<string, string>();
  for (const m of audit?.memberBalances ?? []) {
    memberNameMap.set(m.memberId, m.displayName);
  }

  const netSum = (audit?.memberBalances ?? []).reduce((acc, m) => acc + m.netMinor, 0);

  return (
    <div>
      <header className="sf-topbar">
        <div className="sf-topbar-inner">
          <div className="sf-brand">
            <div className="sf-brand-icon" aria-hidden="true">∑</div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <span className="sf-brand-name">{t.title}</span>
                <span className="sf-brand-tag">NEO-LEDGER · MAR 2022</span>
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>{t.subtitle}</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            {audit && (
              <div className="sf-invariant-pill" role="status">
                <span>● ∑(Net Balances) ≡ {netSum} {audit.currency}</span>
              </div>
            )}
            <div className="sf-locale-seg" role="group" aria-label="Language">
              {LOCALES.map((loc) => (
                <button
                  key={loc}
                  type="button"
                  className={`sf-loc-btn ${locale === loc ? 'active' : ''}`}
                  aria-pressed={locale === loc}
                  onClick={() => setLocale(loc)}
                >
                  {loc.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      {audit && (
        <main className="sf-container">
          <section aria-label="Member Share Equilibrium">
            <div className="sf-hero-row" style={{ marginBottom: '0.85rem' }}>
              <div>
                <div className="sf-kicker">{audit.groupName}</div>
                <h1 className="sf-hero-title">{t.balancesTitle}</h1>
              </div>
              <span className="sf-brand-tag">{t.zeroLossBadge}</span>
            </div>

            <div className="sf-member-grid">
              {audit.memberBalances.map((mb) => {
                const stateCls = mb.netMinor > 0 ? 'pos' : mb.netMinor < 0 ? 'neg' : 'zero';
                const stateLabel = mb.netMinor > 0 ? 'Surplus' : mb.netMinor < 0 ? 'Deficit' : 'Balanced';
                return (
                  <article key={mb.memberId} className="sf-member-card">
                    <div className="sf-member-head">
                      <span className="sf-member-name">{mb.displayName}</span>
                      <span className={`sf-status-tag ${stateCls}`}>{stateLabel}</span>
                    </div>
                    <div className="sf-stat-row">
                      <span>{t.paidCol}</span>
                      <span className="tabular">{formatMinorUnits(mb.paidMinor, audit.currency)}</span>
                    </div>
                    <div className="sf-stat-row">
                      <span>{t.owedCol}</span>
                      <span className="tabular">{formatMinorUnits(mb.owedMinor, audit.currency)}</span>
                    </div>
                    <div className="sf-net-row">
                      <span style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--muted)' }}>
                        {t.netCol}
                      </span>
                      <span className={`sf-net-val ${stateCls}`}>
                        {mb.netMinor > 0 ? '+' : ''}
                        {formatMinorUnits(mb.netMinor, audit.currency)}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <div className="sf-workspace">
            <section className="sf-card">
              <h2>{t.addExpenseTitle}</h2>
              <p className="sf-card-sub">
                Exact integer minor-unit arithmetic with deterministic largest-remainder tie-breaking.
              </p>

              {errorMsg && (
                <div className="sf-error" role="alert">
                  {errorMsg}
                </div>
              )}

              <form onSubmit={handlePostExpense}>
                <div className="sf-amount-box">
                  <label
                    htmlFor="sf-amount"
                    style={{ fontSize: '0.7rem', fontWeight: 800, color: 'var(--muted)', textTransform: 'uppercase' }}
                  >
                    {t.amountLabel(audit.currency)}
                  </label>
                  <div className="sf-amount-input-row">
                    <span className="sf-currency-prefix">{audit.currency}</span>
                    <input
                      id="sf-amount"
                      type="text"
                      inputMode="numeric"
                      className="sf-big-input"
                      value={amountText}
                      onChange={(e) => setAmountText(e.target.value.replace(/[^\d]/g, ''))}
                    />
                  </div>
                  <div className="sf-preset-row">
                    {['15000', '50000', '125000', '250000'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className="sf-preset-chip"
                        onClick={() => setAmountText(preset)}
                      >
                        {Number(preset).toLocaleString()} {audit.currency}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sf-form-grid">
                  <div className="sf-field">
                    <label htmlFor="sf-desc">{t.descLabel}</label>
                    <input
                      id="sf-desc"
                      type="text"
                      required
                      placeholder="e.g. Musanze Bus / CashPower"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </div>

                  <div className="sf-field">
                    <label htmlFor="sf-payer">{t.payerLabel}</label>
                    <select
                      id="sf-payer"
                      value={payerMemberId}
                      onChange={(e) => setPayerMemberId(e.target.value)}
                    >
                      {audit.memberBalances.map((m) => (
                        <option key={m.memberId} value={m.memberId}>
                          {m.displayName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="sf-mode-tabs" role="tablist" aria-label={t.modeLabel}>
                  {(['EQUAL', 'PERCENT_BPS', 'EXACT'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="tab"
                      aria-selected={splitMode === m}
                      className={`sf-mode-tab ${splitMode === m ? 'active' : ''}`}
                      onClick={() => setSplitMode(m)}
                    >
                      {t.modes[m]}
                    </button>
                  ))}
                </div>

                {splitMode === 'EQUAL' ? (
                  <div className="sf-check-grid">
                    {audit.memberBalances.map((m) => (
                      <label key={m.memberId} className="sf-check-chip">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedParticipants[m.memberId])}
                          onChange={(e) =>
                            setSelectedParticipants((prev) => ({
                              ...prev,
                              [m.memberId]: e.target.checked,
                            }))
                          }
                        />
                        <span>{m.displayName}</span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <div className="sf-bps-grid">
                    {audit.memberBalances.map((m) => (
                      <div key={m.memberId} className="sf-bps-row">
                        <label htmlFor={`share-${m.memberId}`} style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                          {m.displayName}
                        </label>
                        <input
                          id={`share-${m.memberId}`}
                          type="text"
                          inputMode="numeric"
                          value={customValues[m.memberId] ?? '0'}
                          onChange={(e) =>
                            setCustomValues((prev) => ({
                              ...prev,
                              [m.memberId]: e.target.value.replace(/[^\d]/g, ''),
                            }))
                          }
                        />
                      </div>
                    ))}
                  </div>
                )}

                <button type="submit" className="sf-btn-ink" disabled={submitting}>
                  {t.postBtn}
                </button>
              </form>
            </section>

            <aside className="sf-card">
              <h2>{t.settlementsTitle}</h2>
              <p className="sf-card-sub">
                Greedy max-debtor to max-creditor pairing minimizing total MoMo transfers.
              </p>

              {audit.minimumTransfers.length === 0 ? (
                <p style={{ fontWeight: 700, color: 'var(--emerald)' }}>{t.allSettled}</p>
              ) : (
                <div className="sf-tx-list">
                  {audit.minimumTransfers.map((tx) => (
                    <div key={tx.stepNumber} className="sf-tx-card">
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.3rem' }}>
                          <span className="sf-avatars" aria-hidden="true">
                            <span className="sf-monogram">{initialsOf(tx.fromName)}</span>
                            <span>→</span>
                            <span className="sf-monogram to">{initialsOf(tx.toName)}</span>
                          </span>
                          <strong>{tx.fromName}</strong> → <strong>{tx.toName}</strong>
                        </div>
                        <div style={{ fontSize: '0.74rem', color: 'var(--muted)', marginTop: '0.2rem' }}>
                          {tx.explanation}
                        </div>
                      </div>
                      <span className="sf-tx-amt">
                        {formatMinorUnits(tx.amountMinor, audit.currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="sf-dark-proof">
                <h3>✓ BigInt Zero-Loss Proof &amp; PL/pgSQL Guard</h3>
                <p>
                  IEEE-754 floats are banned. Every expense allocation satisfies{' '}
                  <code>∑(shares) == amount_minor</code>, and PostgreSQL trigger{' '}
                  <code>trg_immutable_ledger</code> blocks UPDATE/DELETE on confirmed rows.
                </p>
              </div>
            </aside>
          </div>

          <section className="sf-card">
            <h2>{t.auditTrailTitle}</h2>
            <div className="sf-journal">
              {[...audit.entries].reverse().map((entry) => {
                const isReversal = entry.entryKind === 'REVERSAL';
                const alreadyReversed = reversedTargetIds.has(entry.entryId);
                return (
                  <article key={entry.entryId} className={`sf-entry ${isReversal ? 'reversal' : ''}`}>
                    <div className="sf-entry-head">
                      <div>
                        <span className="sf-seq">#{entry.sequenceNo}</span>{' '}
                        <strong>{entry.description}</strong>
                        {isReversal && <span className="sf-rev-tag">{t.reversedTag}</span>}
                        <div className="sf-entry-meta">
                          Paid by <strong>{memberNameMap.get(entry.payerMemberId)}</strong> · Mode:{' '}
                          <code>{entry.splitMode}</code>
                        </div>
                      </div>
                      <div className="sf-entry-right">
                        <strong className="tabular">
                          {formatMinorUnits(entry.amountMinor, audit.currency)}
                        </strong>
                        {!isReversal && !alreadyReversed && (
                          <button
                            type="button"
                            className="sf-btn-reverse"
                            disabled={submitting}
                            onClick={() => void handleReverse(entry.entryId)}
                          >
                            {t.reverseBtn}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="sf-alloc-chips">
                      {entry.allocations.map((a) => (
                        <span key={a.memberId} className="sf-alloc-chip">
                          {memberNameMap.get(a.memberId)}:{' '}
                          <strong>{formatMinorUnits(a.shareMinor, audit.currency)}</strong>
                          {a.remainderApplied ? ` (${t.remainderBadge})` : ''}
                        </span>
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        </main>
      )}
    </div>
  );
}
