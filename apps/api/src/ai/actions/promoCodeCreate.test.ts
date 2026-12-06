// A promo code made by AI (VAY-2527): the promo route itself keeps the AI's limits for every code
// an AI change makes, whatever reached it, and hands the repository who said yes. A person's own
// codes keep no such limits (app.test.ts: a 25% code switched on).
import { randomUUID } from "node:crypto";

import {
  injectAsDelegate,
  resolveDelegatedChangeContext,
  type PermissionKey,
} from "@vayada/backend-auth";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../../app.js";
import type { WriteContext } from "../../domains/retrySafeWrite.js";
import type {
  BookingPromoCode,
  BookingPromoCodesRepository,
} from "../../routes/bookingPromoCodes.js";
import { WORLD, worldAuthorization, worldIdentity } from "./actionTestWorld.fixtures.js";
import { changeRequest } from "./defineChangeAction.js";
import { promoCodeCreate } from "./promoCodeCreate.js";

const { OWNER, ORG_A, P1 } = WORLD;
const PERMISSIONS: PermissionKey[] = [promoCodeCreate.permission];
const DAY_MS = 86_400_000;
const daysAhead = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);

const writes: Array<{ body: unknown; write: WriteContext | undefined }> = [];
const repository: BookingPromoCodesRepository = {
  async listPromoCodesByHotelId() {
    return [];
  },
  async createPromoCodeByHotelId(hotelId, body, write) {
    writes.push({ body, write });
    return {
      promoCodeId: "eeeeeeee-0000-4000-8000-00000000000c",
      hotelId,
      propertyId: hotelId,
      code: body.code,
      discountType: body.discountType,
      discountValue: body.discountValue,
      minBookingValue: null,
      applicableRoomIds: body.applicableRoomIds,
      validFrom: body.validFrom,
      validUntil: body.validUntil,
      stayDateFrom: body.stayDateFrom,
      stayDateUntil: body.stayDateUntil,
      isActive: body.isActive,
      maxUses: body.maxUses,
      currentUses: 0,
      createdAt: "2026-12-09T09:40:00.000Z",
      updatedAt: "2026-12-09T09:40:00.000Z",
      managedBy: null,
    } as BookingPromoCode;
  },
  async updatePromoCodeByHotelId() {
    return null;
  },
  async retirePromoCodeByHotelId() {
    return false;
  },
};

const app = buildApp({
  logger: false,
  bookingPromoCodesRepository: repository,
  auth: worldAuthorization(PERMISSIONS).auth,
});
afterAll(async () => {
  await app.close();
});

/** The owner's change delegation, as the executor mints it after the person's Yes. */
const changeContext = () =>
  resolveDelegatedChangeContext(
    worldIdentity,
    {
      userId: OWNER,
      organizationId: ORG_A,
      delegation: { channel: "in_app", conversationId: WORLD.CONVERSATION, toolCallId: "call_1" },
    },
    { authorizationResolver: worldAuthorization(PERMISSIONS).resolver },
  );

async function make(change: Record<string, unknown>) {
  const input = promoCodeCreate.input.parse({
    propertyId: P1,
    code: "WINTER15",
    discountType: "percentage",
    discountValue: "15",
    validUntil: daysAhead(30),
    maxUses: 10,
    ...change,
  });
  const built = changeRequest(promoCodeCreate, input, `op_${randomUUID()}:1`);
  if (!built.ok) throw new Error(built.message);
  return injectAsDelegate(app, { context: await changeContext(), ...built.request });
}

describe("a promo code an AI change makes (VAY-2527)", () => {
  it("is made switched off, and the repository learns who said yes", async () => {
    const before = writes.length;
    const response = await make({});
    expect(response.statusCode, response.body).toBe(201);
    expect(writes).toHaveLength(before + 1);
    expect(writes.at(-1)).toMatchObject({
      body: { code: "WINTER15", isActive: false, maxUses: 10 },
      write: { source: "agent", actorUserId: OWNER },
    });
  });

  it.each([
    ["more than 20% off", { discountValue: "25" }, "25% off: at most 20% off."],
    ["an amount off", { discountType: "fixed" }, "An amount off"],
    ["no end date", { validUntil: undefined }, "No end date"],
    ["an end date past 90 days", { validUntil: daysAhead(120) }, "at most 90 days away"],
    // (No use limit: the route needs one from anybody; the proposer names the limit first.)
    ["more than 20 uses", { maxUses: 21 }, "21 uses: at most 20 uses."],
    ["switched on", { isActive: true }, "Switched on"],
  ])("is refused by the route with %s, and nothing is written", async (_label, change, reason) => {
    const before = writes.length;
    const response = await make(change);
    expect(response.statusCode).toBe(422);
    expect(JSON.stringify(response.json())).toContain(reason);
    expect(JSON.stringify(response.json())).toContain("by hand in Booking Admin › Promos");
    expect(writes).toHaveLength(before);
  });
});
