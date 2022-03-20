# SplitFair — Zero-Penny-Loss Group Expense & Debt Simplification Engine

> **Engineering Progression Manual (2022–2025)** · Month 03 (March 2022)  
> **Domain**: Personal & Group Finance (Shared Households, Trips & Community Events)  
> **Core Invariants**: Pure `BigInt` Minor-Unit Arithmetic · Zero Penny Loss (1,000-Trial Randomized Proof) · Minimum-Transfer Debt Simplification · PostgreSQL PL/pgSQL Append-Only Triggers · EN/RW/FR 360px UI

## 1. Societal Problem Solved
Informal group trips, shared Kigali households, and community events suffer from disputed expenses and rounding drift when naive apps divide currency using IEEE-754 floating-point numbers (`100 / 3 = 33.33`) or allow silent edits to past bills.

**SplitFair** guarantees exact minor-unit conservation using Largest-Remainder (Hamilton) integer math, simplifies `N`-party debts into at most `N - 1` transfers with a clear step-by-step audit breakdown, and enforces append-only history at the PostgreSQL trigger level.
