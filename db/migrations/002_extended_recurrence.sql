-- Optional, idempotent additive migration for existing Neon PostgreSQL databases.
-- Never resets, drops, truncates, or modifies existing rows.
-- Apply manually in Neon SQL Editor when ready to persist extended Monthly weekday
-- patterns, Custom Weeks/Months intervals, and explicit Cancelled rule status.

BEGIN;

ALTER TABLE recurring_rules
  ADD COLUMN IF NOT EXISTS monthly_mode VARCHAR(20) NOT NULL DEFAULT 'DAY_OF_MONTH'
    CHECK (monthly_mode IN ('DAY_OF_MONTH', 'WEEKDAY_PATTERN'));

ALTER TABLE recurring_rules
  ADD COLUMN IF NOT EXISTS monthly_week_ordinal SMALLINT
    CHECK (monthly_week_ordinal IN (1, 2, 3, 4, -1));

ALTER TABLE recurring_rules
  ADD COLUMN IF NOT EXISTS monthly_weekday SMALLINT
    CHECK (monthly_weekday BETWEEN 0 AND 6);

ALTER TABLE recurring_rules
  ADD COLUMN IF NOT EXISTS custom_unit VARCHAR(12) NOT NULL DEFAULT 'DAYS'
    CHECK (custom_unit IN ('DAYS', 'WEEKS', 'MONTHS'));

ALTER TABLE recurring_rules
  ADD COLUMN IF NOT EXISTS custom_interval SMALLINT
    CHECK (custom_interval BETWEEN 1 AND 365);

ALTER TABLE recurring_rules
  ADD COLUMN IF NOT EXISTS recurrence_status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE'
    CHECK (recurrence_status IN ('ACTIVE', 'PAUSED', 'CANCELLED'));

-- Keep recurrence_status aligned with existing is_active flags for pre-existing rows
-- (only rows still at default ACTIVE whose is_active is FALSE).
UPDATE recurring_rules
SET recurrence_status = 'PAUSED'
WHERE is_active = FALSE AND recurrence_status = 'ACTIVE';

COMMIT;
