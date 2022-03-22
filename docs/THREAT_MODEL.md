# Threat Model — SplitFair (Month 03 · Mar 2022)

## 1. Assets Protected
1. **Monetary Conservation**: Zero penny/franc creation or loss across splits and debt simplification.
2. **Group Expense Non-Repudiation**: Append-only history of bills and reversals.
3. **API Availability & Idempotency**: Protection against duplicate mobile submissions and crafted payloads.

## 2. Attack Vectors & Mitigations

| ID | Threat / Attack Vector | Impact | Concrete Mitigation | Verification Test |
|---|---|---|---|---|
| TM-01 | **Floating-Point Drift / Fractional Injection**: Client submits `amountMinor: 19.99` or percentages summing to `99.9%`. | Unbalanced group ledger. | Zod `.int()` check + basis-point sum `=== 10000` + exact share sum `=== amountMinor` enforced on server and DB. | `tests/security.adversarial.test.ts` & `tests/split.math.test.ts`. |
| TM-02 | **Silent Bill Tampering or Deletion**: Malicious participant attempts to `UPDATE` or `DELETE` an earlier expense row. | Undetected balance manipulation. | PostgreSQL trigger `prevent_ledger_mutation()` blocks `UPDATE` and `DELETE` on `expense_entries` and `expense_allocations`. | `tests/postgres.triggers.test.ts`. |
| TM-03 | **Duplicate Expense Retry on Flaky Network**: Same bill posted twice when mobile connection drops. | Payer credited twice. | Mandatory `Idempotency-Key` stored with canonical SHA-256 hash in PostgreSQL `idempotency_receipts`; `422` on altered payload reuse. | `tests/security.adversarial.test.ts`. |
| TM-04 | **Double-Reversal Abuse**: Attacker reverses the same bill multiple times to invert debt. | Fraudulent credit generation. | PostgreSQL `UNIQUE (reverses_entry_id)` constraint guarantees an expense can be reversed at most once. | `tests/postgres.triggers.test.ts`. |
| TM-05 | **Prototype Pollution & JSON Bombs**: `__proto__` payloads or >16KB bodies. | Memory exhaustion or object prototype tampering. | Raw JSON key guard + `16kb` body limit + IP rate limiter. | `tests/security.adversarial.test.ts`. |

## 3. Known Limitations (Mar 2022 Scope)
- **Single-Currency per Group**: Each group operates in one declared currency (`RWF` or `USD`) to prevent FX conversion rounding ambiguity; multi-currency precision arrives in Month 06 (`UnitCraft`).
