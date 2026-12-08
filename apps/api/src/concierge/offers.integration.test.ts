import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { conciergeGuestData, type Hotel } from "./guestData.fixture.js";
import {
  createPgConciergeOffers,
  newOfferToken,
  OFFER_LIFETIME_MS,
  type ConciergeOffers,
  type NewOffer,
} from "./offers.js";

/** VAY-2543: Concierge's offers on real PostgreSQL, run by the ordinary API login. */
const url = process.env["TEST_DATABASE_URL"];
const GARDEN = "44444444-4444-4444-8444-444444444444";
const POOL = "55555555-5555-4555-8555-555555555555";

describe.skipIf(!url)("Concierge offers (VAY-2543)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let offers: ConciergeOffers;
  let data: ReturnType<typeof conciergeGuestData>;
  let h: Hotel;

  const newOffer = (conversationId: string, overrides: Partial<NewOffer> = {}): NewOffer => ({
    conversationId,
    checkIn: "2027-03-05",
    checkOut: "2027-03-08",
    adults: 2,
    childAges: [4, 9],
    currency: "EUR",
    rooms: [
      { roomTypeId: GARDEN, rateId: "flex", name: " Garden villa ", totalMinor: "90000" },
      { roomTypeId: POOL, rateId: "flex", name: "Pool villa", totalMinor: "120000" },
    ],
    perk: { label: "Late check-out", until: new Date("2027-03-02T10:00:00.000Z") },
    ...overrides,
  });
  const row = async (id: string) =>
    (
      await admin.query<{ token_hash: string; opened_at: Date | null; replaced_at: Date | null }>(
        "SELECT token_hash, opened_at, replaced_at FROM booking.concierge_offers WHERE id = $1",
        [id],
      )
    ).rows[0]!;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    data = conciergeGuestData(admin);
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 3 });
    offers = createPgConciergeOffers(pool);
    h = await data.hotel();
    await admin.query(
      "UPDATE booking.concierge_connections SET username = 'villasereno' WHERE id = $1",
      [h.connectionId],
    );
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    await data?.cleanup();
    await admin?.end();
  });

  it("keeps an offer under its link's hash and reads it with the guest's name from the chat", async () => {
    const chat = await data.conversation(h, "9300000000000001", new Date(), "mara_guest");
    const now = new Date();
    const created = await offers.create(newOffer(chat), now);
    expect(created).toEqual({ offerId: expect.any(String), token: expect.any(String) });
    // Only the hash is stored.
    const stored = await row(created!.offerId);
    expect(stored.token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.token_hash).not.toContain(created!.token);

    expect(await offers.read(created!.token)).toEqual({
      id: created!.offerId,
      propertyId: h.propertyId,
      guestName: "Mara Guest",
      instagramUsername: "villasereno",
      checkIn: "2027-03-05",
      checkOut: "2027-03-08",
      adults: 2,
      childAges: [4, 9],
      currency: "EUR",
      rooms: [
        { roomTypeId: GARDEN, rateId: "flex", name: "Garden villa", totalMinor: "90000" },
        { roomTypeId: POOL, rateId: "flex", name: "Pool villa", totalMinor: "120000" },
      ],
      perk: "Late check-out",
      perkUntil: new Date("2027-03-02T10:00:00.000Z"),
      // VAY-2545: no booking from it yet.
      bookingReference: null,
      bookedRoomTypeId: null,
      bookingPending: false,
      expiresAt: new Date(now.getTime() + OFFER_LIFETIME_MS),
      replacedAt: null,
    });
    for (const wrong of [newOfferToken(), "not-a-token", ""])
      expect(await offers.read(wrong)).toBeNull();
  });

  it("replaces the chat's current offer, also when two are made at once", async () => {
    const chat = await data.conversation(h, "9300000000000002", new Date());
    const first = await offers.create(newOffer(chat, { perk: null }), new Date());
    const [second, third] = await Promise.all([
      offers.create(newOffer(chat), new Date()),
      offers.create(newOffer(chat), new Date()),
    ]);
    expect((await offers.read(first!.token))?.replacedAt).toEqual(expect.any(Date));
    const current = await admin.query(
      "SELECT id FROM booking.concierge_offers WHERE conversation_id = $1 AND replaced_at IS NULL",
      [chat],
    );
    expect(current.rows.map((r: { id: string }) => r.id)).toHaveLength(1);
    expect([second!.offerId, third!.offerId]).toContain(current.rows[0].id);
  });

  it("records the first opening of a current offer, at its own hotel only", async () => {
    const chat = await data.conversation(h, "9300000000000003", new Date());
    const old = await offers.create(newOffer(chat), new Date());
    const current = await offers.create(newOffer(chat), new Date());

    expect(await offers.markOpened(current!.token, randomUUID())).toBe(false);
    expect(await offers.markOpened(old!.token, h.propertyId)).toBe(false); // replaced
    expect(await offers.markOpened("not-a-token", h.propertyId)).toBe(false);
    expect(await offers.markOpened(current!.token, h.propertyId)).toBe(true);
    const opened = (await row(current!.offerId)).opened_at;
    expect(opened).toEqual(expect.any(Date));
    expect(await offers.markOpened(current!.token, h.propertyId)).toBe(false);
    expect((await row(current!.offerId)).opened_at).toEqual(opened);

    // Opening leaves the conversation alone: Concierge's claim on its version still holds.
    const version = async () =>
      (
        await admin.query<{ version: number }>(
          "SELECT version FROM booking.concierge_conversations WHERE id = $1",
          [chat],
        )
      ).rows[0]!.version;
    const before = await version();
    const another = await offers.create(newOffer(chat), new Date());
    await offers.markOpened(another!.token, h.propertyId);
    expect(await version()).toBe(before);
  });

  it("makes no offer for a chat that is gone or anonymous, nor a wrong one", async () => {
    expect(await offers.create(newOffer(randomUUID()), new Date())).toBeNull();
    const chat = await data.conversation(h, "9300000000000004", new Date());
    await admin.query(
      "UPDATE booking.concierge_conversations SET anonymised_at = now(), request = NULL WHERE id = $1",
      [chat],
    );
    expect(await offers.create(newOffer(chat), new Date())).toBeNull();

    const live = await data.conversation(h, "9300000000000005", new Date());
    const room = newOffer(live).rooms[0]!;
    for (const wrong of [
      { checkOut: "2027-03-05" },
      { adults: 0 },
      { childAges: [18] },
      { currency: "eur" },
      { rooms: [] },
      {
        rooms: [
          room,
          { ...room, roomTypeId: randomUUID() },
          { ...room, roomTypeId: randomUUID() },
          { ...room, roomTypeId: randomUUID() },
        ],
      },
      { rooms: [room, room] },
      // The page couldn't search these: over 30 nights, or a room that isn't one.
      { checkOut: "2027-04-05" },
      { rooms: [{ ...room, roomTypeId: "garden" }] },
      { rooms: [{ ...room, rateId: "" }] },
      { rooms: [{ ...room, totalMinor: "-1" }] },
      { perk: { label: " ", until: new Date() } },
    ] satisfies Partial<NewOffer>[])
      await expect(offers.create(newOffer(live, wrong), new Date())).rejects.toThrow(
        "Invalid Concierge offer",
      );
    expect(
      (
        await admin.query("SELECT 1 FROM booking.concierge_offers WHERE conversation_id = $1", [
          live,
        ])
      ).rowCount,
    ).toBe(0);
  });
});
