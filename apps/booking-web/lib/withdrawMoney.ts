/**
 * What withdrawing a request does to the guest's money, for the withdraw window's last line
 * (VAY-2164): a card hold is released, or nothing was charged. Money already paid (a bank transfer
 * that arrived) gets no line: such a request can't be withdrawn online, and the window then says why.
 */
export function withdrawMoney(booking: {
  paymentMethod?: string | null;
  paymentStatus?: string | null;
}): "hold" | "nothing" | null {
  const status = booking.paymentStatus ?? null;
  if (status === "authorized") return "hold";
  // An API that doesn't send the status: a card request is held, as the confirmation page says.
  if (status === null) return booking.paymentMethod === "card" ? "hold" : "nothing";
  return status === "unpaid" || status === "pending" ? "nothing" : null;
}
