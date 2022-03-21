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
