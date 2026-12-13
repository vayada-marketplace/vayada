/** @vitest-environment jsdom */
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { forgetReadyPhotoSizes, rememberReadyPhotoSizes } from "@/lib/readyPhotoSizes";
import ReadyImage from "./ReadyImage";

// next/image's own srcset building is Next's; what ReadyImage decides is whether it passes a loader.
const seen: Array<Record<string, unknown>> = [];
vi.mock("next/image", () => ({
  default: (props: ComponentProps<"img"> & { loader?: unknown; fill?: boolean }) => {
    seen.push(props as Record<string, unknown>);
    return createElement("img", {
      src: props.src as string,
      alt: props.alt,
      onError: props.onError,
    });
  },
}));

const photo =
  "https://images.vayada.com/media/0b6f6a52-5c1f-4a4e-9a4a-4f1d2c3b4a5e/original_safe/sha256-a.webp";
const large = photo.replace("/original_safe/", "/large/");

afterEach(() => {
  forgetReadyPhotoSizes();
  seen.length = 0;
});

describe("ReadyImage (VAY-2666)", () => {
  it("loads a photo with ready sizes from them, never through the resizer", () => {
    rememberReadyPhotoSizes({
      [photo]: {
        large: { url: large, width: 1280, height: 720 },
        originalSafe: { url: photo, width: 1920, height: 1080 },
      },
    });
    renderToStaticMarkup(
      createElement(ReadyImage, { src: photo, alt: "Suite", fill: true, sizes: "50vw" }),
    );
    const loader = seen[0]!.loader as (input: {
      src: string;
      width: number;
      quality?: number;
    }) => string;
    expect(typeof loader).toBe("function");
    expect(loader({ src: photo, width: 828 })).toBe(large);
    expect(loader({ src: photo, width: 1920 })).toBe(photo);
    expect(seen[0]).toMatchObject({ src: photo, alt: "Suite", fill: true, sizes: "50vw" });
  });

  it("leaves any other photo to next/image as before", () => {
    renderToStaticMarkup(createElement(ReadyImage, { src: photo, alt: "", width: 64, height: 64 }));
    expect(seen[0]).not.toHaveProperty("loader");
  });

  it("falls back to next/image's resizer if a ready size fails to load", async () => {
    rememberReadyPhotoSizes({
      [photo]: { originalSafe: { url: photo, width: 1920, height: 1080 } },
    });
    const guestError = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        createElement(ReadyImage, { src: photo, alt: "", fill: true, onError: guestError }),
      ),
    );
    expect(seen.at(-1)).toHaveProperty("loader");
    await act(async () => container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(seen.at(-1)).not.toHaveProperty("loader");
    // The page's own error handling is for the resized photo, as before.
    expect(guestError).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
});
