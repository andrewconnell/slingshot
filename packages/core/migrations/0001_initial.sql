-- Initial Slingshot schema. D1 is the source of truth, and KV holds a
-- disposable projection of link and domain rows (see src/types.ts).
--
-- Conventions:
-- - ids are TEXT UUIDs, and times are ISO 8601 TEXT. The app supplies
--   both, so no column generates them.
-- - booleans are INTEGER 0 or 1.
-- - days are TEXT YYYY-MM-DD in UTC. Roll-ups upsert by primary key,
--   so one spelling per day keeps a re-run from counting twice.
-- - every statement uses IF NOT EXISTS, so running this file again on
--   a migrated database changes nothing.
--
-- Foreign keys: D1 enforces them by default, as if PRAGMA foreign_keys
-- were ON, so this file does not set the pragma. Rows that only make
-- sense with their parent use ON DELETE CASCADE. Every child of link
-- does. Rows that hold data worth keeping use ON DELETE RESTRICT, so
-- the parent cannot be deleted by accident. The exception is
-- change_log, which has no foreign key at all, so it outlives what it
-- records.

-- The owner of domains, tags, templates and tokens. One row in v1.
CREATE TABLE IF NOT EXISTS account (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- An OAuth sign-in mapped to an account. The allow-list of who may
-- sign in is instance configuration, not data. CASCADE: a sign-in
-- means nothing without its account.
CREATE TABLE IF NOT EXISTS identity (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  provider   TEXT NOT NULL,
  subject    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (provider, subject)
);

-- A shortlink hostname, stored lowercase. RESTRICT on account: deleting
-- an account must not take its domains, and so its links, with it.
-- The fallback for an unknown slug is a redirect to fallback_url or a
-- plain 404 page, and fallback_url is set only for a redirect.
CREATE TABLE IF NOT EXISTS domain (
  id                  TEXT PRIMARY KEY,
  account_id          TEXT NOT NULL
                        REFERENCES account (id) ON DELETE RESTRICT,
  hostname            TEXT NOT NULL UNIQUE
                        CHECK (hostname = lower(hostname)),
  root_destination    TEXT,
  fallback_kind       TEXT NOT NULL DEFAULT 'not-found'
                        CHECK (fallback_kind IN ('redirect', 'not-found')),
  fallback_url        TEXT,
  -- RESTRICT: a template that is a default must be unset before it can
  -- be deleted, so a domain never loses its default silently.
  default_template_id TEXT REFERENCES template (id) ON DELETE RESTRICT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  CHECK ((fallback_kind = 'redirect') = (fallback_url IS NOT NULL))
);

-- A shortlink. The slug uses the default BINARY collation, so it is
-- case-sensitive: never add COLLATE NOCASE. RESTRICT on domain: links
-- are the data the service exists to keep, so a domain cannot be
-- deleted while it has any.
CREATE TABLE IF NOT EXISTS link (
  id                      TEXT PRIMARY KEY,
  domain_id               TEXT NOT NULL
                            REFERENCES domain (id) ON DELETE RESTRICT,
  slug                    TEXT NOT NULL,
  destination             TEXT NOT NULL,
  title                   TEXT,
  status                  INTEGER NOT NULL DEFAULT 302
                            CHECK (status IN (301, 302, 307, 308)),
  utm_source              TEXT,
  utm_medium              TEXT,
  utm_campaign            TEXT,
  utm_term                TEXT,
  utm_content             TEXT,
  starts_at               TEXT,
  expires_at              TEXT,
  expired_destination     TEXT,
  -- OpenGraph data fetched from the destination, and per-link
  -- overrides. An override, when set, wins over the fetched value.
  og_title                TEXT,
  og_description          TEXT,
  og_image                TEXT,
  og_site_name            TEXT,
  og_title_override       TEXT,
  og_description_override TEXT,
  og_image_override       TEXT,
  og_site_name_override   TEXT,
  og_passthrough          INTEGER NOT NULL DEFAULT 0
                            CHECK (og_passthrough IN (0, 1)),
  -- Set by the health check. NULL until the first check. An open set
  -- on purpose: the design spec lists no fixed values, and the check
  -- may learn new outcomes, so no CHECK constrains it.
  health_status           TEXT,
  health_http_status      INTEGER,
  health_checked_at       TEXT,
  source                  TEXT NOT NULL DEFAULT 'created'
                            CHECK (source IN ('created', 'shortio-import')),
  shortio_id              TEXT,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  UNIQUE (domain_id, slug)
);

-- The import is keyed by the short.io link id, so it is unique when
-- set. Links created here have none.
CREATE UNIQUE INDEX IF NOT EXISTS link_shortio_id_uq
  ON link (shortio_id) WHERE shortio_id IS NOT NULL;

-- A tag name, unique per account. CASCADE: tags are labels that mean
-- nothing without their account.
CREATE TABLE IF NOT EXISTS tag (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (account_id, name)
);

-- CASCADE from both sides: removing a link or a tag removes the pair.
CREATE TABLE IF NOT EXISTS link_tag (
  link_id TEXT NOT NULL REFERENCES link (id) ON DELETE CASCADE,
  tag_id  TEXT NOT NULL REFERENCES tag (id) ON DELETE CASCADE,
  PRIMARY KEY (link_id, tag_id)
);

-- Search by tag.
CREATE INDEX IF NOT EXISTS link_tag_tag_id_idx ON link_tag (tag_id);

-- Defaults applied when a link is created from the template. Values
-- passed explicitly win. CASCADE on account and domain: a template is
-- only defaults, and a domain cannot be deleted while it has links.
CREATE TABLE IF NOT EXISTS template (
  id             TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  domain_id      TEXT NOT NULL REFERENCES domain (id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  -- JSON array of tag names
  default_tags   TEXT,
  utm_source     TEXT,
  utm_medium     TEXT,
  utm_campaign   TEXT,
  utm_term       TEXT,
  utm_content    TEXT,
  -- with variables such as {stem}. NULL means a random slug.
  slug_pattern   TEXT,
  -- how long a new link lives, as an ISO 8601 duration. NULL means
  -- links do not expire.
  default_expiry TEXT,
  og_passthrough INTEGER NOT NULL DEFAULT 0
                   CHECK (og_passthrough IN (0, 1)),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (account_id, name)
);

-- Clicks per link per day. source is edge for clicks served here and
-- shortio for imported history. CASCADE: counts of a deleted link.
CREATE TABLE IF NOT EXISTS click_daily (
  link_id TEXT NOT NULL REFERENCES link (id) ON DELETE CASCADE,
  date    TEXT NOT NULL
            CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
              AND substr(date, 6, 2) BETWEEN '01' AND '12'
              AND substr(date, 9, 2) BETWEEN '01' AND '31'),
  source  TEXT NOT NULL CHECK (source IN ('shortio', 'edge')),
  clicks  INTEGER NOT NULL CHECK (clicks >= 0),
  PRIMARY KEY (link_id, date, source)
);

-- The nightly roll-up and range queries select by day.
CREATE INDEX IF NOT EXISTS click_daily_date_idx ON click_daily (date);

-- Clicks per link by one dimension. period is a day, or all for the
-- whole-period totals that the short.io import provides. CASCADE:
-- counts of a deleted link.
CREATE TABLE IF NOT EXISTS click_breakdown (
  link_id   TEXT NOT NULL REFERENCES link (id) ON DELETE CASCADE,
  period    TEXT NOT NULL
              CHECK (period = 'all' OR (period GLOB
                '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                AND substr(period, 6, 2) BETWEEN '01' AND '12'
                AND substr(period, 9, 2) BETWEEN '01' AND '31')),
  dimension TEXT NOT NULL
              CHECK (dimension IN ('country', 'referrer_host', 'browser',
                'os', 'device_class')),
  value     TEXT NOT NULL,
  source    TEXT NOT NULL CHECK (source IN ('shortio', 'edge')),
  clicks    INTEGER NOT NULL CHECK (clicks >= 0),
  PRIMARY KEY (link_id, period, dimension, value, source)
);

-- Requests for unknown slugs per domain, path and day. CASCADE: a
-- report about a domain that no longer exists.
CREATE TABLE IF NOT EXISTS not_found_daily (
  domain_id          TEXT NOT NULL REFERENCES domain (id) ON DELETE CASCADE,
  path               TEXT NOT NULL,
  date               TEXT NOT NULL
                       CHECK (date GLOB
                         '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                         AND substr(date, 6, 2) BETWEEN '01' AND '12'
                         AND substr(date, 9, 2) BETWEEN '01' AND '31'),
  hits               INTEGER NOT NULL CHECK (hits >= 0),
  last_referrer_host TEXT,
  PRIMARY KEY (domain_id, path, date)
);

-- The not-found report lists one domain over a range of days.
CREATE INDEX IF NOT EXISTS not_found_daily_domain_date_idx
  ON not_found_daily (domain_id, date);

-- A bearer token for the CLI and scripts. Only its hash is stored.
-- revoked_at is NULL while the token is valid. CASCADE: a credential
-- of a deleted account must stop working.
CREATE TABLE IF NOT EXISTS api_token (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);

-- Who changed which link, when, before and after. link_id and actor_id
-- have no foreign key on purpose: the log must outlive the deleted
-- link, and the revoked or deleted token, that it records. batch_id
-- groups the rows of one bulk change, so a bad one can be traced.
CREATE TABLE IF NOT EXISTS change_log (
  id          TEXT PRIMARY KEY,
  link_id     TEXT NOT NULL,
  actor_kind  TEXT NOT NULL CHECK (actor_kind IN ('identity', 'api_token')),
  actor_id    TEXT NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  batch_id    TEXT,
  -- JSON of the link row. NULL before a create and after a delete.
  before_json TEXT,
  after_json  TEXT,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS change_log_link_id_idx
  ON change_log (link_id, created_at);

CREATE INDEX IF NOT EXISTS change_log_batch_id_idx
  ON change_log (batch_id) WHERE batch_id IS NOT NULL;
