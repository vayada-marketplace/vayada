import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { conciergeGuestData, type Hotel } from "./guestData.fixture.js";
import { claimConciergeOffer } from "./offerBooking.js";
import {
  createPgConciergeOffers,
  newOfferToken,
  type ConciergeOffers,
  type NewOffer,
} from "./offers.js";

/** VAY-2545: a booking from a Concierge offer, on real PostgreSQL, run by the ordinary API login. */
const url = process.env["TEST_DATABASE_URL"];
const GARDEN = "44444444-4444-4444-8444-444444444444";
const POOL = "55555555-5555-4555-8555-555555555555";
const PERK_UNTIL = new Date("2027-03-02T10:00:00.000Z");

describe.skipIf(!url)("Concierge offer bookings (VAY-2545)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let offers: ConciergeOffers;
  let data: ReturnType<typeof conciergeGuestData>;
  let h: Hotel;
  let guests = 0;

  /** A current offer in a chat of its own, and its link's secret. */
  const newOffer = async (overrides: Partial<NewOffer> = {}) => {
    const chat = await data.conversation(
      h,
      `94000000000000${String(++guests).padStart(2, "0")}`,
      new Date(),
    );
    const created = await offers.create(
      {
        conversationId: chat,
        checkIn: "2027-03-05",
        checkOut: "2027-03-08",
        adults: 2,
        childAges: [],
        currency: "EUR",
        rooms: [
          { roomTypeId: GARDEN, rateId: "flex", name: "Garden villa", totalMinor: "90000" },
          { roomTypeId: POOL, rateId: "flex", name: "Pool villa", totalMinor: "120000" },
        ],
        perk: { label: "Free airport pickup", until: PERK_UNTIL },
        ...overrides,
      },
      new Date(),
    );
    return { chat, ...created! };
  };
  const booking = (overrides: Partial<Parameters<typeof claimConciergeOffer>[2]> = {}) => ({
    id: randomUUID(),
    propertyId: h.propertyId,
    checkIn: "2027-03-05",
    checkOut: "2027-03-08",
    rooms: [{ roomTypeId: POOL, rateId: "flex" }],
    quotedAt: new Date().toISOString(),
    ...overrides,
  });
  /** The claim in a transaction of its own, as the booking's writer runs it. */
  const claim = async (token: string, of: ReturnType<typeof booking>) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const mark = await claimConciergeOffer(client, token, of);
      await client.query("COMMIT");
      return mark;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };
  /** The booking itself, as the writer stores it after the claim. */
  const storeBooking = async (id: string, status = "confirmed") => {
    const reference = `VAY-${randomBytes(6).toString("hex").toUpperCase()}`;
    await admin.query(
      `INSERT INTO booking.guest_bookings(id, property_id, public_reference, booking_channel,
         direct_booking_source, lifecycle_status, check_in, check_out, currency, total_amount,
         room_count, adults, children, booking_metadata)
       VALUES ($1, $2, $3, 'direct', 'booking_engine', $4, '2027-03-05', '2027-03-08', 'EUR', 1200,
         1, 2, 0, $5)`,
      [id, h.propertyId, reference, status, { pricingSelections: [{ roomTypeId: POOL }] }],
    );
    return reference;
  };
  const takenBy = async (offerId: string) =>
    (
      await admin.query<{ booking_id: string | null }>(
        "SELECT booking_id FROM booking.concierge_offers WHERE id = $1",
        [offerId],
      )
    ).rows[0]!.booking_id;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    data = conciergeGuestData(admin);
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 3 });
    offers = createPgConciergeOffers(pool);
    h = await data.hotel();
  });

  afterAll(async () => {
    await admin
      ?.query("DELETE FROM booking.guest_bookings WHERE property_id = $1", [h?.propertyId])
      .catch(() => {});
    await pool?.end();
    await fixture?.drop();
    await data?.cleanup();
    await admin?.end();
  });

  it("marks a booking from a current offer and takes the offer; the perk comes while the price was quoted in time", async () => {
    const offer = await newOffer();
    const first = booking();
    await expect(claim(offer.token, first)).resolves.toEqual({
      offerId: offer.offerId,
      channel: "instagram",
      perk: "Free airport pickup",
    });
    expect(await takenBy(offer.offerId)).toBe(first.id);

    // Quoted after the perk's deadline: a Concierge booking, without the perk.
    const late = await newOffer();
    await expect(
      claim(late.token, booking({ quotedAt: "2027-03-02T10:00:00.000Z" })),
    ).resolves.toEqual({ offerId: late.offerId, channel: "instagram" });
    // No perk on the offer: none on the booking.
    const plain = await newOffer({ perk: null });
    await expect(claim(plain.token, booking())).resolves.toEqual({
      offerId: plain.offerId,
      channel: "instagram",
    });
  });

  it("gives one booking per offer while that booking is on, and shows it as booked", async () => {
    const offer = await newOffer();
    const first = booking();
    expect(await claim(offer.token, first)).not.toBeNull();
    const reference = await storeBooking(first.id);
    // Another booking with the same link books as usual, unmarked.
    const second = booking({ rooms: [{ roomTypeId: GARDEN, rateId: "flex" }] });
    await expect(claim(offer.token, second)).resolves.toBeNull();
    expect(await takenBy(offer.offerId)).toBe(first.id);
    await expect(offers.read(offer.token)).resolves.toMatchObject({
      bookingReference: reference,
      bookedRoomTypeId: POOL,
      bookingPending: false,
    });

    // The first booking is cancelled: the offer is free again.
    await admin.query(
      "UPDATE booking.guest_bookings SET lifecycle_status = 'canceled' WHERE id = $1",
      [first.id],
    );
    await expect(offers.read(offer.token)).resolves.toMatchObject({
      bookingReference: null,
      bookedRoomTypeId: null,
    });
    await expect(claim(offer.token, second)).resolves.toMatchObject({ offerId: offer.offerId });
    expect(await takenBy(offer.offerId)).toBe(second.id);
  });

  it("holds the offer for a booking whose payment or the hotel's answer is still to come", async () => {
    // A card not yet paid, a bank transfer not yet arrived, or a request the hotel hasn't answered.
    const offer = await newOffer();
    const first = booking();
    expect(await claim(offer.token, first)).not.toBeNull();
    await storeBooking(first.id, "pending_payment");
    await expect(offers.read(offer.token)).resolves.toMatchObject({ bookingPending: true });
    await expect(claim(offer.token, booking())).resolves.toBeNull();
  });

  it("gives nothing for a forged, other hotel's or replaced link, or for other dates or rooms", async () => {
    const offer = await newOffer();
    for (const [token, of] of [
      [newOfferToken(), booking()],
      ["not-a-secret", booking()],
      [offer.token, booking({ propertyId: randomUUID() })],
      [offer.token, booking({ checkIn: "2027-03-06" })],
      [offer.token, booking({ checkOut: "2027-03-09" })],
      [
        offer.token,
        booking({
          rooms: [
            { roomTypeId: POOL, rateId: "flex" },
            { roomTypeId: randomUUID(), rateId: "flex" },
          ],
        }),
      ],
      // An offered room at another of its rates.
      [offer.token, booking({ rooms: [{ roomTypeId: POOL, rateId: "nrf" }] })],
      [offer.token, booking({ rooms: [] })],
    ] as const)
      await expect(claim(token, of)).resolves.toBeNull();
    expect(await takenBy(offer.offerId)).toBeNull();

    // A newer offer in the same chat replaces it.
    await offers.create(
      {
        conversationId: offer.chat,
        checkIn: "2027-03-05",
        checkOut: "2027-03-08",
        adults: 2,
        childAges: [],
        currency: "EUR",
        rooms: [{ roomTypeId: POOL, rateId: "flex", name: "Pool villa", totalMinor: "120000" }],
        perk: null,
      },
      new Date(),
    );
    await expect(claim(offer.token, booking())).resolves.toBeNull();
    // Expired: older than 7 days.
    const old = await newOffer();
    await admin.query(
      "UPDATE booking.concierge_offers SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE id = $1",
      [old.offerId],
    );
    await expect(claim(old.token, booking())).resolves.toBeNull();
  });

  it("doesn't wait for an offer another transaction holds, and leaves the booking's transaction usable", async () => {
    const offer = await newOffer();
    const holder = await pool.connect();
    const client = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM booking.concierge_offers WHERE id = $1 FOR UPDATE", [
        offer.offerId,
      ]);
      await client.query("BEGIN");
      await expect(claimConciergeOffer(client, offer.token, booking())).resolves.toBeNull();
      // The booking's own writes go on.
      await expect(client.query("SELECT 1 AS ok")).resolves.toMatchObject({ rows: [{ ok: 1 }] });
      await client.query("ROLLBACK");
      await holder.query("ROLLBACK");
    } finally {
      client.release();
      holder.release();
    }
    expect(await takenBy(offer.offerId)).toBeNull();

    // A booking the offer doesn't take doesn't keep it locked for the rest of its transaction.
    const unmatched = await pool.connect();
    const other = await pool.connect();
    try {
      await unmatched.query("BEGIN");
      await expect(
        claimConciergeOffer(unmatched, offer.token, booking({ checkIn: "2027-03-06" })),
      ).resolves.toBeNull();
      await other.query("BEGIN");
      await expect(
        other.query("SELECT 1 FROM booking.concierge_offers WHERE id = $1 FOR UPDATE NOWAIT", [
          offer.offerId,
        ]),
      ).resolves.toMatchObject({ rowCount: 1 });
      await other.query("ROLLBACK");
      await unmatched.query("ROLLBACK");
    } finally {
      other.release();
      unmatched.release();
    }
  });
});
