-- Migration: 0564_pms_channex_messaging_app_tiga_aether
-- Owner: domain-pms (Inbox) / VAY-2605. Released with Flamur's yes (decisions 243 and 245,
-- 2026-12-04): Booking.com and Airbnb messages in the PMS Inbox for Tiga and Aether.
--
-- Channex has the Messages app (channex_messages) on both hotels' properties, but their PMS
-- connections still say it is missing (messaging_app_installed false, read-only check of
-- 2026-11-24). Message intake, replies and delivery all require the flag. The PMS sets it through
-- install_messaging, which stays off under the claimed Channex scope, so this sets it directly for
-- the two owned hotels: Tiga (e69e1898-…) and Aether (66693053-…).
--
-- The flag alone imports and sends nothing: messages come in only for hotels on
-- PMS_CHANNEX_MESSAGE_PROPERTY_IDS (with a Channex message webhook), and replies go out only for
-- hotels on PMS_CHANNEX_MESSAGE_REPLY_PROPERTY_IDS. Only a connected (or degraded) Channex
-- connection changes. A database without these hotels (tests, local, staging) is left unchanged.
-- Expected on production (dry-run count in the PR): 2 rows.
-- Rollback: this image and later ones hold OTA replies for unlisted hotels. An older image would
-- offer a reply box on any OTA conversation of these two hotels that fails on send; before rolling
-- back below this release, set the flag back to false for both connections.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

UPDATE pms.channel_connections
SET messaging_app_installed = TRUE, updated_at = now()
WHERE provider = 'channex'
  AND property_id IN (
    'e69e1898-67ce-4d5f-95b8-ede41a44e336'::uuid,
    '66693053-997e-47d8-81e6-9297357cc58e'::uuid
  )
  AND connection_status IN ('connected', 'degraded')
  AND NOT messaging_app_installed;
