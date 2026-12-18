# Delivery check (VAY-2720)

next-api checks every 15 minutes (first run 3 minutes after start) that prices reach Channex and booking emails
reach guests and hotels. It only reads. It emails the database alarms' address (`AI_SPEND_ALERT_EMAIL`) once
when a problem starts and once when it's fixed, per hotel and kind, at most once an hour each. What was last
emailed is kept in `platform.product_audit_events` (`platform.monitoring.delivery_check.broken|fixed`), so a
restart or release doesn't repeat it.

Log lines: `Delivery check` (each run, with `failing`), `Delivery check alert sent`, `Delivery check failed`.
Switch off: `DELIVERY_CHECK_ENABLED=false`. It also needs background workers, the target PMS source and booking
email delivery.

| Kind                 | Problem when                                                                                                                                                                                                                          | What to look at                                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sync_stuck`         | A full price sync (`platform.jobs`, queue `pms.channex.management`, `sync_ari`) is queued over an hour without being picked up, or running for over an hour.                                                                          | Is the Channex management worker running? Its log for that hotel. A sync that failed for good shows in the hourly pricing check as `channex_failed` instead. |
| `nights_unconfirmed` | Nights of the next 12 months whose newest price send Channex hasn't confirmed (released, or `unverified`) for over an hour, for an open offer on the current binding, with no send for that rate under way and no newer first upload. | The sync sends such nights again (VAY-2702). If they stay, look at the worker log and the Channel manager page.                                              |
| `emails_late`        | A booking email (`platform.jobs`, queue `platform.email`) waits over 30 minutes to be sent, or has been sending for over 30 minutes.                                                                                                  | next-api's booking email delivery and Resend.                                                                                                                |
| `emails_failed`      | A booking email failed for good (`dead_lettered`) in the last 24 hours. "Fixed" means 24 hours without a new one.                                                                                                                     | `platform.job_attempts` of the job for the error. The guest or hotel didn't get it: tell them another way.                                                   |

Our own test hotels (`RESERVED_TEST_CHANNEX_IDS`) are left out.
