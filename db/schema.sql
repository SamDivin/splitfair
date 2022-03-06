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

