# Architecture & Design Decisions — SplitFair (Month 03 · Mar 2022)

## 1. Problem Statement
Shared households in Kigali, cooperative committee retreats, and informal group trips (e.g., Lake Kivu or Musanze weekends) suffer from disputes when:
1. Naive JavaScript floating-point math (`100 / 3 = 33.333333...`) drops or invents pennies/francs (`33.33 * 3 = 99.99 != 100.00`).
2. N-party groups execute `O(N²)` bilateral mobile-money transfers instead of the minimum set of net settlements.
3. Silent edits or deletions of shared expenses destroy group trust.

## 2. System Topology & Mathematical Invariants

```
┌───────────────────────────────────────────────────────────────────────────┐
│ Tri-Lingual Group Expense UI (EN / RW / FR · 360px Responsive)            │
│  • Expense Composer (Equal · Basis-Point % · Exact Minor-Unit Shares)     │
│  • Step-by-Step Audit Breakdown (Remainder Proof + Net Balance Zero Sum)  │
└────────────────────────────────────┬──────────────────────────────────────┘
                                     │ Idempotency-Key + Strict Zod Payload
                                     ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ SplitFair Engine & Express API                                            │
│  1. Integer Minor-Unit Allocator (Largest-Remainder / Hamilton Method)    │
│     Invariant: Σ member_share_minor == amount_minor                       │
│  2. Net Position Conservation                                             │
│     Invariant: Σ (paid_minor[i] - owed_minor[i]) == 0                     │
│  3. Minimum-Transfer Debt Simplifier (Greedy Max-Creditor / Max-Debtor)   │
│     Invariant: Post-settlement net balance == 0 for every participant     │
└────────────────────────────────────┬──────────────────────────────────────┘
                                     ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ PostgreSQL 16 (PGlite Embedded / Docker PG) + PL/pgSQL Triggers           │
│  • expense_entries & expense_allocations (BIGINT minor units only)        │
│  • BEFORE UPDATE OR DELETE trigger raises exception; reversals append row │
└───────────────────────────────────────────────────────────────────────────┘
```

## 3. Architecture Decision Records (ADRs)

### ADR-001: Integer Minor-Unit Arithmetic & Basis-Point Percentages
- **Decision**: Represent all money as safe integers in minor units (`cents` for `USD`/`EUR`, `francs` for `RWF`) and percentages in basis points (`10,000 bps = 100.00%`). Reject any non-integer float at the API boundary.
- **Remainder Rule**: Compute exact integer quotient `floor((total * weight) / weightSum)` and distribute the exact integer remainder `R` (`0 <= R < N`) one minor unit at a time ordered by largest fractional numerator `(total * weight) % weightSum`, breaking ties deterministically by member index rotated by `entrySequence % N` for fairness across consecutive bills.

### ADR-002: Append-Only Expense Ledger Protected by PostgreSQL Triggers
- **Decision**: Confirmed `expense_entries` and `expense_allocations` rows cannot be updated or deleted (`trg_expense_entries_immutable`). Cancelling a mistaken bill posts an explicit `REVERSAL` entry (`entry_kind = 'REVERSAL'`, `reverses_entry_id = <original>`) that negates the original paid and owed minor units visibly in the audit log.
