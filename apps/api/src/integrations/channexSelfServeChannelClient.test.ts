import { describe, expect, it, vi } from "vitest";

import {
  ChannexChannelError,
  createChannexSelfServeChannelClient,
} from "./channexSelfServeChannelClient.js";

const KEY = "secret-key";
const PROPERTY = "acb388d9-546b-42fc-9ae2-baf00e7f0d8c";
const GROUP = "60674dd6-1aeb-4c41-9e0c-8ffb378a4570";
const CHANNEL = "ca4ac55f-3be1-4039-9542-21e8285ffbf9";

const answer = (body: unknown, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

function client(...answers: (Response | Error)[]) {
  const request = vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>(async () => {
    const next = answers.shift();
    if (!next) throw new Error("unexpected request");
    if (next instanceof Error) throw next;
    return next;
  });
  return {
    request,
    channex: createChannexSelfServeChannelClient({
      apiBaseUrl: "https://channex.test",
      apiKey: KEY,
      fetch: request as unknown as typeof fetch,
    }),
  };
}

const failure = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ChannexChannelError);
  return error as ChannexChannelError;
};

const create = (channex: ReturnType<typeof client>["channex"]) =>
  channex.createBookingCom({
    externalPropertyId: PROPERTY,
    groupId: GROUP,
    hotelId: "5868189",
    title: "Hotel Sunbird",
  });

const listed = (overrides: Record<string, unknown> = {}) => ({
  id: CHANNEL,
  attributes: {
    channel: "BookingCom",
    title: "Opera",
    is_active: false,
    properties: [PROPERTY],
    settings: { hotel_id: "5868189" },
    ...overrides,
  },
});

// Answers as docs.channex.io shows them (Channel API, Booking.com example).
describe("Channex channel calls for self-serve (VAY-2657)", () => {
  it("reads Booking.com's rooms and rates, with the most guests any rate takes", async () => {
    const { channex, request } = client(
      answer({
        data: {
          pricing_type: "OBP",
          rooms: [
            {
              id: 586818903,
              title: " Double Room ",
              max_children: 0,
              rates: [
                { id: 16385046, title: "standard rate", max_persons: 2, occupancies: [1, 2] },
                {
                  id: 16385047,
                  title: "special rate",
                  max_persons: null,
                  occupancies: [1, 2, 3],
                  readonly: true,
                },
              ],
            },
            { id: "586818904", title: null, rates: [{ id: 1, title: "", max_persons: null }] },
          ],
        },
      }),
    );
    // VAY-2712: a derived rate is read-only on Booking.com.
    const rate = { mealPlan: null, refundable: null, readonly: false };
    expect(await channex.bookingComRooms("5868189")).toEqual([
      {
        externalRoomId: "586818903",
        name: "Double Room",
        maxGuests: 3,
        rates: [
          { externalRateId: "16385046", name: "standard rate", ...rate },
          { externalRateId: "16385047", name: "special rate", ...rate, readonly: true },
        ],
      },
      {
        externalRoomId: "586818904",
        name: "586818904",
        maxGuests: null,
        rates: [{ externalRateId: "1", name: "1", ...rate }],
      },
    ]);
    const [url, init] = request.mock.calls[0]!;
    expect([init!.method, url.pathname]).toEqual(["POST", "/api/v1/channels/mapping_details"]);
    expect(JSON.parse(String(init!.body))).toEqual({
      channel: "BookingCom",
      settings: { hotel_id: "5868189" },
    });
  });

  it("says whether Booking.com lets Channex read the hotel", async () => {
    for (const success of [true, false])
      expect(
        await client(answer({ data: { success, errors: null } })).channex.testBookingCom("5868189"),
      ).toBe(success);
    // No clear yes or no is a failed read, not a "no".
    expect((await failure(client(answer({})).channex.testBookingCom("5868189"))).kind).toBe(
      "unavailable",
    );
  });

  it("finds only this hotel's Booking.com and Airbnb channels, over every page", async () => {
    const { channex, request } = client(
      answer({
        data: [listed(), listed({ channel: "Expedia" }), listed({ properties: ["another-hotel"] })],
        meta: { total: 4 },
      }),
      answer({
        data: [
          {
            ...listed({
              channel: "AirBNB",
              is_active: true,
              settings: {},
              properties: [PROPERTY, "another-hotel"],
            }),
            id: "air",
          },
        ],
        meta: { total: 4 },
      }),
    );
    expect(await channex.channels(PROPERTY)).toEqual([
      {
        id: CHANNEL,
        ota: "booking_com",
        otaPropertyId: "5868189",
        active: false,
        shared: false,
        title: "Opera",
      },
      { id: "air", ota: "airbnb", otaPropertyId: null, active: true, shared: true, title: "Opera" },
    ]);
    expect(request.mock.calls.map(([url]) => url.searchParams.get("pagination[page]"))).toEqual([
      "1",
      "2",
    ]);
    // A channel that doesn't say which hotels it's for, or a short page, fails the read: "none" is none.
    for (const body of [
      { data: [listed({ properties: undefined })] },
      { data: [], meta: { total: 1 } },
      {},
    ])
      expect((await failure(client(answer(body)).channex.channels(PROPERTY))).kind).toBe(
        "unavailable",
      );
  });

  it("creates the channel with no rooms mapped, in the property's group", async () => {
    const group = client(
      answer({ data: { relationships: { groups: { data: [{ id: GROUP, type: "group" }] } } } }),
    );
    expect(await group.channex.propertyGroup(PROPERTY)).toBe(GROUP);
    const { channex, request } = client(answer({ data: { id: CHANNEL } }, 201));
    expect(await create(channex)).toBe(CHANNEL);
    const [url, init] = request.mock.calls[0]!;
    expect([init!.method, url.pathname]).toEqual(["POST", "/api/v1/channels"]);
    expect(JSON.parse(String(init!.body))).toEqual({
      channel: {
        channel: "BookingCom",
        title: "Hotel Sunbird",
        group_id: GROUP,
        properties: [PROPERTY],
        settings: { hotel_id: "5868189" },
      },
    });
  });

  it("calls a create unknown when Channex may have taken it, and a read never", async () => {
    const lost = () => new DOMException("timed out", "TimeoutError");
    for (const [result, write, read] of [
      [lost, "unknown", "unavailable"],
      [() => answer("", 502), "unknown", "unavailable"],
      [() => answer("", 408), "unknown", "unavailable"],
      [() => answer("<html>", 200), "unknown", "unavailable"],
      [() => answer("", 429), "unavailable", "unavailable"],
      [() => answer({ errors: {} }, 422), "refused", "unavailable"],
      // Our key, not the hotel: never "refused".
      [() => answer({ errors: {} }, 401), "unavailable", "unavailable"],
      [() => answer({ errors: {} }, 403), "unavailable", "unavailable"],
    ] as const) {
      expect((await failure(create(client(result()).channex))).kind).toBe(write);
      expect((await failure(client(result()).channex.testBookingCom("1"))).kind).toBe(read);
    }
    // A hotel ID that another Channex account holds: Channex's answer on staging, word for word.
    const held = await failure(
      create(
        client(
          answer(
            {
              errors: {
                code: "validation_error",
                title: "Validation Error",
                details: { settings: ["channel with the same settings already exists"] },
              },
            },
            422,
          ),
        ).channex,
      ),
    );
    expect([held.kind, held.inUse, held.code]).toEqual(["refused", true, "validation_error"]);
    const other = await failure(
      create(client(answer({ errors: { details: { group_id: ["is invalid"] } } }, 422)).channex),
    );
    expect([other.kind, other.inUse, other.code]).toEqual(["refused", false, null]);
    // Only a plain code is kept, never Channex's text: it may quote a setting.
    const text = await failure(
      create(client(answer({ errors: { code: "Hotel 7742783 is wrong" } }, 422)).channex),
    );
    expect([text.code, text.message]).toEqual([null, "channex_channel_create_refused_422"]);
    // Taken, but without an id: read Channex again rather than create another.
    expect((await failure(create(client(answer({ data: {} }, 201)).channex))).kind).toBe("unknown");
  });

  it("deletes one channel by its id, and takes one that's already gone as deleted", async () => {
    const { channex, request } = client(answer({ meta: { message: "Success" } }));
    await channex.deleteChannel(CHANNEL);
    const [url, init] = request.mock.calls[0]!;
    expect([init!.method, url.pathname, init!.body]).toEqual([
      "DELETE",
      `/api/v1/channels/${CHANNEL}`,
      undefined,
    ]);
    await client(answer({ errors: {} }, 404)).channex.deleteChannel(CHANNEL);
    for (const [status, kind] of [
      [422, "refused"],
      [403, "unavailable"],
      [502, "unknown"],
    ] as const)
      expect((await failure(client(answer({}, status)).channex.deleteChannel(CHANNEL))).kind).toBe(
        kind,
      );
  });

  it("takes only Channex's 404 for a channel that's gone", async () => {
    const { channex, request } = client(answer({ data: { id: CHANNEL } }));
    expect(await channex.channelExists(CHANNEL)).toBe(true);
    const [url, init] = request.mock.calls[0]!;
    expect([init!.method, url.pathname]).toEqual(["GET", `/api/v1/channels/${CHANNEL}`]);
    expect(await client(answer({ errors: {} }, 404)).channex.channelExists(CHANNEL)).toBe(false);
    for (const status of [401, 403, 429, 502])
      expect((await failure(client(answer({}, status)).channex.channelExists(CHANNEL))).kind).toBe(
        "unavailable",
      );
  });

  it("reads one channel with its settings, mappings, currency and removal date", async () => {
    const full = (overrides: Record<string, unknown> = {}) =>
      answer({
        data: listed({
          currency: "EUR",
          rate_plans: [{ rate_plan_id: "rate", settings: { occupancy: 2 } }],
          expected_removal_date: "2027-01-12",
          ...overrides,
        }),
      });
    expect(await client(full()).channex.channel(CHANNEL)).toEqual({
      id: CHANNEL,
      ota: "booking_com",
      otaPropertyId: "5868189",
      active: false,
      shared: false,
      title: "Opera",
      currency: "EUR",
      settings: { hotel_id: "5868189" },
      ratePlans: [{ rate_plan_id: "rate", settings: { occupancy: 2 } }],
      removalDate: "2027-01-12",
    });
    const bare = client(full({ currency: null, expected_removal_date: null, is_active: true }));
    expect(await bare.channex.channel(CHANNEL)).toMatchObject({
      active: true,
      currency: null,
      removalDate: null,
    });
    expect(await client(answer({ errors: {} }, 404)).channex.channel(CHANNEL)).toBeNull();
    // Half an answer is no answer: it would look like "nothing mapped" or "switched off".
    for (const missing of ["rate_plans", "is_active", "properties"])
      expect(
        (await failure(client(full({ [missing]: undefined })).channex.channel(CHANNEL))).kind,
      ).toBe("unavailable");
    // Its settings go back as a whole with the next update: without the hotel ID that would wipe it.
    for (const settings of [undefined, {}, { derived_option: {} }])
      expect((await failure(client(full({ settings })).channex.channel(CHANNEL))).kind).toBe(
        "unavailable",
      );
  });

  it("reads what a mapping needs of Booking.com's rates and of ours", async () => {
    const details = {
      data: {
        pricing_type: "OBP",
        rooms: [
          {
            id: 586818903,
            title: "Double Room",
            rates: [
              { id: 16385046, max_persons: 2, occupancies: [1, 2], pricing: "RLO", readonly: true },
              { id: 16385047, max_persons: null, occupancies: null },
            ],
          },
        ],
      },
    };
    expect(await client(answer(details)).channex.bookingComRates("5868189")).toEqual([
      {
        externalRoomId: "586818903",
        externalRateId: "16385046",
        pricingType: "RLO",
        maxPersons: 2,
        occupancies: [1, 2],
        readonly: true,
      },
      // The hotel's pricing model, where the rate names none.
      {
        externalRoomId: "586818903",
        externalRateId: "16385047",
        pricingType: "OBP",
        maxPersons: null,
        occupancies: [],
        readonly: false,
      },
    ]);
    const unnamed = { data: { ...details.data, pricing_type: undefined } };
    expect((await failure(client(answer(unnamed)).channex.bookingComRates("1"))).kind).toBe(
      "unavailable",
    );
    // Our rate, in the shape staging answered with on 2026-12-13.
    const ours = (options: unknown) => answer({ data: { id: "r2", attributes: { options } } });
    const options = [
      { id: "r2", occupancy: 2, is_primary: true, derived_option: null },
      { id: "r1", occupancy: 1, is_primary: false, derived_option: { rate: [] } },
    ];
    expect(await client(ours(options)).channex.rateOptions("r2")).toEqual({
      primaryOccupancy: 2,
      options: [
        { occupancy: 2, ratePlanId: "r2" },
        { occupancy: 1, ratePlanId: "r1" },
      ],
    });
    for (const unusable of [undefined, [], [{ ...options[0], is_primary: false }]])
      expect((await failure(client(ours(unusable)).channex.rateOptions("r2"))).kind).toBe(
        "unavailable",
      );
  });

  it("replaces the mappings and the channel's own rule together, and keeps its other settings", async () => {
    const { channex, request } = client(answer({ data: {} }));
    const rule = { stop_sell: [["set", true]] } as const;
    const mapping = {
      rate_plan_id: "rate",
      settings: {
        room_type_code: 586818903,
        rate_plan_code: 16385046,
        occupancy: 2,
        pricing_type: "OBP",
        primary_occ: true,
        readonly: false,
        derived_option: rule,
      },
    };
    const settings = { hotel_id: "5868189", vcc: true, derived_option: {} };
    await channex.updateBookingCom({ id: CHANNEL, settings }, [mapping], rule);
    const [url, init] = request.mock.calls[0]!;
    expect([init!.method, url.pathname]).toEqual(["PUT", `/api/v1/channels/${CHANNEL}`]);
    expect(JSON.parse(String(init!.body))).toEqual({
      channel: {
        settings: { hotel_id: "5868189", vcc: true, derived_option: rule },
        rate_plans: [mapping],
      },
    });
    // Nothing leaves when the update would drop something we didn't write, or the hotel ID is missing.
    const untouched = client();
    for (const other of [
      { vcc: true },
      { ...settings, derived_option: { min_stay_through: [["set", "2"]] } },
    ])
      expect(
        await failure(
          untouched.channex.updateBookingCom({ id: CHANNEL, settings: other }, [mapping], rule),
        ),
      ).toMatchObject({ kind: "refused", code: "settings_not_ours" });
    expect(untouched.request).not.toHaveBeenCalled();
  });

  it("asks what's missing, switches on and asks for the bookings, each by its own call", async () => {
    const ready = client(answer({ data: [] }));
    expect(await ready.channex.readiness(CHANNEL)).toEqual([]);
    const issues = [{ error_code: "no_mapped_rates" }, { error_code: "Hotel 7742783!" }];
    expect(await client(answer({ data: issues })).channex.readiness(CHANNEL)).toEqual([
      "no_mapped_rates",
      "unknown",
    ]);
    const on = client(answer({ data: {} }), answer({ data: {} }));
    await on.channex.activate(CHANNEL);
    await on.channex.loadFutureReservations(CHANNEL);
    const sent = [ready, on].flatMap(({ request }) =>
      request.mock.calls.map(([url, init]) => [init!.method, url.pathname, init!.body]),
    );
    expect(sent).toEqual(
      ["check_readiness", "activate", "execute/load_future_reservations"].map((action) => [
        "POST",
        `/api/v1/channels/${CHANNEL}/${action}`,
        undefined,
      ]),
    );
    // A write without a clear answer may have gone through; asking what's missing never changes anything.
    for (const [call, kind] of [
      [(channex: typeof on.channex) => channex.activate(CHANNEL), "unknown"],
      [(channex: typeof on.channex) => channex.loadFutureReservations(CHANNEL), "unknown"],
      [(channex: typeof on.channex) => channex.readiness(CHANNEL), "unavailable"],
    ] as const)
      expect((await failure(call(client(answer("", 502)).channex))).kind).toBe(kind);
  });

  it("gets Airbnb's sign-in page for this hotel, back to its own return address", async () => {
    const url = "https://www.airbnb.com/oauth2/auth?client_id=1";
    const link = (channelId: string | null, ...answers: Response[]) => {
      const { channex, request } = client(...answers);
      return {
        request,
        result: channex.airbnbSignInUrl({
          externalPropertyId: PROPERTY,
          groupId: GROUP,
          channelId,
          title: "Hotel Sunbird",
          returnUrl: "https://pms.test/channel-manager/airbnb-return/1",
          token: "state",
        }),
      };
    };
    const page = () => answer({ data: { type: "connection_link", attributes: { url } } });
    const first = link(null, page());
    expect(await first.result).toBe(url);
    expect(first.request.mock.calls[0]![0].pathname).toBe("/api/v1/meta/airbnb/connection_link");
    const sent = {
      group_id: GROUP,
      properties: [PROPERTY],
      redirect_uri: "https://pms.test/channel-manager/airbnb-return/1",
      failure_redirect_uri: "https://pms.test/channel-manager/airbnb-return/1",
      token: "state",
      title: "Hotel Sunbird",
    };
    const body = (call: typeof first) => JSON.parse(String(call.request.mock.calls[0]![1]!.body));
    expect(body(first)).toEqual({ connection_link: sent });
    // Signing in again renews the channel that's already there, instead of asking for another.
    const again = link(CHANNEL, page());
    await again.result;
    expect(body(again)).toEqual({ connection_link: { ...sent, channel_id: CHANNEL } });
    for (const bad of ["javascript:alert(1)", "http://www.airbnb.com", "", null])
      expect(
        (await failure(link(null, answer({ data: { attributes: { url: bad } } })).result)).kind,
      ).toBe("unavailable");
  });

  it("reads Airbnb's listings as rooms, each with one neutrally named rate", async () => {
    const values = [
      { id: "901", title: "Villa with breakfast terrace", occupancies: [1, 2, 3, 4] },
      { id: "902", title: "Garden loft", occupancies: [] },
    ];
    const { channex, request } = client(answer({ data: { listing_id_dictionary: { values } } }));
    const rate = { name: "Airbnb price", mealPlan: null, refundable: null };
    expect(await channex.airbnbListings(CHANNEL)).toEqual([
      {
        externalRoomId: "901",
        name: "Villa with breakfast terrace",
        maxGuests: 4,
        rates: [{ externalRateId: "901", ...rate }],
      },
      {
        externalRoomId: "902",
        name: "Garden loft",
        maxGuests: null,
        rates: [{ externalRateId: "902", ...rate }],
      },
    ]);
    const [url, init] = request.mock.calls[0]!;
    expect([init!.method, url.pathname]).toEqual([
      "GET",
      `/api/v1/channels/${CHANNEL}/action/listings`,
    ]);
    expect((await failure(client(answer({ data: {} })).channex.airbnbListings(CHANNEL))).kind).toBe(
      "unavailable",
    );
  });

  it("never puts the key, a body or the hotel ID in an error", async () => {
    const error = await failure(
      create(client(answer({ errors: { detail: `hotel 5868189 ${KEY}` } }, 422)).channex),
    );
    expect(error.message).toBe("channex_channel_create_refused_422");
    expect(`${error.stack} ${JSON.stringify(error)}`).not.toMatch(/secret-key|5868189/);
  });
});
