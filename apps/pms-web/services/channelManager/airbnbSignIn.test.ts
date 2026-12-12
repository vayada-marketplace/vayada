import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { airbnbSignInProperty, forgetAirbnbSignIn, rememberAirbnbSignIn } from "./airbnbSignIn";

let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const inTwoHours = () => new Date(Date.now() + 2 * 3_600_000).toISOString();

describe("which hotel an Airbnb sign-in belongs to (VAY-2659)", () => {
  it("remembers the hotel per sign-in until it's finished", () => {
    rememberAirbnbSignIn("a1", "hotel-a", inTwoHours());
    rememberAirbnbSignIn("a2", "hotel-b", inTwoHours());
    expect(airbnbSignInProperty("a1")).toBe("hotel-a");
    expect(airbnbSignInProperty("a2")).toBe("hotel-b");
    forgetAirbnbSignIn("a1");
    expect(airbnbSignInProperty("a1")).toBeNull();
    expect(airbnbSignInProperty("a2")).toBe("hotel-b");
  });

  it("drops sign-ins whose link has expired when it remembers a new one", () => {
    rememberAirbnbSignIn("old", "hotel-a", new Date(Date.now() - 1_000).toISOString());
    rememberAirbnbSignIn("new", "hotel-a", inTwoHours());
    expect(airbnbSignInProperty("old")).toBeNull();
    expect(airbnbSignInProperty("new")).toBe("hotel-a");
  });

  it("falls back to nothing when storage is unreadable or blocked", () => {
    store.set("pms_airbnb_sign_ins", "{not json");
    expect(airbnbSignInProperty("a1")).toBeNull();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(() => rememberAirbnbSignIn("a1", "hotel-a", inTwoHours())).not.toThrow();
    expect(airbnbSignInProperty("a1")).toBeNull();
  });
});
