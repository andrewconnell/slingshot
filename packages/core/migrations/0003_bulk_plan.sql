-- Stored bulk dry runs: the admin's bulk dry run writes one row, and
-- the confirm applies it by id and digest.
-- Expand only: one new table and one index. Neither Worker's LINK_SQL
-- nor DOMAIN_SQL reads them, so either Worker may deploy first
-- (.claude/rules/WORKERS.md). IF NOT EXISTS on every statement keeps a
-- re-run a no-op.

-- One dry run of a bulk operation over a link filter. CASCADE: a plan
-- means nothing without its account.
CREATE TABLE IF NOT EXISTS bulk_plan (
  id             TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  operation_json TEXT NOT NULL,
  filter_json    TEXT NOT NULL,
  -- JSON [{ id, updatedAt, shortUrl, input }]: the rows the dry run
  -- will change, and the updated_at each had when it was read
  items_json     TEXT NOT NULL,
  digest         TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL,
  -- set once, by the confirm that claims the plan
  applied_at     TEXT
);

-- An account's plans by expiry, for pruning the expired ones.
CREATE INDEX IF NOT EXISTS bulk_plan_account_expires_idx
  ON bulk_plan (account_id, expires_at);
