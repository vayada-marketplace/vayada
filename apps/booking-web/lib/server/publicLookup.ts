/**
 * VAY-2738: this server's copies of the API's public lookups (a hotel, an agency page, a host).
 *
 * Next's own fetch cache stores only 200 answers: once a hotel went offline, the API's 404 never
 * replaced the old copy, and search engines kept getting the hotel. Here "there is none" is an
 * answer like any other and replaces the copy too. An API that fails or is slow says nothing: the
 * last good copy stays for as long as that lasts.
 */
const FRESH_MS = 60_000;
/** After a failed read, the copy is served this long before the API is asked again. */
const RETRY_MS = 30_000;
const TIMEOUT_MS = 10_000;
/** With an old copy at hand a visitor waits only this long for a new one; the read goes on. */
const WAIT_WITH_COPY_MS = 1_000;
const MAX_COPIES = 1_000;

type Copy = { value: unknown; freshUntil: number };
type Lookups = { copies: Map<string, Copy>; reads: Map<string, Promise<unknown>> };
type LookupInit = { cache: "no-store"; signal: AbortSignal };

// Pages and the sitemap are bundled apart, each with its own instance of this module; on
// globalThis they share the copies. (The middleware has its own globalThis, and so its own.)
const shared = globalThis as typeof globalThis & { __vayadaPublicLookups?: Lookups };
const { copies, reads } = (shared.__vayadaPublicLookups ??= {
  copies: new Map(),
  reads: new Map(),
});

/**
 * `read` resolves to the value, or to null when the API itself says there is none; it throws when
 * it can't tell. So does this, when there is no copy either.
 */
export async function publicLookup<T>(
  key: string,
  read: (init: LookupInit) => Promise<T | null>,
  timeoutMs = TIMEOUT_MS,
): Promise<T | null> {
  const copy = copies.get(key);
  if (copy && Date.now() < copy.freshUntil) return copy.value as T | null;

  let reading = reads.get(key) as Promise<T | null> | undefined;
  // Someone is already asking: no need for this visitor to wait too.
  if (reading && copy) return copy.value as T | null;
  if (!reading) {
    reading = readAndKeep(key, read, timeoutMs, copy).finally(() => reads.delete(key));
    reads.set(key, reading);
  }
  if (!copy) return reading;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const oldCopy = new Promise<T | null>((resolve) => {
    timer = setTimeout(() => resolve(copy.value as T | null), WAIT_WITH_COPY_MS);
  });
  return Promise.race([reading, oldCopy]).finally(() => clearTimeout(timer));
}

async function readAndKeep<T>(
  key: string,
  read: (init: LookupInit) => Promise<T | null>,
  timeoutMs: number,
  copy: Copy | undefined,
): Promise<T | null> {
  try {
    const value = await read({ cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    keep(key, { value, freshUntil: Date.now() + FRESH_MS });
    return value;
  } catch (error) {
    if (!copy) throw error;
    copy.freshUntil = Date.now() + RETRY_MS;
    return copy.value as T | null;
  }
}

function keep(key: string, copy: Copy) {
  copies.delete(key);
  copies.set(key, copy);
  if (copies.size <= MAX_COPIES) return;
  // Made-up addresses go first, so they can't push out the copies of live hotels.
  const oldest = Array.from(copies.keys());
  copies.delete(oldest.find((other) => copies.get(other)!.value === null) ?? oldest[0]!);
}

/** For tests: forget every copy. */
export function forgetPublicLookups() {
  copies.clear();
  reads.clear();
}
