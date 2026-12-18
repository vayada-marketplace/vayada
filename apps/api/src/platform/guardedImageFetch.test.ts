import { describe, expect, it, vi } from "vitest";

import {
  fetchGuardedImage,
  isBlockedAddress,
  sniffImageType,
  type PinnedImageRequest,
} from "./guardedImageFetch.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
const PHOTO = "https://a0.muscache.com/im/pictures/abc.jpg";
const PUBLIC = [{ address: "151.101.1.1", family: 4 }];

async function* chunks(...parts: Buffer[]) {
  for (const part of parts) yield part;
}

const answering = (
  status: number,
  body: Buffer[] = [JPEG],
  headers: Record<string, string> = {},
): PinnedImageRequest & ReturnType<typeof vi.fn> =>
  vi.fn(async () => ({ status, headers, body: chunks(...body) }));

describe("downloading a photo an AI app sent (VAY-2726)", () => {
  it("downloads a JPEG, PNG or WebP from the allowed host, from the address it checked", async () => {
    for (const [bytes, type] of [
      [JPEG, "image/jpeg"],
      [PNG, "image/png"],
      [WEBP, "image/webp"],
    ] as const) {
      const request = answering(200, [bytes.subarray(0, 3), bytes.subarray(3)]);
      const result = await fetchGuardedImage(PHOTO, { lookup: async () => PUBLIC, request });
      expect(result).toEqual({ ok: true, bytes, contentType: type });
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ address: "151.101.1.1", family: 4 }),
      );
    }
  });

  it("refuses other schemes, hosts, credentials and ports before any lookup", async () => {
    const lookup = vi.fn(async () => PUBLIC);
    for (const [url, code] of [
      ["http://a0.muscache.com/x.jpg", "not_https"],
      ["https://user:pw@a0.muscache.com/x.jpg", "not_https"],
      ["https://a0.muscache.com:8443/x.jpg", "not_https"],
      ["https://evil.example/x.jpg", "host_not_allowed"],
      ["https://a0.muscache.com.evil.example/x.jpg", "host_not_allowed"],
      ["https://169.254.169.254/latest/meta-data", "host_not_allowed"],
      ["not a url", "not_https"],
    ] as const) {
      expect(await fetchGuardedImage(url, { lookup })).toMatchObject({ ok: false, code });
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it("refuses a host that points to any private address, and asks nothing of it", async () => {
    for (const address of [
      "10.0.0.5",
      "127.0.0.1",
      "169.254.169.254",
      "::1",
      "fd00::1",
      "::ffff:10.1.2.3",
    ]) {
      const request = answering(200);
      const result = await fetchGuardedImage(PHOTO, {
        lookup: async () => [...PUBLIC, { address, family: address.includes(":") ? 6 : 4 }],
        request,
      });
      expect(result).toMatchObject({ ok: false, code: "private_address" });
      expect(request).not.toHaveBeenCalled();
    }
  });

  it("never follows a redirect, and refuses a missing photo", async () => {
    const redirect = answering(302, [], { location: "http://169.254.169.254/" });
    expect(
      await fetchGuardedImage(PHOTO, { lookup: async () => PUBLIC, request: redirect }),
    ).toMatchObject({
      ok: false,
      code: "redirect",
    });
    expect(redirect).toHaveBeenCalledTimes(1);
    expect(
      await fetchGuardedImage(PHOTO, { lookup: async () => PUBLIC, request: answering(404) }),
    ).toMatchObject({ ok: false, code: "not_found" });
  });

  it("refuses over 10 MB, by its header or while reading, and anything that isn't a photo", async () => {
    const lookup = async () => PUBLIC;
    expect(
      await fetchGuardedImage(PHOTO, {
        lookup,
        request: answering(200, [JPEG], { "content-length": String(11 * 1024 * 1024) }),
      }),
    ).toMatchObject({ ok: false, code: "too_large" });
    expect(
      await fetchGuardedImage(PHOTO, {
        lookup,
        maxBytes: 10,
        request: answering(200, [JPEG, JPEG]),
      }),
    ).toMatchObject({ ok: false, code: "too_large" });
    expect(
      await fetchGuardedImage(PHOTO, {
        lookup,
        request: answering(200, [Buffer.from("<html>not a photo</html>")], {
          "content-type": "image/jpeg",
        }),
      }),
    ).toMatchObject({ ok: false, code: "not_an_image" });
  });

  it("gives up on a name lookup that never answers", async () => {
    expect(
      await fetchGuardedImage(PHOTO, { lookup: () => new Promise(() => {}), timeoutMs: 20 }),
    ).toMatchObject({ ok: false, code: "timeout" });
  });

  it("gives up after its time, and on a name that can't be found", async () => {
    const hanging: PinnedImageRequest = ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    expect(
      await fetchGuardedImage(PHOTO, {
        lookup: async () => PUBLIC,
        request: hanging,
        timeoutMs: 20,
      }),
    ).toMatchObject({ ok: false, code: "timeout" });
    expect(
      await fetchGuardedImage(PHOTO, {
        lookup: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    ).toMatchObject({ ok: false, code: "unreachable" });
  });

  it("tells public from private addresses and photos from other bytes", () => {
    expect(isBlockedAddress("151.101.1.1")).toBe(false);
    expect(isBlockedAddress("2a04:4e42::1")).toBe(false);
    for (const address of [
      "0.0.0.0",
      "172.16.3.4",
      "192.168.1.1",
      "100.64.0.1",
      "fe80::1",
      "::7f00:1",
      "2002:7f00:1::",
      "2001:0:4136::1",
      "nonsense",
    ]) {
      expect(isBlockedAddress(address)).toBe(true);
    }
    expect(sniffImageType(Buffer.from("GIF89a"))).toBeNull();
  });
});
