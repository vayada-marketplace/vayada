# Delivery check (VAY-2720)

next-api checks every 15 minutes (first run 3 minutes after start) that prices reach Channex and booking emails
reach guests and hotels. It only reads: each part in its own read-only transaction of at most 20 seconds, the
booking-email parts first. A part it can't read is logged (`Delivery check couldn't read`, with `part`) and left
out of that run, so it never reads as fixed.

It emails the database alarms' address (`AI_SPEND_ALERT_EMAIL`) once when a problem starts and once when it's
fixed, per hotel and kind, at most once an hour each. What was last emailed is kept in
`platform.product_audit_events` (`platform.monitoring.delivery_check.broken|fixed`), so a restart or release
doesn't repeat it.

Log lines: `Delivery check` (each run, with `failing`), `Delivery check alert sent`, `Delivery check failed`.
Switch off: `DELIVERY_CHECK_ENABLED=false`. It also needs background workers, the target PMS source and booking
email delivery.

Channex kinds cover the hotels the Channex worker serves: an active claim on a connected connection, without our
test hotels (`RESERVED_TEST_CHANNEX_IDS`).

| Kind                 | Problem when                                                                                                                                                                                                                                                                                                                                 | What to look at                                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sync_stuck`         | A full price sync (`platform.jobs`, queue `pms.channex.management`, `sync_ari`) has been queued over an hour without being picked up, or running for over an hour.                                                                                                                                                                           | Is the Channex management worker running? Its log for that hotel. A sync that failed for good shows in the hourly pricing check as `channex_failed` instead. |
| `send_stuck`         | A price send (ongoing, or a first upload) has had no answer for over an hour (`state = 'unresolved'`).                                                                                                                                                                                                                                       | It blocks every later send of that rate. Worker log; the send needs reconciling.                                                                             |
| `nights_unconfirmed` | Nights of the next 12 months whose newest price send Channex hasn't confirmed (released, or `unverified`) for over an hour, although a full price sync finished after it, for an open offer on the current binding. Left out for a run while a send is under way, and for a hotel whose sync skips offers (the pricing check reports those). | That sync should have sent them again (VAY-2702). Worker log and the Channel manager page.                                                                   |
| `emails_late`        | A booking email (`platform.jobs`, queue `platform.email`) has waited over 30 minutes to be sent, or has been sending for over 30 minutes.                                                                                                                                                                                                    | next-api's booking email delivery and Resend. A job that crashed on its last try stays `running` for good and needs fixing by hand.                          |
| `emails_failed`      | A booking email failed for good (`dead_lettered`) in the last 24 hours. Each one emails once, with its job id; there's no "fixed" email.                                                                                                                                                                                                     | `platform.job_attempts` of that job for the error. The guest or hotel didn't get it: tell them another way.                                                  |
