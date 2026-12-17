import type { ChannelSettingUpOffer, ChannelSoldOffer } from "@vayada/domain-pms-channex";
import type pg from "pg";

/**
 * VAY-2694: the hotel's offers on sale on Booking.com or Airbnb, with what their rates in Channex are made for.
 * Stored state only, Channex isn't asked: which of the two sites it is, only Channex knows.
 *
 * An offer is on sale when its rate on the hotel's current connection is open for sale and its room type still
 * is too. A self-serve hotel's rates are open from its set-up on, before any channel sells, so there a channel
 * that's switched on has to carry it: `applied` is what Channex has of the hotel's matches.
 */
export async function listChannelSoldOffers(
  db: Pick<pg.Pool, "query">,
  propertyId: string,
): Promise<ChannelSoldOffer[]> {
  const { rows } = await db.query<ChannelSoldOffer>(
    `SELECT target.room_type_id::text AS "roomTypeId", target.offer_id AS "offerId",
            version.configuration ->> 'meal_type' AS meals,
            version.configuration ->> 'currency' AS currency,
            (SELECT max((option ->> 'occupancy')::int)
               FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(version.configuration -> 'options') = 'array'
                      THEN version.configuration -> 'options' ELSE '[]'::jsonb END) option
              WHERE jsonb_typeof(option -> 'occupancy') = 'number') AS "maxAdults"
       FROM pms.channex_offer_targets target
       JOIN pms.channel_connections connection
         ON connection.id = target.connection_id AND connection.property_id = target.property_id
        AND connection.provider = 'channex' AND connection.connection_status IN ('connected', 'degraded')
       JOIN pms.channex_offer_target_versions version
         ON version.target_id = target.id AND version.version = target.active_version
        AND version.binding_generation = connection.binding_generation
        AND version.external_property_id = connection.external_property_id
       JOIN pms.room_types room
         ON room.id = target.room_type_id AND room.property_id = target.property_id AND room.active
      WHERE target.property_id = $1::uuid AND target.sales_state = 'open'
        AND NOT EXISTS (SELECT 1 FROM pms.room_type_closures closure
          WHERE closure.property_id = room.property_id AND closure.room_type_id = room.id)
        AND (NOT EXISTS (SELECT 1 FROM pms.channex_self_serve_setups setup
               WHERE setup.property_id = target.property_id)
          OR EXISTS (SELECT 1 FROM pms.channex_self_serve_channels channel
               WHERE channel.property_id = target.property_id AND channel.selling
                 AND (channel.applied IS NULL OR jsonb_path_exists(channel.applied,
                   '$.rooms[*].rates[*] ? (@.offerId == $id)', jsonb_build_object('id', target.id::text)))))
      ORDER BY target.room_type_id, target.offer_id`,
    [propertyId],
  );
  return rows;
}

/**
 * VAY-2709: the hotel's offers whose rate is still being set up in Channex on its current connection: made or being
 * made, never on sale yet, also on a connection still being set up (the sync retires there too). Removing one, or
 * changing its meals, guests or currency, retires that set-up (VAY-2699).
 */
export async function listChannelSettingUpOffers(
  db: Pick<pg.Pool, "query">,
  propertyId: string,
): Promise<ChannelSettingUpOffer[]> {
  const { rows } = await db.query<ChannelSettingUpOffer>(
    `SELECT target.room_type_id::text AS "roomTypeId", target.offer_id AS "offerId"
       FROM pms.channex_offer_targets target
       JOIN pms.channel_connections connection
         ON connection.id = target.connection_id AND connection.property_id = target.property_id
        AND connection.provider = 'channex' AND connection.connection_status IN ('connected', 'degraded', 'setup_incomplete')
      WHERE target.property_id = $1::uuid AND target.active_version IS NULL
        AND EXISTS (SELECT 1 FROM pms.channex_offer_target_intents intent
          WHERE intent.target_id = target.id AND intent.status = 'pending')
      ORDER BY target.room_type_id, target.offer_id`,
    [propertyId],
  );
  return rows;
}
