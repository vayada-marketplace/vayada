"use client";

import { useCallback, useEffect, useState } from "react";
import { authService } from "@/services/auth";
import { settingsService, type HotelSummary, type SuperAdminHotel } from "@/services/settings";
import { SELECTED_HOTEL_CHANGED_EVENT } from "@/services/api/bookingHotelScope";

export type SwitcherHotel = HotelSummary | SuperAdminHotel;
/** VAY-2162: whether the header's list of properties came back, so a failure isn't "No properties". */
export type SwitcherLoad = "loading" | "loaded" | "failed";

export function storeSelectedHotelId(hotelId: string): void {
  localStorage.setItem("selectedHotelId", hotelId);
  window.dispatchEvent(new Event(SELECTED_HOTEL_CHANGED_EVENT));
}

export function storeSelectedSharedPropertyId(propertyId: string | undefined): void {
  if (propertyId) localStorage.setItem("selectedSharedPropertyId", propertyId);
}

/** What the switcher shows: the property, or why there is none. */
export function propertySwitcherLabel(
  selectedName: string | undefined,
  load: SwitcherLoad,
  t: (key: string) => string,
): string {
  if (selectedName) return selectedName;
  if (load === "failed") return t("layout.header.propertiesUnavailable");
  return load === "loaded" ? t("layout.header.noProperties") : "";
}

/**
 * The header's properties and the one selected (the saved one, else the first). `reload` asks
 * again after a failure.
 */
export function usePropertySwitcherHotels() {
  const [hotels, setHotels] = useState<SwitcherHotel[]>([]);
  const [selectedHotel, setSelectedHotel] = useState<SwitcherHotel | null>(null);
  const [load, setLoad] = useState<SwitcherLoad>("loading");

  const reload = useCallback(() => {
    setLoad("loading");
    const fetchHotels = authService.isSuperAdmin()
      ? settingsService.listAllHotels()
      : settingsService.listHotels();
    fetchHotels
      .then((list) => {
        setHotels(list);
        if (list.length > 0) {
          const savedId = localStorage.getItem("selectedHotelId");
          const savedPropertyId = localStorage.getItem("selectedSharedPropertyId");
          const saved = list.find(
            (hotel) => hotel.id === savedId || hotel.propertyId === savedPropertyId,
          );
          const selected = saved || list[0];
          setSelectedHotel(selected);
          storeSelectedSharedPropertyId(selected.propertyId);
          storeSelectedHotelId(selected.id);
        }
        setLoad("loaded");
      })
      .catch(() => setLoad("failed"));
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return { hotels, setHotels, selectedHotel, load, reload };
}
