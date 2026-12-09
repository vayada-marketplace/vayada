import { afterEach, describe, expect, it, vi } from "vitest";

import { bookingWebPublic, fetchApi } from "./client";

// What undici throws when it can't connect: "fetch failed", the reason on `cause`.
function connectTimeout(): TypeError {
  const cause = Object.assign(
    new AggregateError([new Error("connect ETIMEDOUT"), new Error("connect ETIMEDOUT")]),
    { code: "ETIMEDOUT" },
  );
  return new TypeError("fetch failed", { cause });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchApi", () => {
  it("names the host and the reason of a failed server request, and nothing else", async () => {
    const failure = connectTimeout();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      bookingWebPublic.get(
        "https://next-api.example.com/api/booking-web/hotels/alpenrose?locale=en&token=secret",
      ),
    ).rejects.toBe(failure);

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]).toEqual([
      "Booking Web API fetch failed: host=next-api.example.com code=ETIMEDOUT",
    ]);
  });

  it("takes the code from the first refused address when only the addresses carry one", async () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValue(new TypeError("fetch failed", { cause: new AggregateError([refused]) })),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(fetchApi("https://next-api.example.com:8443/api/x")).rejects.toThrow(
      "fetch failed",
    );
    expect(log).toHaveBeenCalledWith(
      "Booking Web API fetch failed: host=next-api.example.com:8443 code=ECONNREFUSED",
    );
  });

  it("says a timeout by its name", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("The operation was aborted.", "TimeoutError")),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(fetchApi("https://next-api.example.com/api/x")).rejects.toThrow();
    expect(log).toHaveBeenCalledWith(
      "Booking Web API fetch failed: host=next-api.example.com code=TimeoutError",
    );
  });

  it("logs nothing in the browser or when the request is answered", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 503 })));
    await expect(fetchApi("https://next-api.example.com/api/x")).resolves.toHaveProperty(
      "status",
      503,
    );

    vi.stubGlobal("window", {});
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(connectTimeout()));
    await expect(fetchApi("/api/booking-web/hotels/alpenrose")).rejects.toThrow("fetch failed");

    expect(log).not.toHaveBeenCalled();
  });
});
