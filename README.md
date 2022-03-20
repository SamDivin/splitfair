# SplitFair — Zero-Penny-Loss Group Expense & Debt Simplification Engine

> **Engineering Progression Manual (2022–2025)** · Month 03 (March 2022)  
> **Domain**: Personal & Group Finance (Shared Households, Trips & Community Events)  
> **Core Invariants**: Pure `BigInt` Minor-Unit Arithmetic · Zero Penny Loss (1,000-Trial Randomized Proof) · Minimum-Transfer Debt Simplification · PostgreSQL PL/pgSQL Append-Only Triggers · EN/RW/FR 360px UI

## 1. Societal Problem Solved
Informal group trips, shared Kigali households, and community events suffer from disputed expenses and rounding drift when naive apps divide currency using IEEE-754 floating-point numbers (`100 / 3 = 33.33`) or allow silent edits to past bills.

**SplitFair** guarantees exact minor-unit conservation using Largest-Remainder (Hamilton) integer math, simplifies `N`-party debts into at most `N - 1` transfers with a clear step-by-step audit breakdown, and enforces append-only history at the PostgreSQL trigger level.

## 2. Mathematical & Database Invariants

| Invariant | Formula / Rule | Automated Test |
|---|---|---|
| **Zero Penny/Franc Loss** | `Σ allocations[i].shareMinor === expense.amountMinor` | `tests/split.math.test.ts` (1,000 random groups) |
| **Net Balance Conservation** | `Σ (paidMinor[i] - owedMinor[i]) === 0` | `tests/split.math.test.ts` |
| **Minimum-Transfer Settlement** | `transfers.length <= N - 1` & post-settlement net `=== 0` | `tests/split.math.test.ts` |
| **Append-Only Ledger** | `BEFORE UPDATE OR DELETE` trigger raises PG exception; corrections require `REVERSAL` | `tests/postgres.triggers.test.ts` |
| **Adversarial Input Defense** | Rejects floats (`19.99`), unbalanced bps, key-mismatch replays (`422`), `__proto__` | `tests/security.adversarial.test.ts` |

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md), and [`db/schema.sql`](db/schema.sql).

## 3. Quick Start & Verification

```bash
npm install
npm run build
npm run typecheck
npm test          # Runs 1,000-split math proof + real PostgreSQL trigger & security tests
npm start         # Starts on http://0.0.0.0:4003
```

### Run Security & PostgreSQL Trigger Attack Suites
```bash
npx vitest run tests/postgres.triggers.test.ts tests/security.adversarial.test.ts
```

## 4. Trade-Offs & Known Limitations
- **Single Currency per Group**: Each group ledger enforces one currency (`RWF`, `USD`, or `EUR`) so settlement proofs never depend on fluctuating exchange rates. High-precision multi-currency conversion arrives in Month 06 (`UnitCraft`).
