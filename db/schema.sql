-- SplitFair (Month 03 · Mar 2022)
-- PostgreSQL Append-Only Group Expense & Settlement Schema (Integer Minor Units Only)

CREATE TABLE IF NOT EXISTS expense_groups (
    group_id    TEXT PRIMARY KEY,
    name        TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
    currency    TEXT NOT NULL CHECK (currency IN ('RWF', 'USD', 'EUR')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS group_members (
    member_id     TEXT PRIMARY KEY,
    group_id      TEXT NOT NULL REFERENCES expense_groups(group_id),
    display_name  TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 80),
    seat_index    INTEGER NOT NULL CHECK (seat_index >= 0),
    UNIQUE (group_id, seat_index)
);

CREATE TABLE IF NOT EXISTS expense_entries (
    entry_id           TEXT PRIMARY KEY,
    group_id           TEXT NOT NULL REFERENCES expense_groups(group_id),
    sequence_no        INTEGER NOT NULL CHECK (sequence_no >= 1),
    entry_kind         TEXT NOT NULL CHECK (entry_kind IN ('EXPENSE', 'REVERSAL')),
    description        TEXT NOT NULL CHECK (char_length(description) BETWEEN 2 AND 140),
    payer_member_id    TEXT NOT NULL REFERENCES group_members(member_id),
    amount_minor       BIGINT NOT NULL CHECK (
        (entry_kind = 'EXPENSE' AND amount_minor > 0) OR
        (entry_kind = 'REVERSAL' AND amount_minor < 0)
    ),
    split_mode         TEXT NOT NULL CHECK (split_mode IN ('EQUAL', 'PERCENT_BPS', 'EXACT', 'REVERSAL')),
    reverses_entry_id  TEXT UNIQUE REFERENCES expense_entries(entry_id),
    correlation_id     TEXT NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (group_id, sequence_no),
    CHECK (
        (entry_kind = 'EXPENSE' AND reverses_entry_id IS NULL) OR
        (entry_kind = 'REVERSAL' AND reverses_entry_id IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS expense_allocations (
    entry_id          TEXT NOT NULL REFERENCES expense_entries(entry_id),
    member_id         TEXT NOT NULL REFERENCES group_members(member_id),
    share_minor       BIGINT NOT NULL,
    remainder_applied BOOLEAN NOT NULL DEFAULT FALSE,
    basis_points      INTEGER,
    PRIMARY KEY (entry_id, member_id)
);

CREATE TABLE IF NOT EXISTS idempotency_receipts (
    idempotency_key TEXT PRIMARY KEY CHECK (char_length(idempotency_key) BETWEEN 16 AND 128),
    request_sha256  CHAR(64) NOT NULL,
    status_code     INTEGER NOT NULL,
    response_json   JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Append-Only Trigger: Confirmed expense entries and allocations can NEVER be updated or deleted
CREATE OR REPLACE FUNCTION prevent_splitfair_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Append-only violation on %: confirmed rows are immutable. Post a REVERSAL entry instead.', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_expense_entries_immutable ON expense_entries;
CREATE TRIGGER trg_expense_entries_immutable
BEFORE UPDATE OR DELETE ON expense_entries
FOR EACH ROW EXECUTE FUNCTION prevent_splitfair_mutation();

DROP TRIGGER IF EXISTS trg_expense_allocations_immutable ON expense_allocations;
CREATE TRIGGER trg_expense_allocations_immutable
BEFORE UPDATE OR DELETE ON expense_allocations
FOR EACH ROW EXECUTE FUNCTION prevent_splitfair_mutation();
