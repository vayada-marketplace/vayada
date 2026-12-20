// Definition rules of AI changes (VAY-2522).
import { describe, expect, it } from "vitest";
import { DRAFT_MESSAGES } from "../mcp/mcpChanges.js";
import { z } from "zod";

import { AUTHORITY_SITES } from "./authoritySites.js";
import { changeRequest, defineChangeAction } from "./defineChangeAction.js";
import { ActionDefinitionError } from "./defineRouteAction.js";
import { ROUTE_MANIFEST } from "../routeManifest.generated.js";
import {
  AI_ACTIONS,
  aiActionRouteGate,
  assertChangeRegistry,
  CHANGE_ACTIONS,
  delegatedWriteProblem,
  findChangeAction,
  INTERNAL_ACTIONS,
  ROUTE_ACTIONS,
} from "./registry.js";
import { bookingCancel, bookingRequestReject } from "./bookingRequests.js";
import { promoCodeCreate } from "./promoCodeCreate.js";
import { reviewReplyPublish } from "./reviewReplyPublish.js";
import { roomStatusSet } from "./roomStatusSet.js";

const PROPERTY = "cccccccc-0000-4000-8000-000000000001";
const BLOCK = "eeeeeeee-0000-4000-8000-000000000006";
const KEY = "op_7d2f0c1e-1111-4222-8333-444455556666:1";
const ROOM_TYPE = "eeeeeeee-0000-4000-8000-000000000002";
const ROOM = "eeeeeeee-0000-4000-8000-000000000003";

const base = {
  name: "test_release",
  version: 1,
  description: "Releases one room block for the tests; the person confirms it first.",
  route: "DELETE /api/pms/properties/:propertyId/room-blocks/:blockId",
  pathParams: { blockId: z.uuid() },
  body: z.strictObject({ expectedVersion: z.string() }),
  idempotency: { in: "body", fields: ["commandId", "idempotencyKey"] },
  preconditions: ["expectedVersion"],
  currentState: {
    route: "GET /api/pms/properties/:propertyId/room-blocks",
    pick: () => ({ expectedVersion: "3" }),
  },
  authoritySites: [],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.calendar.manage",
  output: z.object({ propertyId: z.string() }),
  surfaces: [],
  reviewedBy: "test",
} as const;

describe("defineChangeAction (VAY-2522)", () => {
  it("takes path parameters and body fields as one strict input; the AI's has no precondition", () => {
    const action = defineChangeAction(base);
    expect(action).toMatchObject({
      key: "test_release@1",
      method: "DELETE",
      pathParamNames: ["propertyId", "blockId"],
      bodyFields: ["expectedVersion"],
    });
    const input = { propertyId: PROPERTY, blockId: BLOCK };
    expect(action.input.safeParse(input).success).toBe(true);
    expect(action.input.safeParse({ ...input, extra: 1 }).success).toBe(false);
    expect(action.input.safeParse({ ...input, blockId: "b1" }).success).toBe(false);
    // vayada fills the version in (VAY-2524): the AI can't send one.
    expect(action.input.safeParse({ ...input, expectedVersion: "3" }).success).toBe(false);
    // What the change keeps and sends: the AI's input with the version.
    expect(action.requestInput.safeParse({ ...input, expectedVersion: "3" }).success).toBe(true);
    expect(action.requestInput.safeParse(input).success).toBe(false);
    expect(action.requestInput.safeParse({ ...input, expectedVersion: "3", x: 1 }).success).toBe(
      false,
    );
  });

  it("never lets the AI send a registered change's preconditions", () => {
    for (const action of CHANGE_ACTIONS) {
      const ai = z.toJSONSchema(action.input) as { properties: Record<string, unknown> };
      const kept = z.toJSONSchema(action.requestInput) as { properties: Record<string, unknown> };
      for (const field of action.preconditions) {
        expect(Object.keys(ai.properties), action.key).not.toContain(field);
        expect(Object.keys(kept.properties), action.key).toContain(field);
      }
      // Preconditions need their read; a change that adds something new may read only to check.
      if (action.preconditions.length > 0) expect(action.currentState, action.key).toBeDefined();
      else expect(action.addsNew, action.key).toBe(true);
    }
  });

  it.each([
    ["a read route", { route: "GET /api/pms/properties/:propertyId/rooms", pathParams: {} }],
    ["a route without a property", { route: "POST /api/support", pathParams: {} }],
    ["a check that does not take the AI's limits", { authoritySites: ["pms_manage_scope"] }],
    ["an unknown check", { authoritySites: ["made_up"] }],
    [
      "a check listed twice",
      { authoritySites: ["pms_physical_room_scope", "pms_physical_room_scope"] },
    ],
    // Decision 250: only a draft a person still sends runs without a Yes.
    ["a change without a Yes that is not a draft", { group: "do" }],
    [
      "a draft without a Yes counted as Ask first",
      { group: "do", draft: true, groupAfterUndo: "ask" },
    ],
    [
      "a body field named like a path parameter",
      { body: z.strictObject({ blockId: z.string() }), preconditions: [] },
    ],
    [
      "a retry key the AI could send",
      { body: z.strictObject({ expectedVersion: z.string(), idempotencyKey: z.string() }) },
    ],
    ["a body retry key without fields", { idempotency: { in: "body", fields: [] } }],
    ["a precondition that is not a body field", { preconditions: ["version"] }],
    ["a precondition listed twice", { preconditions: ["expectedVersion", "expectedVersion"] }],
    ["a change to something that exists without a precondition", { preconditions: [] }],
    ["a precondition on something said to be new", { addsNew: true }],
    ["something new on a DELETE", { addsNew: true, preconditions: [], currentState: undefined }],
    ["preconditions without the read vayada takes them from", { currentState: undefined }],
    [
      "preconditions read by a write",
      { currentState: { ...base.currentState, route: "DELETE /api/pms/properties/:propertyId" } },
    ],
    [
      "preconditions read outside the property",
      { currentState: { ...base.currentState, route: "GET /api/hotel-setup/property-types" } },
    ],
    [
      "preconditions read with a parameter the change does not have",
      {
        currentState: {
          ...base.currentState,
          route: "GET /api/pms/properties/:propertyId/messaging/threads/:threadId",
        },
      },
    ],
    [
      "preconditions read without saying where they are",
      { currentState: { route: base.currentState.route } },
    ],
    [
      "a refusal on the read that is not a function (VAY-2526)",
      { currentState: { ...base.currentState, refusal: "outside_limits" as never } },
    ],
    [
      "words for a 404 that are not a refusal (VAY-2526)",
      { currentState: { ...base.currentState, missing: { code: "gone", message: "x" } as never } },
    ],
    [
      "words for a 404 without a message (VAY-2526)",
      { currentState: { ...base.currentState, missing: { code: "not_found", message: " " } } },
    ],
    [
      "a rule across body fields, which the input would lose",
      {
        body: z
          .strictObject({ expectedVersion: z.string() })
          .refine((body) => body.expectedVersion !== "0"),
      },
    ],
    [
      "a retry key field the AI could send on a header-key route",
      {
        idempotency: { in: "header" },
        body: z.strictObject({ expectedVersion: z.string(), commandId: z.string() }),
      },
    ],
    [
      "a field that reaches an object's prototype",
      { body: z.strictObject({ expectedVersion: z.string(), constructor: z.string() }) },
    ],
    ["a redefined property id", { pathParams: { blockId: z.uuid(), propertyId: z.string() } }],
    ["a body that keeps unknown keys", { body: z.looseObject({ expectedVersion: z.string() }) }],
    [
      "a body with a record",
      {
        body: z.strictObject({ expectedVersion: z.string(), m: z.record(z.string(), z.string()) }),
      },
    ],
    ["an output that keeps unknown keys", { output: z.looseObject({ a: z.string() }) }],
    ["no reviewer", { reviewedBy: " " }],
    ["a description with an id", { description: `Releases block ${BLOCK} for the tests.` }],
  ])("refuses %s", (_label, overrides) => {
    expect(() => defineChangeAction({ ...base, ...overrides } as never)).toThrow(
      ActionDefinitionError,
    );
  });

  it("lets a change that adds something new have no precondition", () => {
    expect(() =>
      defineChangeAction({
        ...base,
        name: "test_note",
        route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/notes",
        pathParams: { guestBookingId: z.uuid() },
        body: z.strictObject({ body: z.string() }),
        preconditions: [],
        addsNew: true,
        currentState: undefined,
      }),
    ).not.toThrow();
  });

  // VAY-2532 card A: vayada checks what a new response is for (the review) when the AI asks.
  it("lets a change that adds something new read only to check what it adds to", () => {
    expect(() =>
      defineChangeAction({
        ...base,
        name: "test_new_block",
        route: "POST /api/pms/properties/:propertyId/room-blocks",
        pathParams: {},
        body: z.strictObject({ roomTypeId: z.uuid() }),
        preconditions: [],
        addsNew: true,
        // A check gives no values (proposeChange refuses a read that gives any).
        currentState: { ...base.currentState, pick: () => ({}) },
      }),
    ).not.toThrow();
    expect(reviewReplyPublish.currentState?.route).toBe(
      "GET /api/pms/properties/:propertyId/reviews/:reviewId",
    );
  });

  it("takes a Booking Admin route's :hotelId as the property, called propertyId (VAY-2527)", () => {
    expect(promoCodeCreate).toMatchObject({
      pathParamNames: ["hotelId"],
      propertyParam: "hotelId",
    });
    const ask = {
      propertyId: PROPERTY,
      code: "WINTER15",
      discountType: "percentage",
      discountValue: "15",
    };
    expect(promoCodeCreate.input.safeParse(ask).success).toBe(true);
    expect(promoCodeCreate.input.safeParse({ ...ask, hotelId: PROPERTY }).success).toBe(false);
    const { propertyId: _, ...withoutProperty } = ask;
    expect(promoCodeCreate.input.safeParse(withoutProperty).success).toBe(false);
    // Switched off unless the AI says otherwise (and the limits refuse that).
    expect(promoCodeCreate.input.parse(ask)).toMatchObject({ isActive: false });
  });

  it("reads a :hotelId change's preconditions with the property under either name (VAY-2532)", () => {
    const P = "eeeeeeee-0000-4000-8000-000000000001";
    const decline = {
      ...base,
      route:
        "POST /api/pms/properties/:hotelId/reservations/:bookingId/change-request/:changeRequestId/decline",
      pathParams: { bookingId: z.uuid(), changeRequestId: z.uuid() },
      body: z.strictObject({ reason: z.string().optional() }),
      idempotency: { in: "header" },
      preconditions: ["changeRequestId"],
      currentState: {
        route: "GET /api/pms/properties/:hotelId/reservations/:bookingId/change-request",
        pick: () => ({ changeRequestId: "c" }),
      },
    } as const;
    const action = defineChangeAction(decline);
    expect(action.propertyParam).toBe("hotelId");
    // The AI names the booking; vayada reads the request's id, and the change keeps it.
    const input = { propertyId: P, bookingId: P, reason: "Full that night." };
    expect(action.input.safeParse(input).success).toBe(true);
    expect(action.input.safeParse({ ...input, changeRequestId: P }).success).toBe(false);
    expect(action.requestInput.safeParse({ ...input, changeRequestId: P }).success).toBe(true);
    expect(action.requestInput.safeParse(input).success).toBe(false);
    expect(changeRequest(action, { ...input, changeRequestId: P }, "op_1:1")).toMatchObject({
      ok: true,
      request: {
        url: `/api/pms/properties/${P}/reservations/${P}/change-request/${P}/decline`,
        body: { reason: "Full that night." },
      },
    });
    // A :propertyId read of the same property also works.
    expect(
      defineChangeAction({
        ...decline,
        currentState: {
          route: "GET /api/pms/properties/:propertyId/reservations/:bookingId",
          pick: () => ({ changeRequestId: "c" }),
        },
      } as never).currentState,
    ).toBeDefined();
    for (const [overrides, reason] of [
      // The property is always the AI's to name.
      [{ preconditions: ["hotelId"] }, /not a body field or a path parameter/],
      [{ preconditions: ["propertyId"] }, /not a body field or a path parameter/],
      [{ preconditions: ["requestId"] }, /not a body field or a path parameter/],
      // The read runs on the AI's input, before vayada knows the preconditions.
      [
        {
          currentState: {
            route:
              "GET /api/pms/properties/:hotelId/reservations/:bookingId/extras-request/:changeRequestId",
            pick: () => ({}),
          },
        },
        /read takes :changeRequestId/,
      ],
      [
        { currentState: { route: "GET /api/hotel-setup/property-types", pick: () => ({}) } },
        /read is on the property/,
      ],
      // The text is checked before vayada reads the preconditions, so the AI names its conversation.
      [
        {
          groupAfterUndo: "ask",
          guestText: { fields: ["reason"], threadParam: "changeRequestId" },
        },
        /conversation :changeRequestId is not a path parameter/,
      ],
    ] as const) {
      expect(() => defineChangeAction({ ...decline, ...overrides } as never)).toThrow(reason);
    }
  });

  it("lets text reach a guest only from a change that asks first, naming fields the AI sends (VAY-2532)", () => {
    const send = {
      ...base,
      name: "test_send",
      route: "POST /api/pms/properties/:propertyId/messaging/threads/:threadId/messages",
      pathParams: { threadId: z.uuid() },
      body: z.strictObject({ text: z.string() }),
      preconditions: [],
      addsNew: true,
      currentState: undefined,
      groupAfterUndo: "ask",
    } as const;
    expect(
      defineChangeAction({ ...send, guestText: { fields: ["text"], threadParam: "threadId" } }),
    ).toMatchObject({ guestText: { fields: ["text"], threadParam: "threadId" } });
    for (const [overrides, reason] of [
      [{ groupAfterUndo: "do" }, /asks first/],
      [{ group: "do", draft: true, groupAfterUndo: "do" }, /asks first/],
      [{ guestText: { fields: [] } }, /needs its fields/],
      [{ guestText: { fields: ["subject"] } }, /not a field the AI sends/],
      [{ guestText: { fields: ["text"], threadParam: "bookingId" } }, /not a path parameter/],
    ] as const)
      expect(() =>
        defineChangeAction({ ...send, guestText: { fields: ["text"] }, ...overrides } as never),
      ).toThrow(reason);
    // A precondition is read by vayada, not written by the AI.
    expect(() =>
      defineChangeAction({
        ...base,
        groupAfterUndo: "ask",
        guestText: { fields: ["expectedVersion"] },
      }),
    ).toThrow(/not a field the AI sends/);
  });

  it("reads a precondition from a preview: the AI's fields go to the preview, not the change (VAY-2532 D2)", () => {
    const action = bookingRequestReject;
    expect(action).toMatchObject({
      bodyFields: ["previewId"],
      previewFields: ["reason", "guestMessage"],
    });
    const ask = {
      propertyId: PROPERTY,
      guestBookingId: BLOCK,
      reason: "Room closed for repairs",
      guestMessage: "Dear guest,\nwe are sorry.",
    };
    expect(action.input.safeParse(ask).success).toBe(true);
    // vayada reads the preview; the AI never names one.
    expect(action.input.safeParse({ ...ask, previewId: BLOCK }).success).toBe(false);
    for (const [field, value] of [
      ["reason", ""],
      ["reason", "   "],
      ["reason", "x".repeat(1001)],
      ["reason", "closed\u0007"],
      ["guestMessage", ""],
      ["guestMessage", "x".repeat(5001)],
    ] as const)
      expect(action.input.safeParse({ ...ask, [field]: value }).success, field).toBe(false);
    const { guestMessage: _none, ...noMessage } = ask;
    expect(action.input.safeParse(noMessage).success).toBe(true);
    // The change keeps the AI's fields with the preview's id, and sends only the id.
    const stored = { ...ask, previewId: ROOM };
    expect(action.requestInput.safeParse(stored).success).toBe(true);
    expect(action.routeInput.safeParse(stored).success).toBe(false);
    const built = changeRequest(action, stored, KEY);
    expect(built).toMatchObject({
      ok: true,
      request: {
        method: "POST",
        url: `/api/pms/properties/${PROPERTY}/reservations/${BLOCK}/host-actions/apply`,
        body: { previewId: ROOM, idempotencyKey: `${KEY}:booking_request_reject` },
      },
    });
    expect(built.ok && Object.keys(built.request.body).sort()).toEqual([
      "idempotencyKey",
      "previewId",
    ]);
  });

  it("allows a preview read only from the preview routes, with a time it holds until (VAY-2532 D2)", () => {
    const reject = {
      ...base,
      name: "test_reject",
      route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/apply",
      pathParams: { guestBookingId: z.uuid() },
      body: z.strictObject({ previewId: z.uuid() }),
      idempotency: { in: "body", fields: ["idempotencyKey"] },
      preconditions: ["previewId"],
      groupAfterUndo: "ask",
      currentState: {
        route:
          "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/preview",
        preview: { fields: z.strictObject({ reason: z.string() }), fixed: { action: "reject" } },
        pick: () => ({ previewId: ROOM }),
        answerBy: () => "2026-12-01T09:10:00.000Z",
      },
    } as const;
    expect(defineChangeAction(reject)).toMatchObject({ previewFields: ["reason"] });
    const preview = reject.currentState.preview;
    for (const [currentState, reason] of [
      // A write that is not a preview, or a preview from a GET.
      [
        { route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/no-show" },
        /only previews/,
      ],
      [
        { route: "GET /api/pms/properties/:propertyId/reservations/:guestBookingId" },
        /only previews/,
      ],
      // A POST without the preview's body.
      [{ preview: undefined }, /with a GET route/],
      [{ answerBy: undefined }, /until when it holds/],
      [{ answerBy: "soon" }, /until when it holds/],
      [{ refused: "no" }, /refused must be a function/],
      [{ preview: { ...preview, fields: z.strictObject({ previewId: z.string() }) } }, /clashes/],
      [
        { preview: { ...preview, fields: z.strictObject({ guestBookingId: z.string() }) } },
        /clashes/,
      ],
      [
        { preview: { ...preview, fields: z.strictObject({ idempotencyKey: z.string() }) } },
        /may not send/,
      ],
      [{ preview: { ...preview, fixed: { reason: "x" } } }, /is fixed/],
      [{ preview: { ...preview, fixed: { action: 1 } } }, /not a plain value/],
      [{ preview: { ...preview, fields: z.looseObject({ reason: z.string() }) } }, /unknown keys/],
    ] as const)
      expect(() =>
        defineChangeAction({
          ...reject,
          currentState: { ...reject.currentState, ...currentState },
        } as never),
      ).toThrow(reason);
    // A text to a guest may be a preview field.
    expect(defineChangeAction({ ...reject, guestText: { fields: ["reason"] } })).toMatchObject({
      guestText: { fields: ["reason"] },
    });
  });

  it("asks to publish only a response the route can publish (VAY-2532)", () => {
    const ask = { propertyId: PROPERTY, reviewId: BLOCK, text: "Thank you for staying with us." };
    expect(reviewReplyPublish.input.safeParse(ask).success).toBe(true);
    for (const text of ["", "   ", "Thank you\u0007", "x".repeat(10001)])
      expect(reviewReplyPublish.input.safeParse({ ...ask, text }).success, text).toBe(false);
    // Line breaks and tabs are text.
    expect(reviewReplyPublish.input.safeParse({ ...ask, text: "Thanks,\n\tAnna" }).success).toBe(
      true,
    );
  });

  it("keeps guest text off MCP until the owner turns it on (VAY-2529)", () => {
    const output = z.object({ note: z.object({ body: z.string() }) });
    expect(() => defineChangeAction({ ...base, surfaces: ["mcp"], output })).toThrow(/MCP/);
  });

  it("lists only checks that take the AI's limits as threaded", () => {
    expect(
      Object.entries(AUTHORITY_SITES)
        .filter(([, site]) => site.threaded)
        .map(([name]) => name)
        .sort(),
    ).toEqual([
      "booking_design_scope",
      "first_run_calendar_scope",
      "hotel_catalog_setup_scope",
      "pms_calendar_room_follow_up",
      "pms_inbox_reply_scope",
      "pms_inbox_triage_scope",
      "pms_physical_room_scope",
      "pms_physical_room_units",
      "pms_room_facts_scope",
      "pms_room_publication_scope",
      "property_listing_source_scope",
      "property_media_scope",
      "replacement_pricing",
    ]);
  });
});

describe("changeRequest (VAY-2522)", () => {
  it("puts the retry key, bound to the action, where the route reads it", () => {
    const release = defineChangeAction(base);
    expect(
      changeRequest(release, { propertyId: PROPERTY, blockId: BLOCK, expectedVersion: "3" }, KEY),
    ).toEqual({
      ok: true,
      request: {
        method: "DELETE",
        routeUrl: "/api/pms/properties/:propertyId/room-blocks/:blockId",
        url: `/api/pms/properties/${PROPERTY}/room-blocks/${BLOCK}`,
        body: {
          expectedVersion: "3",
          commandId: `${KEY}:test_release`,
          idempotencyKey: `${KEY}:test_release`,
        },
        idempotencyKey: `${KEY}:test_release`,
      },
    });
    const roomType = "eeeeeeee-0000-4000-8000-000000000002";
    const room = "eeeeeeee-0000-4000-8000-000000000003";
    expect(
      changeRequest(
        roomStatusSet,
        {
          propertyId: PROPERTY,
          roomTypeId: roomType,
          roomUnitId: room,
          expectedRevision: 2,
          changes: { status: "out_of_order" },
        },
        KEY,
      ),
    ).toMatchObject({
      ok: true,
      request: {
        method: "PUT",
        body: { expectedRevision: 2, changes: { status: "out_of_order" } },
        idempotencyKey: `${KEY}:room_status_set`,
      },
    });
  });

  it("sends the property in a Booking Admin route's :hotelId, and the key as a header (VAY-2527)", () => {
    const input = promoCodeCreate.input.parse({
      propertyId: PROPERTY,
      code: "WINTER15",
      discountType: "percentage",
      discountValue: "15",
      validUntil: "2027-01-31",
      maxUses: 10,
    });
    expect(changeRequest(promoCodeCreate, input, KEY)).toEqual({
      ok: true,
      request: {
        method: "POST",
        routeUrl: "/api/booking/hotels/:hotelId/promo-codes",
        url: `/api/booking/hotels/${PROPERTY}/promo-codes`,
        body: {
          code: "WINTER15",
          discountType: "percentage",
          discountValue: "15",
          validUntil: "2027-01-31",
          maxUses: 10,
          isActive: false,
        },
        idempotencyKey: `${KEY}:promo_code_create`,
      },
    });
  });

  it("refuses input it can't send, naming the field but never the value", () => {
    const result = changeRequest(
      roomStatusSet,
      {
        propertyId: PROPERTY,
        roomTypeId: "eeeeeeee-0000-4000-8000-000000000002",
        roomUnitId: "eeeeeeee-0000-4000-8000-000000000003",
        expectedRevision: 2,
        // The room's number is not the AI's to change through this action.
        changes: { status: "maintenance", operationalLabel: "SECRET-101" },
      },
      KEY,
    );
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain("SECRET-101");
  });
});

describe("the change registry (VAY-2522)", () => {
  it("lets the AI reach exactly each change's route, with its own method", () => {
    const versionReads = new Set(CHANGE_ACTIONS.map((action) => action.currentState?.route));
    for (const action of CHANGE_ACTIONS) {
      expect(aiActionRouteGate.allowsRoute(action.method, action.routeUrl)).toBe(true);
      // A GET only where vayada reads a change's versions (the room-block list).
      expect(aiActionRouteGate.allowsRoute("GET", action.routeUrl)).toBe(
        versionReads.has(`GET ${action.routeUrl}` as never),
      );
      expect(findChangeAction(action.key)).toBe(action);
    }
    // The room-block edit and the room's number stay out.
    expect(
      aiActionRouteGate.allowsRoute(
        "PATCH",
        "/api/pms/properties/:propertyId/room-blocks/:blockId",
      ),
    ).toBe(false);
    expect(
      aiActionRouteGate.allowsRoute(
        "PUT",
        "/api/pms/properties/:propertyId/room-types/:roomTypeId/physical-units/:roomUnitId/operational-label",
      ),
    ).toBe(false);
  });

  it("lets the AI reach exactly the routes of registered actions and their versions' reads", () => {
    const reachable = ROUTE_MANIFEST.filter((route) => {
      const space = route.indexOf(" ");
      return aiActionRouteGate.allowsRoute(route.slice(0, space), route.slice(space + 1));
    });
    const versionReads = CHANGE_ACTIONS.flatMap((action) =>
      action.currentState ? [action.currentState.route] : [],
    );
    expect(reachable.sort()).toEqual(
      [
        ...new Set([
          ...[...ROUTE_ACTIONS, ...INTERNAL_ACTIONS, ...CHANGE_ACTIONS].map((a) => a.route),
          ...versionReads,
        ]),
      ].sort(),
    );
    // The rooms list is rooms_list's own; the blocks and one conversation are read for versions only.
    // VAY-2509 adds the reservations list and detail and the Channel manager page's read, and the
    // five internal reads of the combined actions (prices, rates not selling, unread count, stats,
    // bookings by source). VAY-2559 adds the note delete and its notes list read, and the
    // release of several blocks (Undo only). VAY-2525 adds the room move, check-in and check-out,
    // and the manual booking (its version read is pricing_get's own); VAY-2559 the check-in's
    // reversal (Undo only). VAY-2527 adds a new promo code. VAY-2526 adds the bulk price change
    // and the read it is planned from. VAY-2527 adds the Inbox list (the conversation was read
    // already), a reply draft's save and its discard (Undo only); then the reviews list and one
    // review, a review response draft's save and its discard (Undo only). VAY-2532 adds publishing
    // a review response and sending a message to a guest (each only after a person's Yes).
    // VAY-2641 adds the Undo of a bulk price change (Undo only; its versions are read from the
    // bulk change's read). VAY-2532 B1 adds the booking confirmation again, and B2 marking a
    // booking paid (its version read is the reservation, read already). VAY-2532 E adds approving
    // and declining a guest's change request and the request's read. VAY-2532 E3/E4 adds
    // accepting and declining the extras a guest asked for and their read. VAY-2532 D2 adds
    // rejecting a booking request and the preview vayada makes for it. VAY-2532 F adds publishing
    // the booking page and the publication review it is read from. VAY-2532 D1 adds accepting a
    // booking request (its version read is the reservation, read already). VAY-2725 adds a new
    // hotel's summary and amenities and the setup step it is read from. VAY-2726 adds a new
    // hotel's photo import and the cover and gallery save its Undo makes (Undo only). VAY-2727
    // adds a new hotel's room type create and change, its number of rooms, the delete its Undo
    // makes (Undo only), and the room type and capacity reads they are read from.
    // VAY-2727 B1 adds a new hotel's room amenities and the room snapshot they are read from.
    // VAY-2727 B2 adds a new hotel's room photo import and the room photo save its Undo makes.
    // VAY-2728 adds a new hotel's first price and the first-prices read it is read from.
    // VAY-2729 adds a new hotel's Airbnb listing, its Undo's restore and the read of both.
    // VAY-2729 B adds a new hotel's booking page design and the design read it is read from.
    expect(reachable).toHaveLength(76);
    expect(reachable).toEqual(
      expect.arrayContaining([
        "GET /api/pms/properties/:propertyId/room-blocks",
        "GET /api/pms/properties/:propertyId/messaging/threads/:threadId",
        "GET /api/pms/properties/:propertyId/reviews/:reviewId",
        "POST /api/pms/properties/:propertyId/reviews/:reviewId/reply-draft/discard",
        "POST /api/pms/properties/:propertyId/reviews/:reviewId/reply",
        "POST /api/pms/properties/:propertyId/messaging/threads/:threadId/messages",
        "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/confirmation-email",
        "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/mark-paid",
        "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/accept",
        "GET /api/pms/properties/:hotelId/reservations/:bookingId/change-request",
        "POST /api/pms/properties/:hotelId/reservations/:bookingId/change-request/:changeRequestId/accept",
        "POST /api/pms/properties/:hotelId/reservations/:bookingId/change-request/:changeRequestId/decline",
        "GET /api/pms/properties/:hotelId/reservations/:bookingId/extras-request",
        "POST /api/pms/properties/:hotelId/reservations/:bookingId/extras-request/:requestId/accept",
        "POST /api/pms/properties/:hotelId/reservations/:bookingId/extras-request/:requestId/decline",
        "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/preview",
        "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/apply",
        "GET /api/hotel-setup/properties/:propertyId/steps/present-hotel",
        "PUT /api/hotel-setup/properties/:propertyId/steps/present-hotel",
      ]),
    );
    // A read delegation may write nothing but the preview a change reads (VAY-2532 D2).
    expect(
      ROUTE_MANIFEST.filter((route) => {
        const space = route.indexOf(" ");
        return aiActionRouteGate.allowsPreview!(route.slice(0, space), route.slice(space + 1));
      }),
    ).toEqual([
      "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/preview",
    ]);
  });

  it.each([
    ["not in the route list", "GET /api/pms/properties/:propertyId/made-up", /route list/],
    ["not for the AI at all", "GET /api/booking/hotels/:hotelId/policy-check", /no_caller/],
  ])("refuses a versions' read %s", (_label, route, reason) => {
    const action = defineChangeAction({
      ...base,
      currentState: { ...base.currentState, route: route as never },
    });
    expect(() => assertChangeRegistry([action], [])).toThrow(reason);
  });

  it("registers one change per route: the app holds a write to the change of its route", () => {
    const twin = defineChangeAction({
      ...base,
      name: "test_release_twin",
      route:
        "PUT /api/pms/properties/:propertyId/room-types/:roomTypeId/physical-units/:roomUnitId",
      pathParams: { roomTypeId: z.uuid(), roomUnitId: z.uuid() },
    });
    expect(() => assertChangeRegistry([roomStatusSet, twin], [])).toThrow(/second on its route/);
  });

  // VAY-2560: the reject and the cancel apply a stored preview each, on Booking actions' Apply.
  it("lets changes that each apply a stored preview share a route, and no other change", () => {
    expect(bookingCancel.route).toBe(bookingRequestReject.route);
    expect(assertChangeRegistry([bookingRequestReject, bookingCancel], [])).toHaveLength(2);
    const plain = defineChangeAction({
      ...base,
      name: "test_apply_without_preview",
      route: bookingRequestReject.route,
      pathParams: { guestBookingId: z.uuid() },
      body: z.strictObject({ previewId: z.uuid() }),
      idempotency: { in: "body", fields: ["idempotencyKey"] },
      preconditions: ["previewId"],
    });
    for (const order of [
      [bookingRequestReject, plain],
      [plain, bookingCancel],
    ]) {
      expect(() => assertChangeRegistry(order, [])).toThrow(/second on its route/);
    }
  });

  it("registers only changes defineChangeAction made", () => {
    expect(() => assertChangeRegistry([{ ...roomStatusSet }], [])).toThrow(/defineChangeAction/);
  });

  it("offers the first changes to AI apps only, each counted as it will run once Undo exists (VAY-2528)", () => {
    const offered = CHANGE_ACTIONS.filter((action) => action.surfaces.length > 0);
    expect(offered.map((action) => [action.name, action.surfaces, action.groupAfterUndo])).toEqual([
      ...[
        "booking_note_add",
        "room_block_create",
        "room_block_release",
        "room_status_set",
        "thread_mark_done",
        "thread_follow_up",
        "thread_reopen",
      ].map((name) => [name, ["mcp"], "do"]),
      // VAY-2525: change batch 1 on MCP; a manual booking always asks first, and so does a
      // check-out (VAY-2559: no Undo takes its add-ons back).
      ...["booking_room_move", "booking_check_in"].map((name) => [name, ["mcp"], "do"]),
      ["booking_check_out", ["mcp"], "ask"],
      ["booking_create", ["mcp"], "ask"],
      // VAY-2527: in the app too, and always Ask first (no Undo).
      ["promo_code_create", ["mcp", "in_app"], "ask"],
      // VAY-2526: a bulk price change always asks first.
      ["prices_change", ["mcp"], "ask"],
      // VAY-2725: a new hotel's summary and amenities, with Undo, until the page is live.
      ["property_presentation_set", ["mcp"], "do"],
      // VAY-2726: a new hotel's photos from its listing, with Undo, until the page is live.
      ["property_photos_import", ["mcp"], "do"],
      // VAY-2727: a new hotel's room types and their number of rooms, with Undo, until live.
      ["room_type_create", ["mcp"], "do"],
      ["room_type_update", ["mcp"], "do"],
      ["room_count_set", ["mcp"], "do"],
      ["room_amenities_set", ["mcp"], "do"],
      ["room_photos_import", ["mcp"], "do"],
      // VAY-2728: a new hotel's first price, until live; no Undo (set again replaces it).
      ["prices_set_initial", ["mcp"], "do"],
      // VAY-2729: the Airbnb listing a new hotel is set up from, with Undo, until live.
      ["listing_source_set", ["mcp"], "do"],
      // VAY-2729: a new hotel's booking page design, with Undo, until live.
      ["booking_design_set", ["mcp"], "do"],
      ["calendar_open", ["mcp"], "do"],
      // VAY-2532 B1: the booking confirmation again always asks first.
      ["booking_confirmation_email_send", ["mcp"], "ask"],
      // VAY-2532 B2: a payment recorded always asks first (no Undo).
      ["booking_mark_paid", ["mcp"], "ask"],
      // VAY-2532 D1: a booking request accepted (a card charged) always asks first (no Undo).
      ["booking_request_accept", ["mcp"], "ask"],
      // VAY-2527 (decision 250): a reply draft, saved without a Yes.
      ["inbox_reply_draft_save", ["mcp"], "do"],
      ["review_reply_draft_save", ["mcp"], "do"],
      // VAY-2532: publishing a review response, a message to a guest and an answer to a guest's
      // change request always ask first.
      ["review_reply_publish", ["mcp"], "ask"],
      ["inbox_message_send", ["mcp"], "ask"],
      ["booking_change_accept", ["mcp"], "ask"],
      ["booking_change_decline", ["mcp"], "ask"],
      ["booking_extras_accept", ["mcp"], "ask"],
      ["booking_extras_decline", ["mcp"], "ask"],
      // VAY-2532 D2: rejecting a booking request always asks first.
      ["booking_request_reject", ["mcp"], "ask"],
      // VAY-2560: cancelling a booking always asks first, in the app too.
      ["booking_cancel", ["mcp", "in_app"], "ask"],
      ["booking_dates_change", ["mcp", "in_app"], "ask"],
      // VAY-2532 F: publishing the booking page, from an AI app or Ask AI, always asks first.
      ["booking_page_publish", ["mcp", "in_app"], "ask"],
    ]);
    // Undo's own inverses are offered to no AI.
    expect(
      CHANGE_ACTIONS.filter((action) => action.surfaces.length === 0).map((action) => action.name),
    ).toEqual([
      "booking_note_delete",
      "room_block_release_many",
      "booking_check_in_reverse",
      "prices_change_undo",
      "property_media_presentation_restore",
      "room_type_setup_delete",
      "room_media_restore",
      "listing_source_restore",
      "inbox_reply_draft_discard",
      "review_reply_draft_discard",
    ]);
    const inApp = defineChangeAction({ ...base, surfaces: ["in_app"] });
    expect(assertChangeRegistry([inApp], [])).toEqual([inApp]);
  });

  it("lets only the reply drafts run without a Yes (decision 250; VAY-2635 gates any other)", () => {
    expect(
      CHANGE_ACTIONS.filter((action) => action.group === "do").map((action) => [
        action.key,
        action.draft,
        action.surfaces,
      ]),
    ).toEqual([
      ["inbox_reply_draft_save@1", true, ["mcp"]],
      ["review_reply_draft_save@1", true, ["mcp"]],
    ]);
  });

  it("tells the AI app each draft's own words: every no-Yes change has them (VAY-2527)", () => {
    for (const action of CHANGE_ACTIONS.filter((change) => change.group === "do"))
      expect([action.name, DRAFT_MESSAGES[action.name]?.done]).toEqual([
        action.name,
        expect.any(String),
      ]);
  });

  it("saves a draft without a Yes, and nothing else (decision 250)", () => {
    const draft = defineChangeAction({ ...base, name: "test_draft", group: "do", draft: true });
    expect(draft).toMatchObject({ group: "do", draft: true, groupAfterUndo: "do" });
  });

  it("refuses a change whose name a read action already has", () => {
    const clash = defineChangeAction({ ...base, name: AI_ACTIONS[0]!.name, version: 2 });
    expect(() => assertChangeRegistry([clash], AI_ACTIONS)).toThrow(/two versions/);
  });

  it("refuses a change on a route that is sorted for later", () => {
    const edit = defineChangeAction({
      ...base,
      route: "PATCH /api/pms/properties/:propertyId/room-blocks/:blockId",
    });
    expect(() => assertChangeRegistry([edit], [])).toThrow(/later/);
  });
});

describe("delegatedWriteProblem: a delegated write is held to its change (VAY-2522)", () => {
  const key = `${KEY}:room_status_set`;
  const write = (overrides: Record<string, unknown> = {}) => ({
    method: "PUT",
    routeUrl: roomStatusSet.routeUrl,
    params: { propertyId: PROPERTY, roomTypeId: ROOM_TYPE, roomUnitId: ROOM },
    query: {},
    body: { expectedRevision: 2, changes: { status: "maintenance" } },
    idempotencyKey: key,
    ...overrides,
  });

  it("lets through exactly what the change lets the AI send", () => {
    expect(delegatedWriteProblem(write())).toBeNull();
  });

  const NOT_THIS_CHANGE = /not what this change lets/;
  it.each([
    [
      "another route",
      { routeUrl: "/api/pms/properties/:propertyId/room-blocks/:blockId" },
      /not the route/,
    ],
    ["another method on the route", { method: "DELETE" }, /not the route/],
    [
      "the room's number",
      { body: { expectedRevision: 2, changes: { operationalLabel: "9" } } },
      NOT_THIS_CHANGE,
    ],
    [
      "the room's floor next to its state",
      { body: { expectedRevision: 2, changes: { status: "maintenance", floor: "3" } } },
      NOT_THIS_CHANGE,
    ],
    [
      "a field of its own",
      { body: { expectedRevision: 2, changes: { status: "maintenance" }, extra: 1 } },
      NOT_THIS_CHANGE,
    ],
    [
      "a body field for a path parameter",
      { body: { expectedRevision: 2, propertyId: PROPERTY } },
      /path parameter/,
    ],
    ["a query", { query: { force: "1" } }, /query/],
    ["no retry key", { idempotencyKey: undefined }, /retry key/],
    ["a retry key of another change", { idempotencyKey: `${KEY}:room_block_release` }, /retry key/],
    ["a body that is not an object", { body: [1] }, /malformed/],
  ])("refuses %s", (_label, overrides, reason) => {
    expect(delegatedWriteProblem(write(overrides))).toMatch(reason);
  });

  it("holds a Booking Admin :hotelId write to its change, the property as propertyId (VAY-2527)", () => {
    const promoKey = `${KEY}:promo_code_create`;
    const promoWrite = (body: Record<string, unknown>, params = { hotelId: PROPERTY }) => ({
      method: "POST",
      routeUrl: promoCodeCreate.routeUrl,
      params,
      query: {},
      body,
      idempotencyKey: promoKey,
    });
    const body = {
      code: "WINTER15",
      discountType: "percentage",
      discountValue: "15",
      validUntil: "2027-01-31",
      maxUses: 10,
      isActive: false,
    };
    expect(delegatedWriteProblem(promoWrite(body))).toBeNull();
    expect(delegatedWriteProblem(promoWrite({ ...body, propertyId: PROPERTY }))).toMatch(
      /path parameter/,
    );
    expect(delegatedWriteProblem(promoWrite({ ...body, minBookingValue: "100" }))).toMatch(
      NOT_THIS_CHANGE,
    );
    expect(delegatedWriteProblem(promoWrite(body, { hotelId: "not-a-property" }))).toMatch(
      NOT_THIS_CHANGE,
    );
  });

  it("holds a body retry key to the request's own", () => {
    const release = `${KEY}:room_block_release`;
    const body = { expectedVersion: "room-block-v2", commandId: release, idempotencyKey: release };
    const blockWrite = {
      method: "DELETE",
      routeUrl: "/api/pms/properties/:propertyId/room-blocks/:blockId",
      params: { propertyId: PROPERTY, blockId: BLOCK },
      query: {},
      body,
      idempotencyKey: release,
    };
    expect(delegatedWriteProblem(blockWrite)).toBeNull();
    expect(delegatedWriteProblem({ ...blockWrite, body: { ...body, commandId: "other" } })).toMatch(
      /retry key/,
    );
    const withoutKey = { expectedVersion: body.expectedVersion, commandId: release };
    expect(delegatedWriteProblem({ ...blockWrite, body: withoutKey })).toMatch(/retry key/);
  });

  it("holds a preview to what a change sends it, and the Apply to the preview's id (VAY-2532 D2)", () => {
    const params = { propertyId: PROPERTY, guestBookingId: BLOCK };
    const preview = (overrides: Record<string, unknown> = {}) => ({
      method: "POST",
      routeUrl: "/api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/preview",
      params,
      query: {},
      body: { action: "reject", reason: "Closed for repairs", guestMessage: "We are sorry." },
      idempotencyKey: undefined,
      ...overrides,
    });
    expect(delegatedWriteProblem(preview())).toBeNull();
    expect(
      delegatedWriteProblem(preview({ body: { action: "reject", reason: "Closed" } })),
    ).toBeNull();
    const notSent = /not what a change lets vayada send/;
    for (const body of [
      // Another action than the change's, or none.
      { action: "cancel", reason: "Closed" },
      { reason: "Closed" },
      // A field no change sends the preview, or one it shapes otherwise.
      { action: "reject", reason: "Closed", checkIn: "2027-02-12" },
      { action: "reject", reason: "Closed", cancellationKind: "property" },
      { action: "reject", reason: "" },
    ])
      expect(delegatedWriteProblem(preview({ body })), JSON.stringify(body)).toMatch(notSent);
    expect(delegatedWriteProblem(preview({ idempotencyKey: KEY }))).toMatch(/no retry key/);
    expect(delegatedWriteProblem(preview({ query: { x: "1" } }))).toMatch(/no query/);
    expect(delegatedWriteProblem(preview({ body: [1] }))).toMatch(/malformed/);

    // The Apply carries the preview's id and the retry key only.
    const key = `${KEY}:booking_request_reject`;
    const apply = (body: Record<string, unknown>) => ({
      method: "POST",
      routeUrl: bookingRequestReject.routeUrl,
      params,
      query: {},
      body: { previewId: ROOM, idempotencyKey: key, ...body },
      idempotencyKey: key,
    });
    expect(delegatedWriteProblem(apply({}))).toBeNull();
    expect(delegatedWriteProblem(apply({ reason: "Closed" }))).toMatch(NOT_THIS_CHANGE);
    expect(delegatedWriteProblem(apply({ previewId: undefined }))).toMatch(NOT_THIS_CHANGE);
  });

  it("holds a cancel's preview to who asked, and picks the Apply's change by its retry key (VAY-2560)", () => {
    const params = { propertyId: PROPERTY, guestBookingId: BLOCK };
    const preview = (body: Record<string, unknown>) => ({
      method: "POST",
      routeUrl: "/api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/preview",
      params,
      query: {},
      body,
      idempotencyKey: undefined,
    });
    for (const cancellationKind of ["property", "guest_request"]) {
      expect(
        delegatedWriteProblem(
          preview({
            action: "cancel",
            cancellationKind,
            reason: "Flooded",
            guestMessage: "Sorry.",
          }),
        ),
      ).toBeNull();
    }
    // A date change's preview takes the new dates (PR 2).
    expect(
      delegatedWriteProblem(
        preview({
          action: "edit_dates",
          checkIn: "2027-02-19",
          checkOut: "2027-02-22",
          reason: "Later",
        }),
      ),
    ).toBeNull();
    const notSent = /not what a change lets vayada send/;
    for (const body of [
      // The AI always says who asked.
      { action: "cancel", reason: "Flooded" },
      { action: "cancel", cancellationKind: "guest", reason: "Flooded" },
      // Dates are no cancel's.
      { action: "cancel", cancellationKind: "property", reason: "Flooded", checkIn: "2027-02-12" },
      // A date change needs both dates, as dates, and no cancellation kind.
      { action: "edit_dates", reason: "Later", checkIn: "2027-02-19" },
      { action: "edit_dates", reason: "Later", checkIn: "19 Feb", checkOut: "2027-02-22" },
      {
        action: "edit_dates",
        reason: "Later",
        checkIn: "2027-02-19",
        checkOut: "2027-02-22",
        cancellationKind: "property",
      },
    ])
      expect(delegatedWriteProblem(preview(body)), JSON.stringify(body)).toMatch(notSent);

    // One Apply route, two changes: the retry key names the one the executor runs.
    const apply = (key: string | undefined) => ({
      method: "POST",
      routeUrl: bookingCancel.routeUrl,
      params,
      query: {},
      body: { previewId: ROOM, idempotencyKey: key },
      idempotencyKey: key,
    });
    expect(delegatedWriteProblem(apply(`${KEY}:booking_cancel`))).toBeNull();
    expect(delegatedWriteProblem(apply(`${KEY}:booking_request_reject`))).toBeNull();
    expect(delegatedWriteProblem(apply(`${KEY}:booking_dates_change`))).toBeNull();
    for (const key of [`${KEY}:room_block_release`, KEY, undefined])
      expect(delegatedWriteProblem(apply(key)), String(key)).toMatch(/retry key/);
    // The cancel's request is built as the reject's, with its own name in the key.
    const built = changeRequest(
      bookingCancel,
      {
        propertyId: PROPERTY,
        guestBookingId: BLOCK,
        cancellationKind: "guest_request",
        reason: "Flight cancelled",
        previewId: ROOM,
      },
      KEY,
    );
    expect(built).toMatchObject({
      ok: true,
      request: {
        url: `/api/pms/properties/${PROPERTY}/reservations/${BLOCK}/host-actions/apply`,
        body: { previewId: ROOM, idempotencyKey: `${KEY}:booking_cancel` },
      },
    });
    expect(bookingCancel).toMatchObject({
      previewFields: ["cancellationKind", "reason", "guestMessage"],
      permission: "pms.reservation.cancel",
      alsoNeeds: ["pms.reservation.update", "pms.reservation.read"],
    });
  });
});
