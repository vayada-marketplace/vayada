/**
 * VAY-2659: which hotel an Airbnb sign-in belongs to. Airbnb sends the owner back to
 * /channel-manager/airbnb-return/:attemptId, which doesn't name the hotel; the hotel chosen in the PMS is
 * shared by every tab and may have changed in the meantime. Kept in this browser only; a missing or
 * unreadable entry falls back to the chosen hotel.
 */
const KEY = "pms_airbnb_sign_ins";

type SignIns = Record<string, { propertyId: string; expiresAt: string }>;

function read(): SignIns {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored)
      ? (stored as SignIns)
      : {};
  } catch {
    return {};
  }
}

function write(signIns: SignIns) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(signIns));
  } catch {
    /* storage blocked or full: the return page falls back to the chosen hotel */
  }
}

export function rememberAirbnbSignIn(attemptId: string, propertyId: string, expiresAt: string) {
  const now = Date.now();
  const kept = Object.fromEntries(
    Object.entries(read()).filter(([, signIn]) => Date.parse(signIn?.expiresAt) > now),
  );
  write({ ...kept, [attemptId]: { propertyId, expiresAt } });
}

export function airbnbSignInProperty(attemptId: string): string | null {
  const propertyId = read()[attemptId]?.propertyId;
  return typeof propertyId === "string" && propertyId ? propertyId : null;
}

export function forgetAirbnbSignIn(attemptId: string) {
  const signIns = read();
  if (!(attemptId in signIns)) return;
  delete signIns[attemptId];
  write(signIns);
}
