-- VAY-2656: vayada's revoke (the handover CLI) stops a hotel's self-serve set-up for good, also one
-- that already finished: its row becomes stopped with failure code `revoked` at whatever step it
-- reached, `ready` included, so the owner never sees a ready set-up on a released binding. Only
-- `revoked` may stop a finished set-up; done still means ready. Not a table the Channex worker reads,
-- so no worker digest moves.
SET LOCAL lock_timeout = '5s';

ALTER TABLE pms.channex_self_serve_setups
  DROP CONSTRAINT channex_self_serve_setups_done,
  ADD CONSTRAINT channex_self_serve_setups_done CHECK (
    (status = 'done' AND step = 'ready')
    OR (status <> 'done' AND (step <> 'ready' OR (status = 'stopped' AND failure_code = 'revoked'))));
