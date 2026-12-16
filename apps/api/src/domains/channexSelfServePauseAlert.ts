/**
 * VAY-2712: emails the ops recipient (the pricing alert's) when a self-serve pause stops with a problem. The owner
 * can't stop Booking.com's sales from the screen then, so someone has to. One email per stopped pause: its key is the
 * pause's start (the press or the owner's Retry), so a send tried again isn't delivered twice.
 */
import type { ChannelManagerOta, SelfServeChannelProblem } from "@vayada/domain-pms-channex";

import type { BookingEmailDelivery } from "../jobs/bookingEmailDelivery.js";

export type SelfServePauseStopped = Readonly<{
  propertyId: string;
  ota: ChannelManagerOta;
  /** Booking.com's hotel ID; null when the channel has none any more. */
  hotelId: string | null;
  problem: SelfServeChannelProblem;
  /** The step's reason code: Channex's own code, or ours (`channel_gone`, `channel_not_ours`, …). */
  reason: string;
  /** When this pause started: pressed, or retried by the owner. */
  startedAt: Date;
}>;

export function createSelfServePauseStoppedAlert(options: {
  to: string;
  delivery: Pick<BookingEmailDelivery, "send">;
  now?: () => Date;
}) {
  return async (stopped: SelfServePauseStopped): Promise<void> => {
    const at = (options.now?.() ?? new Date()).toISOString().slice(0, 16).replace("T", " ");
    const channel = stopped.ota === "booking_com" ? "Booking.com" : "Airbnb";
    const text = [
      `At ${at} UTC, a self-serve pause of a ${channel} channel stopped before Channex showed "no sales".`,
      `${channel} may keep selling this hotel's rooms. The owner can't stop it from the Channel manager page while this lasts.`,
      "",
      `Property id: ${stopped.propertyId}`,
      ...(stopped.hotelId ? [`${channel} hotel ID: ${stopped.hotelId}`] : []),
      `Problem: ${stopped.problem}`,
      `Reason: ${stopped.reason}`,
      "",
      "The owner sees the problem on the Channel manager page and can press Retry. Until a pause holds, close the",
      `hotel's sales another way: in Channex, or in the ${channel} extranet.`,
      'Details are in the next-api log line "Self-serve pause stopped".',
    ].join("\n");
    await options.delivery.send({
      to: options.to,
      subject: `Vayada: a ${channel} pause stopped, the hotel may keep selling`,
      text,
      idempotencyKey: `self-serve-pause-stopped:${stopped.propertyId}:${stopped.ota}:${stopped.startedAt.toISOString()}`,
      // VAY-2293: the Resend webhook acknowledges platform events instead of retrying them.
      emailProduct: "platform",
    });
  };
}
