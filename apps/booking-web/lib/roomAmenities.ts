import { useCallback } from "react";
import { useTranslations } from "next-intl";
import type { RoomAmenityKey } from "@vayada/locale-constants";

/** A room's amenity (VAY-2683): one of ours has a `key`, the hotel's own only the text it typed. */
export type RoomAmenity = { name: string; key?: RoomAmenityKey };

/** An amenity in the page's language; the hotel's own as typed. */
export function useAmenityName(): (amenity: RoomAmenity) => string {
  const t = useTranslations("amenities");
  return useCallback(({ name, key }) => (key ? t(key) : name), [t]);
}
