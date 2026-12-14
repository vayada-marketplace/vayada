/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  PublicBookingQuote,
  PublicQuoteGuestDisclosure,
} from "@vayada/domain-booking/replacement-pricing";
import { acceptPricingQuote, completePricingCardPayment } from "./pricingAcceptance";

const quote = {
  version: "public-booking-quote.v1",
  quoteId: "11111111-1111-4111-8111-111111111111",
  replayed: false,
  checkIn: "2026-10-01",
  checkOut: "2026-10-03",
  currency: "EUR",
  paymentMethod: "pay_at_property",
  acceptanceMode: "instant",
  issuedAt: "2026-09-14T12:00:00.000Z",
  expiresAt: "2026-09-14T12:05:00.000Z",
  totalMinor: "20600",
  dueNowMinor: "0",
  dueLaterMinor: "20600",
  lines: [],
  rooms: [],
} as PublicBookingQuote;
const disclosure: PublicQuoteGuestDisclosure = {
  version: "public-quote-guest-disclosure.v1",
  quoteId: quote.quoteId,
  quoteEvidenceId: `sha256:${"a".repeat(64)}`,
  guestPolicyEvidenceId: `sha256:${"b".repeat(64)}`,
  issuedAt: quote.issuedAt,
  expiresAt: quote.expiresAt,
  checkedAt: "2026-09-14T12:01:00.000Z",
  propertyTimeZone: "Europe/Berlin",
  choices: {
    defaultGuestLanguage: "en",
    childrenEnabled: true,
    adultAgeThreshold: 12,
    phoneRequired: true,
    arrivalTimeEnabled: true,
    specialRequestsEnabled: true,
    checkInTime: "15:00",
    checkOutTime: "11:00",
    checkInUntil: "00:00",
    checkOutFrom: "06:00",
  },
};
const guest = {
  firstName: " Ada ",
  lastName: " Lovelace ",
  email: " ADA@EXAMPLE.COM ",
  phone: " +49 123 ",
  countryCode: "de",
  arrivalTime: " 17:30 ",
  specialRequests: " Quiet room ",
};
const fresh = {
  kind: "accepted",
  bookingId: "22222222-2222-4222-8222-222222222222",
  bookingReference: "VAY-22222222222242228222222222222222",
  acceptanceId: "33333333-3333-4333-8333-333333333333",
  acceptedAt: "2026-09-14T12:01:01.000Z",
  checkedAt: "2026-09-14T12:01:02.000Z",
};
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-14T12:01:00.000Z"));
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
  fetcher.mockImplementation(async () => new Response(JSON.stringify(fresh), { status: 200 }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const sent = (index: number) => {
  const init = fetcher.mock.calls[index]![1]!;
  return {
    body: JSON.parse(init.body as string),
    key: (init.headers as Record<string, string>)["Idempotency-Key"],
  };
};

it("binds normalized guest details and server evidence to the path and request key", async () => {
  await expect(acceptPricingQuote("hotel/name", quote, disclosure, guest)).resolves.toEqual(fresh);
  expect(fetcher.mock.calls[0]![0]).toBe(
    `/api/booking-web/hotels/hotel%2Fname/bookings/quotes/${quote.quoteId}/accept`,
  );
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ cache: "no-store", method: "POST" });
  expect(sent(0).body).toEqual({
    version: "booking-quote-acceptance.v1",
    requestId: sent(0).key,
    quoteId: quote.quoteId,
    acceptance: {
      accepted: true,
      quoteEvidenceId: disclosure.quoteEvidenceId,
      guestPolicyEvidenceId: disclosure.guestPolicyEvidenceId,
    },
    guest: {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      phone: "+49 123",
      countryCode: "DE",
      arrivalTime: "17:30",
      specialRequests: "Quiet room",
    },
  });
});

// VAY-2462: booked on an agency page, named beside the command; the command is the same.
it("names the agency page it is booked on in a header, leaving the command as it is", async () => {
  await acceptPricingQuote("escape-ubud", quote, disclosure, guest);
  await acceptPricingQuote(
    "escape-ubud",
    quote,
    disclosure,
    guest,
    undefined,
    "uncertain-retry",
    "the-travel-ubud",
  );
  const headers = (index: number) =>
    fetcher.mock.calls[index]![1]!.headers as Record<string, string>;
  expect(headers(0)).not.toHaveProperty("X-Vayada-Agency-Page");
  expect(headers(1)["X-Vayada-Agency-Page"]).toBe("the-travel-ubud");
  expect(fetcher.mock.calls[1]![0]).toBe(
    `/api/booking-web/hotels/escape-ubud/bookings/quotes/${quote.quoteId}/accept`,
  );
  // The same request: the same command and key.
  expect(sent(1).body).toEqual(sent(0).body);
  expect(sent(1).key).toBe(sent(0).key);
});

// VAY-2680: the page's language goes beside the command too, for the guest's emails.
it("names the page's language in a header, leaving the command as it is", async () => {
  const accept = (pageLanguage?: string) =>
    acceptPricingQuote(
      "hotel",
      quote,
      disclosure,
      guest,
      undefined,
      "fresh",
      undefined,
      null,
      pageLanguage,
    );
  await accept("de");
  await accept();
  const headers = (index: number) =>
    fetcher.mock.calls[index]![1]!.headers as Record<string, string>;
  expect(headers(0)["X-Vayada-Page-Language"]).toBe("de");
  expect(headers(1)).not.toHaveProperty("X-Vayada-Page-Language");
  expect(sent(1).body).toEqual(sent(0).body);
});

it("reuses uncertain retry keys and separates changed guest details", async () => {
  fetcher.mockRejectedValueOnce(new Error("network"));
  await expect(acceptPricingQuote("hotel", quote, disclosure, guest)).rejects.toThrow("network");
  await acceptPricingQuote("hotel", quote, disclosure, guest);
  await acceptPricingQuote("hotel", quote, disclosure, { ...guest, firstName: "Grace" });
  expect(sent(1).key).toBe(sent(0).key);
  expect(sent(2).key).not.toBe(sent(1).key);
});

it("allows only an exact uncertain retry to recover after quote expiry", async () => {
  fetcher.mockRejectedValueOnce(new Error("network"));
  await expect(acceptPricingQuote("hotel", quote, disclosure, guest)).rejects.toThrow("network");
  vi.setSystemTime(new Date(quote.expiresAt));
  await expect(acceptPricingQuote("hotel", quote, disclosure, guest)).rejects.toThrow(
    "cannot be booked online",
  );
  await expect(
    acceptPricingQuote("hotel", quote, disclosure, guest, undefined, "uncertain-retry"),
  ).resolves.toEqual(fresh);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(sent(1).key).toBe(sent(0).key);
});

it("rotates the exact key after a definite conflict", async () => {
  fetcher.mockResolvedValueOnce(new Response("{}", { status: 409 }));
  await expect(acceptPricingQuote("hotel", quote, disclosure, guest)).rejects.toMatchObject({
    status: 409,
  });
  await acceptPricingQuote("hotel", quote, disclosure, guest);
  expect(sent(1).key).not.toBe(sent(0).key);
});

it("refuses stale, mismatched and unsupported evidence before sending", async () => {
  for (const [candidateQuote, candidateDisclosure] of [
    [
      {
        ...quote,
        acceptanceMode: "request",
        paymentMethod: "card",
        dueNowMinor: "600",
        dueLaterMinor: "10000",
      },
      disclosure,
    ],
    [{ ...quote, paymentMethod: "card" }, disclosure],
    [{ ...quote, paymentMethod: "card", dueNowMinor: "600", dueLaterMinor: "10000" }, disclosure],
    [quote, { ...disclosure, quoteEvidenceId: "unverified" }],
    [quote, { ...disclosure, quoteId: "other" }],
  ] as const)
    await expect(
      acceptPricingQuote("hotel", candidateQuote as PublicBookingQuote, candidateDisclosure, guest),
    ).rejects.toThrow("cannot be booked online");
  vi.setSystemTime(new Date(quote.expiresAt));
  await expect(acceptPricingQuote("hotel", quote, disclosure, guest)).rejects.toThrow(
    "cannot be booked online",
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it("accepts an exact replay and rejects malformed or private success payloads", async () => {
  const replay = {
    kind: "replayed",
    bookingId: fresh.bookingId,
    bookingReference: fresh.bookingReference,
    replayed: true,
  };
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify(replay)));
  await expect(acceptPricingQuote("hotel", quote, disclosure, guest)).resolves.toEqual(replay);
  for (const invalid of [
    { ...fresh, private: true },
    { ...fresh, bookingId: "invalid" },
    { ...fresh, bookingReference: "private" },
    { ...fresh, checkedAt: "2026-09-14T12:00:00.000Z" },
    { ...replay, replayed: false },
  ]) {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(invalid)));
    await expect(acceptPricingQuote("hotel", quote, disclosure, guest)).rejects.toThrow(
      "confirmation could not be verified",
    );
  }
});

it("sends a pay-at-property request and returns the hotel's deadline", async () => {
  const request = { ...quote, acceptanceMode: "request" } as PublicBookingQuote;
  const requested = {
    ...fresh,
    kind: "requested",
    hostResponseDeadlineAt: "2026-09-15T12:01:01.000Z",
  };
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify(requested)));
  await expect(acceptPricingQuote("hotel", request, disclosure, guest)).resolves.toEqual(requested);
  expect(sent(0).body.quoteId).toBe(quote.quoteId);
  for (const invalid of [
    { ...requested, hostResponseDeadlineAt: fresh.acceptedAt },
    { ...requested, hostResponseDeadlineAt: "tomorrow" },
    { ...fresh, kind: "requested" },
  ]) {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(invalid)));
    await expect(acceptPricingQuote("hotel", request, disclosure, guest)).rejects.toThrow(
      "confirmation could not be verified",
    );
  }
});

it("returns a bank-transfer or PayPal booking waiting for payment, fresh or replayed (VAY-2139)", async () => {
  const bank = {
    ...quote,
    paymentMethod: "bank_transfer",
    dueNowMinor: "20600",
    dueLaterMinor: "0",
  } as PublicBookingQuote;
  const payment = {
    method: "bank_transfer",
    amountMinor: "20600",
    currency: "EUR",
    deadlineAt: "2026-09-16T12:01:01.000Z",
  };
  const token = "t".repeat(43);
  const pending = {
    kind: "payment_pending",
    bookingId: fresh.bookingId,
    acceptanceId: fresh.acceptanceId,
    acceptedAt: fresh.acceptedAt,
    bookingReference: fresh.bookingReference,
    payment,
    checkedAt: fresh.checkedAt,
    confirmationToken: token,
    confirmationTokenExpiresAt: "2026-09-15T12:01:01.000Z",
  };
  const expected = {
    kind: "payment_pending",
    bookingId: fresh.bookingId,
    bookingReference: fresh.bookingReference,
    payment,
    confirmationToken: token,
  };
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify(pending)));
  await expect(acceptPricingQuote("hotel", bank, disclosure, guest)).resolves.toEqual(expected);
  const { acceptanceId, acceptedAt, checkedAt, ...rest } = pending;
  void [acceptanceId, acceptedAt, checkedAt];
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ ...rest, replayed: true })));
  await expect(acceptPricingQuote("hotel", bank, disclosure, guest)).resolves.toEqual(expected);
  for (const invalid of [
    { ...pending, confirmationToken: "short" },
    { ...pending, payment: { ...payment, method: "card" } },
    { ...pending, payment: { ...payment, deadlineAt: "tomorrow" } },
    { ...pending, propertyId: "private" },
  ]) {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(invalid)));
    await expect(acceptPricingQuote("hotel", bank, disclosure, guest)).rejects.toThrow(
      "confirmation could not be verified",
    );
  }
});

it("returns a card payment step and confirms it with the same request key", async () => {
  const card = { ...quote, paymentMethod: "card", dueNowMinor: "20600", dueLaterMinor: "0" };
  const required = {
    kind: "payment_required",
    bookingId: fresh.bookingId,
    bookingReference: fresh.bookingReference,
    acceptanceId: fresh.acceptanceId,
    acceptedAt: fresh.acceptedAt,
    payment: {
      provider: "stripe",
      clientSecret: "pi_123_secret_456",
      stripeAccountId: "acct_789",
      paymentIntentId: "pi_123",
      expiresAt: "2026-09-14T12:31:00.000Z",
    },
  };
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify(required)));
  const result = await acceptPricingQuote("hotel", card as PublicBookingQuote, disclosure, guest);
  expect(result).toMatchObject({ kind: "payment_required", payment: required.payment });
  const requestId = (result as { requestId: string }).requestId;
  expect(requestId).toBeTruthy();
  fetcher.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        kind: "accepted",
        bookingId: fresh.bookingId,
        bookingReference: fresh.bookingReference,
        acceptanceId: fresh.acceptanceId,
        acceptedAt: fresh.acceptedAt,
        replayed: false,
      }),
    ),
  );
  await expect(
    completePricingCardPayment("hotel", quote.quoteId, requestId),
  ).resolves.toMatchObject({ kind: "accepted", bookingReference: fresh.bookingReference });
  const [url, init] = fetcher.mock.calls.at(-1)!;
  expect(String(url)).toContain(`/bookings/quotes/${quote.quoteId}/accept/payment`);
  expect(new Headers((init as RequestInit).headers).get("Idempotency-Key")).toBe(requestId);
  fetcher.mockResolvedValueOnce(
    new Response(
      JSON.stringify({ ...required, payment: { ...required.payment, clientSecret: "x" } }),
    ),
  );
  await expect(
    acceptPricingQuote("hotel", card as PublicBookingQuote, disclosure, guest),
  ).rejects.toThrow("confirmation could not be verified");
});

it("takes a vayada Payment card step: no connected account, the test-mode or live-mode key it is paid with (VAY-2442)", async () => {
  const card = { ...quote, paymentMethod: "card", dueNowMinor: "20600", dueLaterMinor: "0" };
  const payment = {
    provider: "stripe",
    clientSecret: "pi_123_secret_456",
    stripeAccountId: null,
    publishableKey: "pk_test_vayada123",
    paymentIntentId: "pi_123",
    expiresAt: "2026-09-14T12:31:00.000Z",
  };
  const required = {
    kind: "payment_required",
    bookingId: fresh.bookingId,
    bookingReference: fresh.bookingReference,
    acceptanceId: fresh.acceptanceId,
    acceptedAt: fresh.acceptedAt,
    payment,
  };
  // A test hotel's payment comes with the test key, a live hotel's (real money) with the live key.
  for (const valid of [payment, { ...payment, publishableKey: "pk_live_vayada123" }]) {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ ...required, payment: valid })));
    await expect(
      acceptPricingQuote("hotel", card as PublicBookingQuote, disclosure, guest),
    ).resolves.toMatchObject({ kind: "payment_required", payment: valid });
  }
  for (const invalid of [
    { ...payment, stripeAccountId: "acct_789" },
    { ...payment, stripeAccountId: "acct_789", publishableKey: "pk_live_vayada123" },
    { ...payment, publishableKey: undefined },
    { ...payment, publishableKey: "" },
    { ...payment, publishableKey: "pk_vayada123" },
    { ...payment, publishableKey: "pk_prod_vayada123" },
    { ...payment, publishableKey: "pk_live_" },
    { ...payment, publishableKey: "pk_live_vayada-123" },
    { ...payment, publishableKey: "sk_live_vayada123" },
    { ...payment, publishableKey: "rk_live_vayada123" },
  ]) {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ ...required, payment: invalid })));
    await expect(
      acceptPricingQuote("hotel", card as PublicBookingQuote, disclosure, guest),
    ).rejects.toThrow("confirmation could not be verified");
  }
});

it("reads a card request's authorisation as a request waiting for the hotel", async () => {
  fetcher.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        kind: "requested",
        bookingId: fresh.bookingId,
        bookingReference: fresh.bookingReference,
        acceptanceId: fresh.acceptanceId,
        acceptedAt: fresh.acceptedAt,
        hostResponseDeadlineAt: "2026-09-15T12:01:01.000Z",
        replayed: false,
      }),
    ),
  );
  await expect(completePricingCardPayment("hotel", quote.quoteId, "accept-1")).resolves.toEqual({
    kind: "requested",
    bookingId: fresh.bookingId,
    bookingReference: fresh.bookingReference,
    replayed: false,
    hostResponseDeadlineAt: "2026-09-15T12:01:01.000Z",
  });
  fetcher.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        kind: "requested",
        bookingId: fresh.bookingId,
        bookingReference: fresh.bookingReference,
        replayed: false,
      }),
    ),
  );
  await expect(completePricingCardPayment("hotel", quote.quoteId, "accept-1")).rejects.toThrow(
    "confirmation could not be verified",
  );
});

it("does not return a response after cancellation", async () => {
  const controller = new AbortController();
  fetcher.mockImplementationOnce(async () => {
    controller.abort();
    return new Response(JSON.stringify(fresh));
  });
  await expect(
    acceptPricingQuote("hotel", quote, disclosure, guest, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
});
