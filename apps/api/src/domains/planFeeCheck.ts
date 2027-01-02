import type { Pool } from "pg";

import { onlineCardReadySql } from "./financeOnlineCardReadySql.js";
import {
  createMonitoringAlert,
  createMonitoringAlertStore,
  type MonitoredResult,
  type MonitoringAlertStore,
} from "./monitoringAlert.js";
import { TEST_HOTEL_IDS } from "./pricingPublicationFreshness.js";

/**
 * VAY-2748: a hotel's card payments lose the plan fee (5%) whenever its stored plan is Commission, and a
 * hotel that agreed on Fixed Fee with Vayada can still have Commission stored (chosen at setup). Nothing in
 * the data tells those apart, so a person is told: one email when a hotel that can take cards is on a plan
 * that charges the fee, and one when it no longer is. Test hotels are left out.
 */
export type PlanFeeHotel = Readonly<{
  propertyId: string;
  name: string;
  provider: "stripe" | "vayada";
  chargesPlanFee: boolean;
}>;

// Same rule as lockFinancePricingAcceptanceTerms: a live Fixed Fee subscription means no plan fee.
const HOTELS_SQL = `SELECT property.id::text AS "propertyId", property.display_name AS name,
         readiness.provider,
         EXISTS (SELECT 1 FROM finance.billing_entitlements plan
           WHERE plan.property_id = property.id AND plan.product = 'booking'
             AND plan.entitlement_key = 'direct-booking-finance' AND plan.plan_key = 'commission'
             AND plan.billing_status IN ('trialing', 'active')
             AND COALESCE(plan.provider_subscription_status, '') NOT IN ('trialing', 'active')
         ) AS "chargesPlanFee"
    FROM hotel_catalog.properties property
    JOIN finance.online_card_readiness_by_provider readiness ON readiness.property_id = property.id
    JOIN finance.payment_settings settings ON settings.property_id = property.id
   WHERE ${onlineCardReadySql("readiness", "settings")}
     AND NOT (property.id::text = ANY($1::text[]))
   ORDER BY property.display_name, property.id`;

export async function readPlanFeeHotels(pool: Pick<Pool, "query">): Promise<PlanFeeHotel[]> {
  return (await pool.query<PlanFeeHotel>(HOTELS_SQL, [[...TEST_HOTEL_IDS]])).rows;
}

export const createPlanFeeAlertStore = (pool: Pick<Pool, "query">): MonitoringAlertStore =>
  createMonitoringAlertStore(pool, { check: "plan_fee_check", resourceType: "plan_fee" });

export function createPlanFeeAlert(options: {
  to: string;
  delivery: Parameters<typeof createMonitoringAlert>[0]["delivery"];
  store: MonitoringAlertStore;
  now?: () => Date;
}) {
  type Result = MonitoredResult & { hotel: PlanFeeHotel };
  const alert = createMonitoringAlert<Result>({
    ...options,
    check: "plan_fee_check",
    breakAfter: 1,
    outOf: 1,
    fixAfter: 1,
    render({ broken, fixed }) {
      const line = ({ hotel }: Result) => `- ${hotel.name} (${hotel.propertyId})`;
      return {
        subject:
          broken.length > 0
            ? `Vayada: check the plan of ${broken.length} hotel(s), card payments are charged the 5% plan fee`
            : `Vayada: ${fixed.length} hotel(s) no longer charged the 5% plan fee`,
        text: [
          ...(broken.length > 0
            ? [
                "These hotels can take cards and have the Commission plan stored. Vayada keeps 5% of every",
                "guest card payment:",
                ...broken.map(
                  (result) =>
                    line(result) +
                    (result.hotel.provider === "vayada"
                      ? ": vayada Payment, so its own fee comes on top"
                      : ""),
                ),
                "",
                "Is that the agreed plan? If a hotel agreed on Fixed Fee, switch it in PMS Billing now and",
                "give back any fee already taken.",
                "",
              ]
            : []),
          ...(fixed.length > 0
            ? ["No longer charged the 5% plan fee:", ...fixed.map(line), ""]
            : []),
          "Each hotel is reported once, and again only if its plan changes (VAY-2748).",
        ].join("\n"),
      };
    },
  });
  return (hotels: readonly PlanFeeHotel[]) =>
    alert(
      hotels.map((hotel) => ({
        key: hotel.propertyId,
        name: hotel.name,
        ok: !hotel.chargesPlanFee,
        hotel,
      })),
    );
}
