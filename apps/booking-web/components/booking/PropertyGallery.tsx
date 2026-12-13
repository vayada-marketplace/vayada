"use client";

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PhotoIcon,
  Squares2X2Icon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
// Ready photo sizes when the booking API names them, else next/image as before (VAY-2666).
import Image from "@/components/ReadyImage";
import { useTranslations } from "next-intl";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type PropertyGalleryProps = {
  hotelName: string;
  images: string[];
  /** VAY-2459: an agency's gallery, its stays' photos one stay after another, each named. */
  groups?: { name: string; images: string[] }[];
  /** Phone nav: the grid icon alone, like the Contact button there, with a 44px tap area. */
  compact?: boolean;
  /** On the page rather than the hero (VAY-2461, a stay's box): an outlined pill. */
  outline?: boolean;
  /** The button's name when the page has another gallery, such as "…: <stay>". */
  label?: string;
};

const MAX_PROPERTY_GALLERY_PHOTOS = 10;
const GROUP_PHOTOS = 6;

const unique = (images: string[], most: number) =>
  Array.from(new Set(images.filter(Boolean))).slice(0, most);

export default function PropertyGallery({
  hotelName,
  images,
  groups,
  compact = false,
  outline = false,
  label,
}: PropertyGalleryProps) {
  const t = useTranslations("home.gallery");
  // Each photo with the stay it shows and its number there.
  const photos = groups
    ? groups.flatMap((group) =>
        unique(group.images, GROUP_PHOTOS).map((url, i) => ({
          url,
          name: group.name,
          number: i + 1,
        })),
      )
    : unique(images, MAX_PROPERTY_GALLERY_PHOTOS).map((url, i) => ({
        url,
        name: hotelName,
        number: i + 1,
      }));
  const galleryImages = photos.map((photo) => photo.url);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(() => new Set());
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const touchStartX = useRef<number | null>(null);
  const hasMultipleImages = galleryImages.length > 1;

  const close = useCallback(() => setOpen(false), []);
  const previous = useCallback(() => {
    if (!hasMultipleImages) return;
    setIndex((current) => (current - 1 + galleryImages.length) % galleryImages.length);
  }, [galleryImages.length, hasMultipleImages]);
  const next = useCallback(() => {
    if (!hasMultipleImages) return;
    setIndex((current) => (current + 1) % galleryImages.length);
  }, [galleryImages.length, hasMultipleImages]);

  useEffect(() => {
    if (index >= galleryImages.length) setIndex(0);
  }, [galleryImages.length, index]);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      } else if (event.key === "ArrowLeft") {
        previous();
      } else if (event.key === "ArrowRight") {
        next();
      } else if (event.key === "Tab") {
        trapDialogFocus(event, dialogRef.current);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = originalOverflow;
      trigger?.focus();
    };
  }, [close, next, open, previous]);

  // A gallery of one photo adds nothing to the hero: the button needs two or more (VAY-2447).
  if (galleryImages.length < 2) return null;

  const currentImage = galleryImages[index]!;
  const currentPhoto = photos[index]!;
  const currentAlt = t("photoAlt", { hotelName: currentPhoto.name, index: currentPhoto.number });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          setIndex(0);
          setFailedImages(new Set());
          setOpen(true);
        }}
        // A white ring would merge into the white pill; the offset outline leaves a visible gap.
        className={`flex items-center rounded-full bg-white text-[#1F2427] transition-colors hover:bg-[#F0F1F1] focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
          outline
            ? "border border-gray-300 focus-visible:outline-primary-500"
            : "focus-visible:outline-white"
        } ${
          compact
            ? // The tap area reaches 8px past the circle; mr-0.5 keeps it clear of Contact.
              "relative mr-0.5 h-7 w-7 justify-center before:absolute before:-inset-2 before:content-['']"
            : "h-10 gap-2 px-[18px] text-[15px] font-semibold"
        }`}
        aria-label={label ?? t("open")}
        aria-haspopup="dialog"
      >
        <Squares2X2Icon className={compact ? "h-3.5 w-3.5" : "h-4 w-4"} aria-hidden="true" />
        {!compact && t("label")}
      </button>

      {open &&
        createPortal(
          <div
            ref={dialogRef}
            className="fixed inset-0 z-[120] flex flex-col bg-gray-950/95 text-white backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label={t("dialogLabel", { hotelName })}
            onClick={close}
          >
            <div className="flex h-16 shrink-0 items-center justify-between px-4 md:px-6">
              <p className="text-sm font-semibold tabular-nums" aria-live="polite">
                {groups && <span className="mr-3">{currentPhoto.name}</span>}
                {index + 1} / {galleryImages.length}
              </p>
              <button
                ref={closeRef}
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  close();
                }}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-white"
                aria-label={t("close")}
              >
                <XMarkIcon className="h-6 w-6" />
              </button>
            </div>

            <div className="relative flex min-h-0 flex-1 items-center justify-center px-3 pb-6 md:px-20">
              <div
                className="relative h-full w-full max-w-7xl"
                onTouchStart={(event) => {
                  touchStartX.current = event.touches[0]?.clientX ?? null;
                }}
                onTouchEnd={(event) => {
                  if (touchStartX.current === null || !hasMultipleImages) return;
                  const delta =
                    (event.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
                  if (Math.abs(delta) > 50) (delta < 0 ? next : previous)();
                  touchStartX.current = null;
                }}
              >
                {failedImages.has(currentImage) ? (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div
                      role="img"
                      aria-label={currentAlt}
                      className="flex aspect-[4/3] w-full max-w-md items-center justify-center rounded-2xl bg-gray-800 text-gray-500"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <PhotoIcon className="h-12 w-12" aria-hidden="true" />
                    </div>
                  </div>
                ) : (
                  <Image
                    key={currentImage}
                    src={currentImage}
                    alt={currentAlt}
                    fill
                    className="select-none object-contain"
                    quality={90}
                    sizes="100vw"
                    priority={index === 0}
                    onClick={keepContainedImageClickOpen}
                    onError={() => setFailedImages((failed) => new Set(failed).add(currentImage))}
                  />
                )}
              </div>

              {hasMultipleImages && (
                <>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      previous();
                    }}
                    className="absolute left-3 top-1/2 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-white md:left-6"
                    aria-label={t("previous")}
                  >
                    <ChevronLeftIcon className="h-7 w-7" />
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      next();
                    }}
                    className="absolute right-3 top-1/2 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-white md:right-6"
                    aria-label={t("next")}
                  >
                    <ChevronRightIcon className="h-7 w-7" />
                  </button>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function trapDialogFocus(event: KeyboardEvent, dialog: HTMLElement | null) {
  if (!dialog) return;
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getAttribute("aria-hidden") !== "true",
  );
  const first = focusable[0];
  const last = focusable.at(-1);
  if (!first || !last) {
    event.preventDefault();
    return;
  }

  const active = document.activeElement;
  if (event.shiftKey && (active === first || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

function keepContainedImageClickOpen(event: MouseEvent<HTMLImageElement>) {
  const image = event.currentTarget;
  if (!image.naturalWidth || !image.naturalHeight) return;
  const bounds = image.getBoundingClientRect();
  const scale = Math.min(bounds.width / image.naturalWidth, bounds.height / image.naturalHeight);
  const renderedWidth = image.naturalWidth * scale;
  const renderedHeight = image.naturalHeight * scale;
  const imageLeft = (bounds.width - renderedWidth) / 2;
  const imageTop = (bounds.height - renderedHeight) / 2;
  const clickX = event.clientX - bounds.left;
  const clickY = event.clientY - bounds.top;
  if (
    clickX >= imageLeft &&
    clickX <= imageLeft + renderedWidth &&
    clickY >= imageTop &&
    clickY <= imageTop + renderedHeight
  ) {
    event.stopPropagation();
  }
}
