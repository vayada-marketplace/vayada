/**
 * VAY-2657: the owner connected the wrong Booking.com hotel or Airbnb account and removes the connection,
 * before it ever went live. Self-serve only ever deletes switched-off channels it created itself: this one, and
 * one that a lost create left behind (channexSelfServeConnect.ts).
 *
 * Channex is read right before the delete, and every one of these has to hold: the channel is the one on our
 * row, on this hotel's Channex property and no other, switched off, and has our own id in its title. A channel
 * made by hand in Channex is never deleted: the owner is sent to support. "Gone" is only what Channex itself
 * says about that one channel, never its absence from a list.
 */
import type { RequestContext } from "@vayada/backend-auth";
import type {
  ChannelManagerOta,
  SelfServeChannelResponse,
  SelfServeRemove,
  SelfServeRemoveRefusal,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

import {
  ChannexChannelError,
  type ChannexChannel,
  type ChannexSelfServeChannelClient,
} from "../integrations/channexSelfServeChannelClient.js";
import { readSelfServeChannel, type SelfServeAnswer } from "./channexSelfServeChannels.js";
import {
  auditSelfServe,
  channexUnavailable,
  createSelfServeLeases,
  endSelfServeChannel,
  isOurChannel,
  refuseSelfServe,
  selfServeUser,
} from "./channexSelfServeLease.js";

/** After a connect or a Retry whose create got no answer, how long Channex gets to show the channel. Not from
 * the last create: those go out again every minute. */
const SHOWS_WITHIN_MS = 2 * 60_000;

export function createChannexSelfServeRemove(
  dependencies: Readonly<{
    pool: Pick<pg.Pool, "connect" | "query">;
    channex: Pick<ChannexSelfServeChannelClient, "channels" | "channelExists" | "deleteChannel">;
  }>,
) {
  const { pool, channex } = dependencies;
  const { take, write } = createSelfServeLeases(pool);

  return async function remove(
    context: RequestContext,
    propertyId: string,
    ota: ChannelManagerOta,
    confirmed: SelfServeRemove,
  ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
    const actor = { user: selfServeUser(context) };
    const no = (code: SelfServeRemoveRefusal) => refuseSelfServe(code);
    const current = await readSelfServeChannel(pool, propertyId, ota);
    if (current.phase === "not_connected") return no("not_connected");
    if (current.liveSince !== null || current.selling) return no("was_live");
    // The owner confirms exactly what is removed: this channel, this Booking.com hotel and this connection of
    // it, not one made since in another tab.
    const connectedAt = Date.parse(confirmed.connectedAt);
    if (
      confirmed.ota !== ota ||
      confirmed.otaPropertyId !== current.otaPropertyId ||
      connectedAt !== Date.parse(current.connectedAt!)
    )
      return no("confirmation_required");
    const lease = await take(
      propertyId,
      ota,
      (row) =>
        row.liveSince === null &&
        !row.selling &&
        row.otaPropertyId === confirmed.otaPropertyId &&
        row.createdAt.getTime() === connectedAt &&
        // Also when its go-live check stopped with a problem (the channel gone from Channex, or not ours there):
        // Retry would stop the same way, and the matches can't be changed while it's `checking`.
        (["connecting", "matching", "ready_to_go_live"].includes(row.phase) ||
          (row.phase === "checking" && row.problem !== null)),
      new Date(),
    );
    if (!lease) return no("channel_busy");
    const { row, scope } = lease;
    const release = async <T>(answer: T) => {
      await write(lease, async () => undefined);
      return answer;
    };
    const refuse = async (code: SelfServeRemoveRefusal, reason: string) => {
      await write(lease, (client) =>
        auditSelfServe(client, propertyId, actor, "channel_remove_refused", { ota, code, reason }),
      );
      return no(code);
    };
    if (!scope) return refuse("contact_support", "setup_not_ready");

    const inChannex = async () =>
      (await channex.channels(scope.externalPropertyId)).filter((channel) => channel.ota === ota);
    /** Why a channel isn't ours to delete; null when it is. */
    const foreign = async (channel: ChannexChannel) => {
      if (channel.active) return "active";
      if (channel.shared) return "shared";
      if (ota === "booking_com" && channel.otaPropertyId !== row.otaPropertyId)
        return "other_hotel";
      return (await isOurChannel(pool, propertyId, channel)) ? null : "not_ours";
    };

    try {
      const there = await inChannex();
      // Without an id on the row: what a lost create may have made. A leftover for another hotel ID isn't this
      // connection's; the next connect clears it away.
      const made = there.filter(
        (candidate) => ota === "airbnb" || candidate.otaPropertyId === row.otaPropertyId,
      );
      const channel = row.channexChannelId
        ? there.find((candidate) => candidate.id === row.channexChannelId)
        : made[0];
      if (channel) {
        if (!row.channexChannelId && made.length > 1)
          return await refuse("contact_support", "several");
        const reason = await foreign(channel);
        if (reason) return await refuse("contact_support", reason);
        const noted = await write(
          lease,
          (client) =>
            auditSelfServe(client, propertyId, actor, "channel_remove_sent", {
              ota,
              channelId: channel.id,
              otaPropertyId: row.otaPropertyId,
            }),
          { keep: true },
        );
        if (!noted) return no("channel_busy");
        try {
          await channex.deleteChannel(channel.id);
        } catch (error) {
          if (!(error instanceof ChannexChannelError)) throw error;
          // Refused or no clear answer: what Channex has now decides.
          if (await channex.channelExists(channel.id)) {
            const left = (await inChannex()).find((candidate) => candidate.id === channel.id);
            return left?.active
              ? await refuse("contact_support", "active")
              : await release(channexUnavailable());
          }
        }
      } else if (row.channexChannelId) {
        // Not among the hotel's channels: gone only when Channex doesn't have it at all.
        if (await channex.channelExists(row.channexChannelId))
          return await refuse("contact_support", "not_on_this_hotel");
      } else if (
        lease.createSentAt &&
        Date.now() - row.phaseStartedAt.getTime() < SHOWS_WITHIN_MS
      ) {
        // A create went out without an answer: our channel may show up in a moment. Nothing to delete yet.
        return await release(channexUnavailable());
      }
      const removed = await write(lease, async (client) => {
        const keys = [propertyId, ota];
        for (const table of ["go_live_checks", "channel_rooms", "channels"])
          await client.query(
            `DELETE FROM pms.channex_self_serve_${table} WHERE property_id = $1::uuid AND ota = $2`,
            keys,
          );
        // An Airbnb link still open doesn't bring the removed account back.
        if (ota === "airbnb")
          await client.query(
            `UPDATE pms.channex_self_serve_airbnb_sign_ins SET failure_code = 'removed'
              WHERE property_id = $1::uuid AND completed_at IS NULL AND failure_code IS NULL`,
            [propertyId],
          );
        await endSelfServeChannel(client, propertyId, ota, "removed");
        await auditSelfServe(client, propertyId, actor, "channel_removed", {
          ota,
          channelId: channel?.id ?? row.channexChannelId,
          otaPropertyId: row.otaPropertyId,
        });
      });
      if (!removed) return no("channel_busy");
    } catch (error) {
      if (!(error instanceof ChannexChannelError)) throw error;
      return release(channexUnavailable());
    }
    return { status: 200, body: { channel: await readSelfServeChannel(pool, propertyId, ota) } };
  };
}
