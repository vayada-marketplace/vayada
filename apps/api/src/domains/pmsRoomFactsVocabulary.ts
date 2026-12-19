import type { RoomFactsVocabularyValidationPort } from "@vayada/domain-pms";

/** The room categories a room type may have (VAY-2727: also the AI's list). */
export const PMS_ROOM_CATEGORY_KEYS = [
  "standard",
  "deluxe",
  "superior",
  "suite",
  "villa",
  "bungalow",
  "studio",
  "penthouse",
] as const;
/** The bed types a room type's beds may be (VAY-2727: also the AI's list). */
export const PMS_ROOM_BED_TYPE_KEYS = [
  "king",
  "queen",
  "double",
  "twin",
  "single",
  "bunk_bed",
  "sofa_bed",
] as const;
const ROOM_CATEGORIES = new Set<string>(PMS_ROOM_CATEGORY_KEYS);
const BED_TYPES = new Set<string>(PMS_ROOM_BED_TYPE_KEYS);

export function createPmsRoomFactsVocabularyValidationPort(): RoomFactsVocabularyValidationPort {
  return Object.freeze({
    async validateRoomFactsVocabulary({ category, bedTypeKeys }) {
      const unsupportedCategoryKeys = category && !ROOM_CATEGORIES.has(category) ? [category] : [];
      const unsupportedBedTypeKeys = [...new Set(bedTypeKeys.filter((key) => !BED_TYPES.has(key)))];
      return unsupportedCategoryKeys.length === 0 && unsupportedBedTypeKeys.length === 0
        ? { ok: true as const }
        : {
            ok: false as const,
            error: {
              code: "unsupported_room_fact_keys" as const,
              unsupportedCategoryKeys,
              unsupportedBedTypeKeys,
            },
          };
    },
  });
}
