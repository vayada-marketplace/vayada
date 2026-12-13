# Channex availability sync stopped runbook

A hotel's `channex.sync_ari` job (queue `pms.channex.management`) ended without getting its update
into Channex: its tries ran out, or Channex refused the update. Until a later sync goes through,
Booking.com and Airbnb may show the hotel's previous free rooms, open nights and prices. They
could sell a room the hotel no longer has.

## How you find out

Every failure of a `channex.sync_ari` job updates the hotel's `pms.channel_sync_status` row for the
`ari` domain (`pmsChannexManagementTargetState.ts`). Its `status` is `degraded` while a retry is
scheduled and `failed` once the job is dead-lettered. A dead letter after an expired worker lease
counts too.

- **PMS → Channel manager:**
  - While a retry is scheduled, the card "New prices haven't reached Booking.com and Airbnb yet"
    shows the time of the next try.
  - Once the job is dead-lettered, the card "New prices aren't reaching Booking.com and Airbnb"
    offers Sync now to those who may press it (VAY-2625). After a refusal by Channex
    (`last_error_code` `provider_rejected`), its text says Channex refused the last update and
    asks the hotel to contact the vayada team, with no Sync now prompt.
- **The bell** (`bookingHostNotifications.ts`) shows a failed sync, and a `degraded` one whose
  retry is late.
- **next-api logs** (`/ecs/vayada-next-api`): "Channex management operation was dead-lettered",
  with the hotel and the reason.

The next successful sync sets the status back to `ok`, and the card and the bell notice clear.

## What happens by itself

A new sync starts with the hotel's next change. Without one, it starts at the latest at midnight
hotel time: the schedule's fingerprint includes the hotel's local date (`pmsChannexAriSchedule.ts`).
A sync sends only the nights and dates that differ from what Channex last confirmed.

## Read-only checks

Production reads go through the platform read-only counts runner. Channex reads are GET only, with
the key from SSM in an environment variable that is never printed. No writes, no guest data.

1. `pms.channel_sync_status` for the hotel, `sync_domain = 'ari'`: `status`, `last_error_code`,
   `last_error_message`, `last_attempt_at` and `last_success_at`.
2. The hotel's latest `channex.sync_ari` jobs on `pms.channex.management`: `status`,
   `attempts_count`, and `job_metadata` `lastErrorCode` and `lastErrorMessage`. Also their
   `platform.dead_letter_events` row and its `reason_code`.
3. For a hotel on batched sends (on `PMS_CHANNEX_AVAILABILITY_BATCH_PROPERTY_IDS`, or with an active
   `self_serve` claim while `PMS_CHANNEX_SELF_SERVE_BATCH` isn't `false`), the latest
   `pms.channex_room_availability_deliveries` row (`state`), its receipt (`outcome`,
   `http_status`, `has_warnings`, `warning_reason`) and its night checks (`confirmed` or
   `mismatched`).
4. In Channex: the last send's task (`GET /api/v1/tasks/<id>`) and the availability of the
   affected nights.

## What the reason means

- **Refused** (`provider_rejected`, or, on older rows, `invalid_state` with
  `(availability_batch_refused)` in the message): Channex answered the batch with a definite 4xx.
  The same values would most likely be refused again. Find the cause first, for example a room
  unmapped or closed in Channex, or a wrong id.
- **Still different** (`(availability_batch_mismatch_repeated)` in the message): a night still read
  back differently after it was sent again. Something on Channex's side keeps changing it, such as
  an OTA booking Channex counted, or a manual edit in Channex. Look for an `availability_drift`
  alert for the same nights.
- **Tries used up** (`provider_unavailable`, `timeout` or `rate_limited`, reason code
  `max_attempts_exhausted`): Channex was down, slow or rate limiting for every try. This usually
  passes by itself.
- **Lease expired** ("Channex worker lease expired after the final attempt"): the worker stopped in
  the middle of its last try, for example during a deploy.

## Fix

- After a passing failure, a new sync is enough: wait for the next change, or the hotel presses
  Sync now.
- After a refusal, fix the cause first, then start one new sync.
- vayada staff never press Sync now or Retry sync on a live hotel (today Tiga and Aether) without
  Flamur's yes. Never edit a dead-lettered job in the database; a new sync replaces it.

Related: `engineering/channex-operational-alerts.md`, VAY-2432, VAY-2565, VAY-2623 and VAY-2625.
