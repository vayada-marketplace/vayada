import {
  parsePmsRoomAmenityKey,
  type PmsRoomAmenityKey,
  type RoomAmenityVocabularyValidationPort,
} from "@vayada/domain-pms";
import {
  isRoomAmenityKey,
  ROOM_AMENITY_NAMES,
  type RoomAmenityKey,
} from "@vayada/locale-constants";

/**
 * PMS-owned V1 room choices, which guests see with the labels and order below. A room can
 * also hold the host's own amenities, saved as typed (VAY-2490).
 */
export const PMS_ROOM_AMENITY_KEYS_V1: readonly PmsRoomAmenityKey[] = Object.freeze(
  Object.keys(ROOM_AMENITY_NAMES).map((key) => {
    const parsed = parsePmsRoomAmenityKey(key);
    if (!parsed) throw new Error(`Invalid PMS room amenity key: ${key}`);
    return parsed;
  }),
);

const PMS_ROOM_AMENITY_PUBLIC_PRIORITY_V1 = [
  "wifi",
  "air_conditioning",
  "flat_screen_tv",
  "balcony",
  "kitchen",
  "non_smoking",
  "heating",
  "blackout_curtains",
  "bathrobe",
  "slippers",
  "extra_pillows",
  "wardrobe",
  "clothes_rack",
  "bathtub",
  "shower",
  "hairdryer",
  "free_toiletries",
  "towels",
  "minibar",
  "refrigerator",
  "microwave",
  "electric_kettle",
  "kitchenware",
  "work_desk",
  "laptop_friendly_workspace",
] as const satisfies readonly RoomAmenityKey[];

const PMS_ROOM_AMENITY_PUBLIC_ORDER_V1: readonly RoomAmenityKey[] = Object.freeze([
  ...new Set([
    ...PMS_ROOM_AMENITY_PUBLIC_PRIORITY_V1,
    ...(Object.keys(ROOM_AMENITY_NAMES) as RoomAmenityKey[]),
  ]),
]);

/** An amenity as guests read it; `key` names our own ones, for the booking page's languages (VAY-2683). */
export type PublicRoomAmenity = { label: string; key: RoomAmenityKey | null };

/** Vocabulary amenities in guest order, then the host's own as typed. A label shown once is not
 * repeated in another case ("Wi-Fi" and "wi-fi"). */
export function toPublicPmsRoomAmenitiesV1(amenities: readonly string[]): PublicRoomAmenity[] {
  const chosen = new Set(amenities);
  const shown = new Set<string>();
  return [
    ...PMS_ROOM_AMENITY_PUBLIC_ORDER_V1.filter((key) => chosen.has(key)).map((key) => ({
      label: ROOM_AMENITY_NAMES[key],
      key,
    })),
    ...[...chosen]
      .filter((amenity) => !isRoomAmenityKey(amenity))
      .map((label) => ({ label, key: null })),
  ].filter(({ label }) => {
    const folded = label.toLocaleLowerCase("en");
    if (shown.has(folded)) return false;
    shown.add(folded);
    return true;
  });
}

/**
 * Accepts every amenity the room contract parses: a V1 key or the host's own amenity as typed
 * (VAY-2490). The confirm command and the room publication read share this port, so a saved
 * room always reads back.
 */
export function createPmsRoomAmenityVocabularyValidationPort(): RoomAmenityVocabularyValidationPort {
  return Object.freeze({
    async validateRoomAmenities(amenities) {
      const unsupportedAmenityKeys = Object.freeze(
        [...new Set(amenities.filter((amenity) => !parsePmsRoomAmenityKey(amenity)))].sort(),
      );
      return unsupportedAmenityKeys.length === 0
        ? Object.freeze({ ok: true as const })
        : Object.freeze({
            ok: false as const,
            error: Object.freeze({
              code: "unsupported_room_amenity_keys" as const,
              unsupportedAmenityKeys,
            }),
          });
    },
  });
}
