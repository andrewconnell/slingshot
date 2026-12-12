-- Links are listed and searched newest first, paged by
-- (created_at, id). IF NOT EXISTS keeps a re-run a no-op.
-- Expand only: no column LINK_SQL or DOMAIN_SQL reads changes, so
-- either Worker may deploy first (.claude/rules/WORKERS.md).
CREATE INDEX IF NOT EXISTS link_created_at_id_idx
  ON link (created_at, id);
