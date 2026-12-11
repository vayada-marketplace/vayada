// Amounts as vayada's reads give them (VAY-2663): plain decimals in currency units ("120.50") with
// an ISO currency, compared exactly (never as floating point).

/** An amount as vayada reads it: a plain decimal in currency units and the ISO currency. */
export type AiMoney = Readonly<{ amountDecimal: string; currency: string }>;

const DECIMAL = /^-?\d{1,15}(?:\.\d{1,6})?$/;

/** "120.5" and "120.50" alike: no sign for zero, no leading or trailing zeros. */
function canonical(amount: string): string | null {
  if (!DECIMAL.test(amount)) return null;
  const negative = amount.startsWith("-");
  const [whole, fraction = ""] = (negative ? amount.slice(1) : amount).split(".");
  const units = whole!.replace(/^0+(?=\d)/, "");
  const cents = fraction.replace(/0+$/, "");
  const text = cents ? `${units}.${cents}` : units;
  return negative && text !== "0" ? `-${text}` : text;
}

/** "120.00 EUR", as an AI app reads and names it. */
export function formatMoney(money: AiMoney): string {
  return `${money.amountDecimal} ${money.currency}`;
}

/** An AI app's "120.00 EUR", or null when it names no amount in this form. */
export function parseMoney(text: unknown): AiMoney | null {
  if (typeof text !== "string") return null;
  const match = /^\s*(-?\d{1,15}(?:\.\d{1,6})?)\s+([A-Za-z]{3})\s*$/.exec(text);
  if (!match) return null;
  return { amountDecimal: match[1]!, currency: match[2]!.toUpperCase() };
}

/** The same amount in the same currency, however many decimals each writes. */
export function sameMoney(left: AiMoney, right: AiMoney): boolean {
  const a = canonical(left.amountDecimal);
  return a !== null && a === canonical(right.amountDecimal) && left.currency === right.currency;
}

/** The amount without its sign, canonical; null for anything that isn't a plain decimal. */
export function absoluteAmount(amount: string): string | null {
  return canonical(amount)?.replace(/^-/, "") ?? null;
}

/** Compares two non-negative plain decimals. */
export function compareAmounts(left: string, right: string): number {
  const a = canonical(left);
  const b = canonical(right);
  if (a === null || b === null || a.startsWith("-") || b.startsWith("-")) {
    throw new TypeError("compareAmounts takes non-negative plain decimals");
  }
  const [lw, lf = ""] = a.split(".");
  const [rw, rf = ""] = b.split(".");
  if (lw!.length !== rw!.length) return lw!.length < rw!.length ? -1 : 1;
  if (lw !== rw) return lw! < rw! ? -1 : 1;
  const width = Math.max(lf.length, rf.length);
  const x = lf.padEnd(width, "0");
  const y = rf.padEnd(width, "0");
  return x === y ? 0 : x < y ? -1 : 1;
}

/** Minor units ("12050", 2) as a plain decimal ("120.50"). */
export function minorToDecimal(minor: string, scale: number): string | null {
  if (!/^-?\d{1,18}$/.test(minor) || !Number.isInteger(scale) || scale < 0 || scale > 6)
    return null;
  const negative = minor.startsWith("-");
  const digits = (negative ? minor.slice(1) : minor).padStart(scale + 1, "0");
  const text = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return negative ? `-${text}` : text;
}

/** after - before, exact, as a plain decimal; null for anything that isn't one. */
export function decimalDifference(after: string, before: string): string | null {
  if (!DECIMAL.test(after) || !DECIMAL.test(before)) return null;
  const scaleOf = (value: string) => (value.split(".")[1] ?? "").length;
  const scale = Math.max(scaleOf(after), scaleOf(before));
  const minor = (value: string) => {
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
    const units = BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
    return negative ? -units : units;
  };
  return minorToDecimal((minor(after) - minor(before)).toString(), scale);
}
