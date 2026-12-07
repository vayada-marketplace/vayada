-- Migration: 0573_pms_review_reply_drafts
-- Owner: pms / VAY-2527
--
-- A response to a guest's review that an AI app saved as a draft (VAY-2527, decision 250): it waits
-- in the review's reply box, marked "AI draft", until a person submits it to the channel, discards
-- it, or Undo removes it. Nothing is published until a person presses Submit response. One draft
-- per review: vayada never writes over one that waits. A response is public, so while a draft waits
-- Submit is checked for the email, phone number or booking reference of any booking at the
-- property first; submitting removes the draft.
--
-- The draft's text is staff-visible hotel data like the review's own reply; it goes with the
-- review. The person the AI app acted for goes with them. An ordinary table: the API login gets its
-- DML from the default privileges, no GRANT here.

SET LOCAL lock_timeout = '5s';

CREATE TABLE pms.review_reply_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL REFERENCES hotel_catalog.properties(id),
  review_id UUID NOT NULL REFERENCES pms.channel_reviews(id) ON DELETE CASCADE,
  -- The reply route's own bound (pmsReviews.ts): at most 10000 characters.
  body TEXT NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 10000),
  -- The person the AI app acted for, and the AI change that saved it.
  made_for_user_id UUID NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  ai_operation_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scope_key TEXT GENERATED ALWAYS AS (
    platform.tenant_scope_key('property', NULL::UUID, property_id)
  ) STORED,
  CONSTRAINT uq_pms_review_reply_drafts_review UNIQUE (review_id)
);

-- The person's own rows when they are deleted.
CREATE INDEX idx_pms_review_reply_drafts_user ON pms.review_reply_drafts (made_for_user_id);

COMMENT ON TABLE pms.review_reply_drafts IS
  'VAY-2527: a response to a guest review an AI app saved as a draft; a person submits or discards it.';
COMMENT ON COLUMN pms.review_reply_drafts.ai_operation_id IS
  'The AI change (platform.ai_operations) that saved it; Undo of that change discards it.';
