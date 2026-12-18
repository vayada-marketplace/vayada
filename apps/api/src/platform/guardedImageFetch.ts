/**
 * VAY-2726: downloads one photo from a URL an AI app sent, for a new hotel's gallery. Only from
 * the allowed hosts (Airbnb's photo host), over https, never to a private address, never
 * following a redirect, at most 10 MB, and only a JPEG, PNG or WebP (by its first bytes, not only
 * its header). The address checked is the one connected to, so a DNS answer can't be swapped
 * between the check and the request.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP } from "node:net";

export const PHOTO_IMPORT_HOSTS: readonly string[] = ["a0.muscache.com"];
export const PHOTO_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_IMPORT_TIMEOUT_MS = 15_000;

export type ImportedImageType = "image/jpeg" | "image/png" | "image/webp";

export type GuardedImageRefusal =
  | "not_https"
  | "host_not_allowed"
  | "private_address"
  | "redirect"
  | "not_found"
  | "too_large"
  | "not_an_image"
  | "timeout"
  | "unreachable";

export type GuardedImage =
  | { ok: true; bytes: Buffer; contentType: ImportedImageType }
  | { ok: false; code: GuardedImageRefusal; message: string };

/** One HTTPS GET to a checked address; the default is node:https, tests pass their own. */
export type PinnedImageRequest = (input: {
  url: URL;
  address: string;
  family: 4 | 6;
  signal: AbortSignal;
}) => Promise<{
  status: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Uint8Array>;
}>;

export type GuardedImageFetchOptions = {
  allowedHosts?: readonly string[];
  maxBytes?: number;
  timeoutMs?: number;
  lookup?: (hostname: string) => Promise<{ address: string; family: number }[]>;
  request?: PinnedImageRequest;
};

// Every range that isn't the public internet: this host's own, the private networks, link-local
// (cloud metadata at 169.254.169.254), carrier NAT, multicast and the reserved ones.
// (BlockList matches an IPv4-mapped IPv6 address against the IPv4 ranges by itself, and would
// match every IPv4 address against a ::ffff:0:0/96 range, so there is none.)
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  BLOCKED.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96], // the unspecified address and IPv4-compatible ones (::7f00:1)
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2001::", 32], // Teredo
  ["2002::", 16], // 6to4, which carries an IPv4 address
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  BLOCKED.addSubnet(network, prefix, "ipv6");
}

/** Whether an address is outside the public internet (an IPv4-mapped IPv6 one by its IPv4). */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return BLOCKED.check(mapped[1]!, "ipv4");
  return BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** The image type by its first bytes, or null. */
export function sniffImageType(bytes: Uint8Array): ImportedImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte)
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "RIFF" &&
    Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

const refuse = (code: GuardedImageRefusal, message: string): GuardedImage => ({
  ok: false,
  code,
  message,
});

export async function fetchGuardedImage(
  rawUrl: string,
  options: GuardedImageFetchOptions = {},
): Promise<GuardedImage> {
  const allowedHosts = options.allowedHosts ?? PHOTO_IMPORT_HOSTS;
  const maxBytes = options.maxBytes ?? PHOTO_IMPORT_MAX_BYTES;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return refuse("not_https", "This is not a web address.");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443")
  ) {
    return refuse("not_https", "Only https photo addresses are taken.");
  }
  const host = url.hostname.toLowerCase();
  if (!allowedHosts.includes(host)) {
    return refuse(
      "host_not_allowed",
      `Photos are taken only from ${allowedHosts.join(", ")}, not from ${host}.`,
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? PHOTO_IMPORT_TIMEOUT_MS);
  try {
    let addresses: { address: string; family: number }[];
    try {
      // The lookup itself can't be cancelled; the timer still ends the wait for it.
      addresses = await Promise.race([
        (options.lookup ?? ((name) => dnsLookup(name, { all: true })))(host),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener("abort", () => reject(new Error("timeout"))),
        ),
      ]);
    } catch {
      if (controller.signal.aborted)
        return refuse("timeout", "The photo took too long to download.");
      return refuse("unreachable", `${host} could not be found.`);
    }
    // Every answer must be public: a name that also points inside is refused as a whole.
    if (addresses.length === 0 || addresses.some(({ address }) => isBlockedAddress(address))) {
      return refuse("private_address", `${host} points to an address vayada doesn't fetch from.`);
    }
    const target = addresses[0]!;
    const response = await (options.request ?? pinnedHttpsRequest)({
      url,
      address: target.address,
      family: target.family === 6 ? 6 : 4,
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      return refuse(
        "redirect",
        "The photo address redirects elsewhere; send the photo's own address.",
      );
    }
    if (response.status !== 200) {
      return refuse("not_found", `The photo address answered ${response.status}.`);
    }
    const declared = Number(response.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return refuse("too_large", `The photo is over ${maxBytes / 1024 / 1024} MB.`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) {
        controller.abort();
        return refuse("too_large", `The photo is over ${maxBytes / 1024 / 1024} MB.`);
      }
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    const contentType = sniffImageType(bytes);
    if (!contentType)
      return refuse("not_an_image", "The address is not a JPEG, PNG or WebP photo.");
    return { ok: true, bytes, contentType };
  } catch (error) {
    if (controller.signal.aborted) return refuse("timeout", "The photo took too long to download.");
    void error;
    return refuse("unreachable", "The photo could not be downloaded.");
  } finally {
    clearTimeout(timer);
    // Whatever was left unread (a redirect's body, an oversize rest) is dropped with its socket.
    controller.abort();
  }
}

/** node:https to the checked address; TLS still checks the certificate for the host name. */
const pinnedHttpsRequest: PinnedImageRequest = ({ url, address, family, signal }) =>
  new Promise((resolve, reject) => {
    const request = https.request(
      url,
      {
        method: "GET",
        signal,
        headers: {
          accept: "image/jpeg, image/png, image/webp",
          "user-agent": "vayada-photo-import",
        },
        // The one address checked above, whatever DNS says now.
        lookup: (_hostname, lookupOptions, callback) =>
          lookupOptions.all
            ? (
                callback as unknown as (
                  error: null,
                  all: { address: string; family: number }[],
                ) => void
              )(null, [{ address, family }])
            : callback(null, address, family),
      },
      (response) =>
        resolve({
          status: response.statusCode ?? 0,
          headers: Object.fromEntries(
            Object.entries(response.headers).map(([key, value]) => [
              key,
              Array.isArray(value) ? value.join(",") : value,
            ]),
          ),
          body: response,
        }),
    );
    request.on("error", reject);
    request.end();
  });
