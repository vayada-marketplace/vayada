import { getImageProps } from "next/image";
import { afterEach, describe, expect, it } from "vitest";

import {
  forgetReadyPhotoSizes,
  pickReadyPhotoSize,
  readyPhotoLoader,
  readyPhotoSizes,
  rememberReadyPhotoSizes,
} from "./readyPhotoSizes";

const base = "https://images.vayada.com/media/0b6f6a52-5c1f-4a4e-9a4a-4f1d2c3b4a5e";
const landscape = `${base}/original_safe/publication-7c0e5a1b.webp`;
const at = (name: string) => landscape.replace("/original_safe/", `/${name}/`);
const landscapeSizes = {
  thumbnail: { url: at("thumbnail"), width: 320, height: 180 },
  large: { url: at("large"), width: 1280, height: 720 },
  originalSafe: { url: landscape, width: 1920, height: 1080 },
};

afterEach(() => forgetReadyPhotoSizes());

describe("the booking pages' ready photo sizes (VAY-2666)", () => {
  it("remembers the sizes a booking API response names, by the photo's original-safe address", () => {
    rememberReadyPhotoSizes({ [landscape]: landscapeSizes });
    expect(readyPhotoSizes(landscape)).toEqual(landscapeSizes);
    expect(readyPhotoSizes(at("large"))).toBeUndefined();
    expect(readyPhotoSizes(undefined)).toBeUndefined();
    // An agency page's header carries its large address: the photo's sizes are found by that too.
    rememberReadyPhotoSizes({ [at("large")]: landscapeSizes });
    expect(readyPhotoSizes(at("large"))).toEqual(landscapeSizes);
  });

  it("skips anything that isn't a photo's own https sizes", () => {
    const other = `${base}/original_safe/sha256-b.webp`;
    rememberReadyPhotoSizes({
      // A size on another host never reaches the page; the rest of the photo's sizes stay.
      [landscape]: {
        ...landscapeSizes,
        large: { url: "https://evil.example/large.webp", width: 1280, height: 720 },
      },
      // Original-safe must be the address itself.
      [other]: { originalSafe: { url: landscape, width: 1920, height: 1080 } },
      "not a url": { originalSafe: { url: "not a url", width: 1, height: 1 } },
    });
    expect(readyPhotoSizes(landscape)).toEqual({
      thumbnail: landscapeSizes.thumbnail,
      originalSafe: landscapeSizes.originalSafe,
    });
    expect(readyPhotoSizes(other)).toBeUndefined();
    for (const junk of [null, [], "x", { [landscape]: null }])
      expect(() => rememberReadyPhotoSizes(junk)).not.toThrow();
  });

  it("picks the smallest size that covers the width, by each size's real width", () => {
    expect(pickReadyPhotoSize(landscapeSizes, 256).url).toBe(at("thumbnail"));
    // A small card asking 384 gets the 320 thumbnail, not the 1280 large size.
    expect(pickReadyPhotoSize(landscapeSizes, 384).url).toBe(at("thumbnail"));
    expect(pickReadyPhotoSize(landscapeSizes, 410).url).toBe(at("large"));
    expect(pickReadyPhotoSize(landscapeSizes, 640).url).toBe(at("large"));
    expect(pickReadyPhotoSize(landscapeSizes, 1280).url).toBe(at("large"));
    expect(pickReadyPhotoSize(landscapeSizes, 1920).url).toBe(landscape);
    // Wider than any size: the widest there is.
    expect(pickReadyPhotoSize(landscapeSizes, 3840).url).toBe(landscape);
    // A portrait photo's "large" fits 720 high, so it is only 405 wide.
    const portrait = {
      large: { url: at("large"), width: 405, height: 720 },
      originalSafe: { url: landscape, width: 1080, height: 1920 },
    };
    expect(pickReadyPhotoSize(portrait, 640).url).toBe(landscape);
    expect(readyPhotoLoader(landscapeSizes)({ src: landscape, width: 750, quality: 90 })).toBe(
      at("large"),
    );
  });

  it("gives next/image a srcset of ready sizes only: nothing goes through the resizer", () => {
    const { props } = getImageProps({
      src: landscape,
      alt: "",
      fill: true,
      sizes: "(max-width: 768px) 100vw, 50vw",
      quality: 90,
      loader: readyPhotoLoader(landscapeSizes),
    });
    const candidates = props.srcSet!.split(", ").map((entry) => entry.split(" ")[0]);
    expect(candidates.length).toBeGreaterThan(5);
    expect(new Set(candidates)).toEqual(new Set([at("thumbnail"), at("large"), landscape]));
    expect(props.src).toBe(landscape);
    expect(`${props.src} ${props.srcSet}`).not.toContain("/_next/image");
  });
});
