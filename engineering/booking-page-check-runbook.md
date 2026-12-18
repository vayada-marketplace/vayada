# Booking page check (VAY-2718)

next-api checks every live hotel booking page every 15 minutes, as a guest's browser would
(`apps/api/src/domains/bookingPageCheck.ts`):

1. It opens the page at the hotel's own domain, or else at `<slug>.booking.vayada.com`.
2. It asks the page's own `/api/booking-web/hotels/<slug>/pricing-offers/stay-prices` for
   2 adults in one room and 2 nights, arriving 3, 5, 7, 10 and then 14 weeks from today, and stops at the
   first stay with an available room that has a price.

It only reads: it creates no quote, no hold and no booking. "Live" means what the public site
serves now. Only hotels published from the new setup (an active publication) are checked; an older public profile without one isn't. Our test hotels (`TEST_HOTEL_IDS`: the reserved Channex test hotels and the TEST ONLY hotels) are left out.

## Emails

The emails go to the database alarms' address (`AI_SPEND_ALERT_EMAIL`, VAY-2716):

- one when a page fails 2 of its last 3 runs (about 15–30 minutes);
- one when the page has worked 2 runs in a row;
- at most one per hotel an hour. A change in that hour is sent in the next run after it.

Each email sent is recorded in `platform.product_audit_events` (actions
`platform.monitoring.booking_page_check.broken` and `.fixed`), so a release or restart neither
repeats a "broken" email nor loses the "fixed" one. A page that is unpublished on purpose drops out
without an email. If no page can be listed although hotels are published, the email names "All
booking pages". Each run writes one log line, `Booking page check`, in `/ecs/vayada-next-api`.

| Problem in the email       | What it means                                                                                                                                                                   | Where to look                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| the page doesn't open      | no answer within 15 s                                                                                                                                                           | uptime alarms (VAY-2717), the booking-web service, the hotel's custom domain DNS                              |
| the page shows an error    | an HTTP status other than 2xx                                                                                                                                                   | booking-web logs `/ecs/vayada-next-booking-frontend`                                                          |
| the room prices don't load | the page's price read answered 5xx or timed out                                                                                                                                 | `/ecs/vayada-next-api` around that time; a busy stay-prices pool answers 503                                  |
| no room shows a price      | no priced room on any of the 5 stays; the email lists what each stay answered, and the page's own reason when its room list gives one (e.g. "no payment method guests can use") | PMS > Pricing ("Save prices"), the hourly pricing check email, the calendar's closed nights, payment settings |

| no booking page is checked | the list of live pages failed, or none is served | the next-api log line `Booking page check couldn't list the live pages`; the public site's lookup (VAY-2472-like readiness bugs) |

To switch the check off, set `BOOKING_PAGE_CHECK_ENABLED=false` on next-api.
