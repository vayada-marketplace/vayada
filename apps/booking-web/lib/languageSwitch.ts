/** What Stripe adds to the address a card check returns to: that one return's, never repeated. */
const ONE_TIME_PARAMS = [
  "payment_intent",
  "payment_intent_client_secret",
  "setup_intent",
  "setup_intent_client_secret",
  "redirect_status",
  "redirect_pm_type",
  "source_redirect_slug",
];

/**
 * The query a language switch keeps (VAY-2677), with its "?" ("" when none): the stay, the chosen
 * rooms and step, or the booking a confirmation link names. Without it a guest lost their dates,
 * and on a confirmation got "page not found". One-time parameters stay behind.
 */
export function languageSwitchQuery(search: string): string {
  const params = new URLSearchParams(search);
  for (const name of ONE_TIME_PARAMS) params.delete(name);
  const query = params.toString();
  return query && `?${query}`;
}
