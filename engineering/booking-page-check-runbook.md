# Booking page check (VAY-2718)

next-api checks every live hotel booking page every 15 minutes, as a guest's browser would
(`apps/api/src/domains/bookingPageCheck.ts`):

1. It opens the page at the hotel's own domain, or else at `<slug>.booking.vayada.com`.
2. It asks the page's own `/api/booking-web/hotels/<slug>/pricing-offers/stay-prices` for
   2 adults and 2 nights, arriving 3, 5, 7, 10 and then 14 weeks from today, and stops at the
   first stay with an available room that has a price.

It only reads: it creates no quote, no hold and no booking. "Live" means what the public site
serves now. Our test hotels (`RESERVED_TEST_CHANNEX_IDS`) are left out.

## Emails

The emails go to the database alarms' address (`AI_SPEND_ALERT_EMAIL`, VAY-2716):

- one when a page fails two runs in a row (about 15–30 minutes);
- one when the page works again;
- at most one per hotel an hour. A change in that hour is sent in the next run after it.

A restart forgets what was sent, so a page that is still broken is reported once more. A page that
is unpublished on purpose is dropped without an email. Each run writes one log line,
`Booking page check`, in `/ecs/vayada-next-api`.

| Problem in the email    | What it means                                                                 | Where to look                                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| the page doesn't open   | no answer within 15 s                                                         | uptime alarms (VAY-2717), the booking-web service, the hotel's custom domain DNS                              |
| the page shows an error | an HTTP status other than 2xx                                                 | booking-web logs `/ecs/vayada-next-booking-frontend`                                                          |
| no room shows a price   | no priced room on any of the 5 stays; the email lists what each stay answered | PMS > Pricing ("Save prices"), the hourly pricing check email, the calendar's closed nights, payment settings |

To switch the check off, set `BOOKING_PAGE_CHECK_ENABLED=false` on next-api.
