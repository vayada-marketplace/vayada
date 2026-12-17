"use client";

import ConfirmDialog from "@/components/ConfirmDialog";
import { useTranslation } from "@/lib/i18n";

import type { ClosingOffer, SettingUpOffer } from "./channelClosing";

/** An offer a save closes, with its name when it has to be told from others that stay open. */
export type NamedClosingOffer = ClosingOffer & Readonly<{ name: string | null }>;
/** VAY-2709: the same for an offer still being set up there. */
export type NamedSettingUpOffer = SettingUpOffer & Readonly<{ name: string | null }>;

/** Asks before a save that closes offers on Booking.com and Airbnb (VAY-2694). `known` false: whether they are on
 * sale there couldn't be read. VAY-2709: or that throws away the set-up of offers still being set up there
 * (`settingUp`), in the same dialog. */
export function ChannelClosingDialog({
  offers,
  settingUp = [],
  known,
  onSave,
  onCancel,
}: {
  offers: readonly NamedClosingOffer[];
  settingUp?: readonly NamedSettingUpOffer[];
  known: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t, locale } = useTranslation();
  const list = (items: readonly string[]) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(items);
  const removed = offers.filter((offer) => offer.reasons.includes("removed"));
  const closed = offers.filter((offer) => !offer.reasons.includes("removed"));
  const count = (some: readonly unknown[]) => (some.length === 1 ? "one" : "other");
  const named = (some: readonly (NamedClosingOffer | NamedSettingUpOffer)[], text: string) => {
    const names = some.flatMap((offer) => offer.name ?? []);
    return names.length ? `${list(names)}: ${text}` : text;
  };
  const changed = (["meals", "guests", "currency"] as const).filter((reason) =>
    closed.some((offer) => offer.reasons.includes(reason)),
  );
  const unknown = known ? "" : "Unknown";
  const stopped = settingUp.filter((offer) => offer.reasons.includes("removed"));
  const restarted = settingUp.filter((offer) => !offer.reasons.includes("removed"));
  const restartedWhat = (["meals", "guests", "currency"] as const).filter((reason) =>
    restarted.some((offer) => offer.reasons.includes(reason)),
  );
  const title = !offers.length
    ? restarted.length
      ? t(`pricing.settingUp.titleChanged.${count(restarted)}`)
      : t(`pricing.settingUp.titleRemoved.${count(stopped)}`)
    : !known
      ? t("pricing.closing.titleUnknown")
      : closed.length
        ? t(`pricing.closing.title.${count(closed)}`)
        : t(`pricing.closing.titleRemoved.${count(removed)}`);
  return (
    <ConfirmDialog
      title={title}
      message={[
        ...(closed.length
          ? [
              named(closed, t(`pricing.closing.body${unknown}.${count(closed)}`)),
              t("pricing.closing.alerted"),
              t(`pricing.closing.back.${count(closed)}`, {
                what: list(changed.map((reason) => t(`pricing.closing.what.${reason}`))),
              }),
            ]
          : []),
        ...(removed.length
          ? [named(removed, t(`pricing.closing.removed${unknown}.${count(removed)}`))]
          : []),
        ...(stopped.length
          ? [named(stopped, t(`pricing.settingUp.removed.${count(stopped)}`))]
          : []),
        ...(restarted.length
          ? [
              named(
                restarted,
                t(`pricing.settingUp.changed.${count(restarted)}`, {
                  what: list(restartedWhat.map((reason) => t(`pricing.settingUp.what.${reason}`))),
                }),
              ),
            ]
          : []),
      ].join(" ")}
      confirmLabel={t("pricing.closing.save")}
      cancelLabel={t("common.cancel")}
      variant="danger"
      onConfirm={onSave}
      onCancel={onCancel}
    />
  );
}
