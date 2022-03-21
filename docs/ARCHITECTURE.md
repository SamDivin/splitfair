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
