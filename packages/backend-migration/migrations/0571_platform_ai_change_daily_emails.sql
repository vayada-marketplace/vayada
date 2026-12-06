-- Migration: 0571_platform_ai_change_daily_emails
-- Owner: platform / VAY-2559
--
-- The owner's daily email of AI changes (decision 262, 2026-12-06): at 07:00 hotel time every
-- owner of an account gets one email listing the AI changes made there the day before, only on
-- days with AI changes. One row per owner, account and day says the email was claimed and whether
-- it went out, so it goes out once however many API tasks run the job, and a failed send is tried
-- again a few times (the email provider drops a repeat of the same idempotency key).
--
-- Ids, the day, a count and a status only: no names, no change text. The job deletes rows after
-- 90 days, with the account or the person. An ordinary table: the API login gets its DML from the
-- default privileges, no GRANT here.

SET LOCAL lock_timeout = '5s';

CREATE TABLE platform.ai_change_daily_emails (
  organization_id  UUID        NOT NULL REFERENCES identity.organizations(id) ON DELETE CASCADE,
  -- The owner the email is for.
  user_id          UUID        NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  -- The hotel day the email is about.
  summary_date     DATE        NOT NULL,
  -- How many AI changes it named.
  change_count     INTEGER     NOT NULL CHECK (change_count >= 1),
  status           TEXT        NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  attempts         INTEGER     NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  claimed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at          TIMESTAMPTZ,
  PRIMARY KEY (organization_id, user_id, summary_date),
  CONSTRAINT chk_platform_ai_change_daily_emails_sent CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);

-- Retention, and the person's own rows when they are deleted.
CREATE INDEX idx_platform_ai_change_daily_emails_date
  ON platform.ai_change_daily_emails (summary_date);
CREATE INDEX idx_platform_ai_change_daily_emails_user
  ON platform.ai_change_daily_emails (user_id);

COMMENT ON TABLE platform.ai_change_daily_emails IS
  'VAY-2559: the owner''s daily email of AI changes, once per owner, account and hotel day.';
