-- Migration: 0570_pms_inbox_reply_drafts
-- Owner: pms / VAY-2527
--
-- A reply an AI app saved as a draft in a guest conversation (VAY-2527, decision 250): it waits in
-- the Inbox reply box, marked "AI draft", until a person sends it, discards it, or Undo removes it.
-- Nothing reaches the guest until a person presses Send. One draft per conversation: vayada never
-- writes over one that waits. A reply sent while a draft waits removes it, and is checked for
-- another booking's email, phone number or booking reference first.
--
-- The draft's text is staff-visible hotel data like the conversation's own messages; it goes with
-- the conversation. The person the AI app acted for goes with them. An ordinary table: the API
-- login gets its DML from the default privileges, no GRANT here.

SET LOCAL lock_timeout = '5s';

CREATE TABLE pms.inbox_reply_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL REFERENCES hotel_catalog.properties(id),
  thread_id UUID NOT NULL,
  body TEXT NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 20000),
  -- The newest guest message when it was saved: the box says when newer ones came in.
  based_through_message_id UUID,
  -- The person the AI app acted for, and the AI change that saved it.
  made_for_user_id UUID NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  ai_operation_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scope_key TEXT GENERATED ALWAYS AS (
    platform.tenant_scope_key('property', NULL::UUID, property_id)
  ) STORED,
  CONSTRAINT uq_pms_inbox_reply_drafts_thread UNIQUE (thread_id),
  CONSTRAINT fk_pms_inbox_reply_drafts_thread_property
    FOREIGN KEY (thread_id, property_id)
    REFERENCES pms.message_threads(id, property_id) ON DELETE CASCADE
);

-- The person's own rows when they are deleted.
CREATE INDEX idx_pms_inbox_reply_drafts_user ON pms.inbox_reply_drafts (made_for_user_id);

COMMENT ON TABLE pms.inbox_reply_drafts IS
  'VAY-2527: a reply an AI app saved as a draft in a guest conversation; a person sends or discards it.';
COMMENT ON COLUMN pms.inbox_reply_drafts.ai_operation_id IS
  'The AI change (platform.ai_operations) that saved it; Undo of that change discards it.';
