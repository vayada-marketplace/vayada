-- Migration: 0566_platform_ai_operation_undo
-- Owner: platform / VAY-2559
--
-- Undo for AI changes (plan 3.6). An undo is its own AI change: one more platform.ai_operations
-- row, run by the same executor through the same routes, as the person who pressed Undo. It names
-- the change it undoes; its request carries the versions that change left behind, so the route
-- refuses it when a person changed the record since (compare-and-swap), and nothing is
-- overwritten.
--
-- undo_state keeps what the record was before the change, where its own answer can't tell (a
-- room's status, a conversation's state, a released block's reason), read with the change's
-- expected versions when the AI asked. It can hold text a person wrote (a block's reason), so it
-- goes with the row (90 days, the account, the property or the user).
--
-- One undo per change: at most one undo of a change is running or done. A refused or failed undo
-- leaves the change as it was, and can be tried again.

SET LOCAL lock_timeout = '5s';

ALTER TABLE platform.ai_operations
  ADD COLUMN undoes_operation_id UUID REFERENCES platform.ai_operations(id) ON DELETE CASCADE,
  ADD COLUMN undo_state JSONB
    CHECK (jsonb_typeof(undo_state) = 'object' AND octet_length(undo_state::text) <= 8192),
  -- An undo runs at once: nobody is asked first.
  ADD CONSTRAINT chk_platform_ai_operations_undo
    CHECK (undoes_operation_id IS NULL OR action_group = 'do');

CREATE UNIQUE INDEX uq_platform_ai_operations_undo
  ON platform.ai_operations (undoes_operation_id) WHERE status IN ('running', 'done');
-- A change's undos, newest first (the card's Undo state), and the cascade from the change.
CREATE INDEX idx_platform_ai_operations_undoes
  ON platform.ai_operations (undoes_operation_id, created_at DESC)
  WHERE undoes_operation_id IS NOT NULL;
