-- Indexes for the nightly jobs of issue #9: the roll-up, the health
-- check and the bulk plan prune.
-- Expand only: four new indexes and no column change, so no column
-- that LINK_SQL or DOMAIN_SQL reads changes and either Worker may
-- deploy first (.claude/rules/WORKERS.md). IF NOT EXISTS on every
-- statement keeps a re-run a no-op.

-- The roll-up's per-day delete of a day's edge breakdowns.
CREATE INDEX IF NOT EXISTS click_breakdown_period_source_idx
  ON click_breakdown (period, source);

-- The roll-up's per-day delete of a day's not-found rows.
CREATE INDEX IF NOT EXISTS not_found_daily_date_idx
  ON not_found_daily (date);

-- The health check's batch order: never checked first, then oldest.
CREATE INDEX IF NOT EXISTS link_health_checked_at_idx
  ON link (health_checked_at, id);

-- The nightly prune of expired bulk plans across all accounts.
CREATE INDEX IF NOT EXISTS bulk_plan_expires_idx
  ON bulk_plan (expires_at);
