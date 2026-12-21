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
const RETRY_MS = 10_000;
/** With a copy at hand nobody waits long for a slow API. */
const TIMEOUT_WITH_COPY_MS = 3_000;
const TIMEOUT_MS = 10_000;
const MAX_COPIES = 1_000;

type Copy = { value: unknown; freshUntil: number };
const copies = new Map<string, Copy>();
const reads = new Map<string, Promise<unknown>>();

/**
 * `read` resolves to the value, or to null when the API itself says there is none; it throws when
 * it can't tell. So does this, when there is no copy either.
 */
export async function publicLookup<T>(
  key: string,
  read: (init: { cache: "no-store"; signal: AbortSignal }) => Promise<T | null>,
): Promise<T | null> {
  const copy = copies.get(key);
  if (copy && Date.now() < copy.freshUntil) return copy.value as T | null;

  let reading = reads.get(key) as Promise<T | null> | undefined;
  if (!reading) {
    reading = readAndKeep(key, read, copy).finally(() => reads.delete(key));
    reads.set(key, reading);
  }
  return reading;
}

async function readAndKeep<T>(
  key: string,
  read: (init: { cache: "no-store"; signal: AbortSignal }) => Promise<T | null>,
  copy: Copy | undefined,
): Promise<T | null> {
  try {
    const value = await read({
      cache: "no-store",
      signal: AbortSignal.timeout(copy ? TIMEOUT_WITH_COPY_MS : TIMEOUT_MS),
    });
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
