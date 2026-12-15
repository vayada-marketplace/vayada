"use client";

import ConfirmDialog from "@/components/ConfirmDialog";
import { useTranslation } from "@/lib/i18n";

import type { ClosingOffer } from "./channelClosing";

/** An offer a save closes, with its name when it has to be told from others that stay open. */
export type NamedClosingOffer = ClosingOffer & Readonly<{ name: string | null }>;

/** Asks before a save that closes offers on Booking.com and Airbnb (VAY-2694). `known` false: whether they are on
 * sale there couldn't be read. */
export function ChannelClosingDialog({
  offers,
  known,
  onSave,
  onCancel,
}: {
  offers: readonly NamedClosingOffer[];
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
  const named = (some: readonly NamedClosingOffer[], text: string) => {
    const names = some.flatMap((offer) => offer.name ?? []);
    return names.length ? `${list(names)}: ${text}` : text;
  };
  const changed = (["meals", "guests", "currency"] as const).filter((reason) =>
    closed.some((offer) => offer.reasons.includes(reason)),
  );
  const unknown = known ? "" : "Unknown";
  const title = !known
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
      ].join(" ")}
      confirmLabel={t("pricing.closing.save")}
      cancelLabel={t("common.cancel")}
      variant="danger"
      onConfirm={onSave}
      onCancel={onCancel}
    />
  );
}
