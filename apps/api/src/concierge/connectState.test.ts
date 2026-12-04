import { describe, expect, it } from "vitest";

import { createConnectStateSigner } from "./connectState.js";

const SECRET = "0123456789abcdef0123456789abcdef";
const scope = {
  hotelId: "hotel-1",
  propertyId: "20000000-0000-4000-8000-00000000000a",
  userId: "50000000-0000-4000-8000-000000000005",
};

describe("Concierge connect state (VAY-2539)", () => {
  it("comes back unchanged for 10 minutes, and is different every time", () => {
    let now = 1_000_000;
    const signer = createConnectStateSigner(SECRET, () => now);
    const state = signer.sign(scope);

    expect(signer.verify(state)).toMatchObject(scope);
    expect(signer.sign(scope)).not.toBe(state);
    now += 10 * 60 * 1000;
    expect(signer.verify(state)).toBeNull();
  });

  it("refuses a changed, foreign or malformed state", () => {
    const signer = createConnectStateSigner(SECRET);
    const [data, signature] = signer.sign(scope).split(".");
    const changed = Buffer.from(
      Buffer.from(data!, "base64url").toString().replace("hotel-1", "hotel-2"),
    ).toString("base64url");

    for (const state of [
      `${changed}.${signature}`,
      createConnectStateSigner("f".repeat(32)).sign(scope),
      `${data}.${signature}.extra`,
      data!,
      "",
    ])
      expect(signer.verify(state)).toBeNull();
  });
});
