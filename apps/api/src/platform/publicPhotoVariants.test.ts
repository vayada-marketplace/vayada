import { describe, expect, it, vi } from "vitest";

import {
  collectPipelinePhotoAddresses,
  pipelinePhotoAddress,
  readPublicPhotoVariants,
} from "./publicPhotoVariants.js";

const mediaId = "0b6f6a52-5c1f-4a4e-9a4a-4f1d2c3b4a5e";
const otherId = "9d1e2f3a-4b5c-4d6e-8f70-819203a4b5c6";
const published = `https://images.vayada.com/media/${mediaId}/original_safe/publication-7c0e5a1b-2d3f-4a5b-8c6d-7e8f9a0b1c2d.webp`;
const uploaded = `https://images.vayada.com/media/${otherId}/original_safe/sha256-${"a".repeat(64)}.webp`;

describe("ready photo sizes for the booking pages (VAY-2666)", () => {
  it("finds the media id and size of a pipeline address, whatever its kind", () => {
    expect(pipelinePhotoAddress(published)).toEqual({
      mediaObjectId: mediaId,
      variantName: "original_safe",
    });
    expect(pipelinePhotoAddress(uploaded)?.mediaObjectId).toBe(otherId);
    // An agency page's header carries its large size.
    expect(pipelinePhotoAddress(uploaded.replace("/original_safe/", "/large/"))).toEqual({
      mediaObjectId: otherId,
      variantName: "large",
    });
    for (const notOne of [
      published.replace("/original_safe/", "/thumbnail/"),
      published.replace("https://", "http://"),
      `${published}?w=800`,
      "https://images.unsplash.com/photo-123",
      "/vayada-logo.png",
      "not a url",
    ])
      expect(pipelinePhotoAddress(notOne)).toBeNull();
  });

  it("collects every pipeline address of a response once, wherever it sits", () => {
    const response = {
      hotel: {
        branding: { heroImage: published, logoUrl: null },
        images: [
          { url: published, alt: "Cover" },
          { url: uploaded, alt: null },
        ],
      },
      rooms: [{ images: [{ url: "https://images.unsplash.com/photo-1", alt: null }] }],
      note: "nothing here",
    };
    expect(collectPipelinePhotoAddresses(response)).toEqual([published, uploaded]);
    expect(collectPipelinePhotoAddresses(null)).toEqual([]);
  });

  it("gives a photo the sizes of its own original-safe row only, with their real widths", async () => {
    const row = (
      mediaObjectId: string,
      variantName: string,
      url: string,
      width: number | null,
      height: number | null,
    ) => ({
      mediaObjectId,
      variantName,
      url,
      width,
      height,
    });
    const query = vi.fn(async () => ({
      rows: [
        row(mediaId, "original_safe", published, 1080, 1920),
        row(mediaId, "large", published.replace("/original_safe/", "/large/"), 405, 720),
        row(mediaId, "thumbnail", published.replace("/original_safe/", "/thumbnail/"), 101, 180),
        // The upload's stored original-safe address differs from the one asked for: no sizes.
        row(otherId, "original_safe", uploaded.replace("aaaa", "bbbb"), 1920, 1080),
        row(otherId, "large", uploaded.replace("/original_safe/", "/large/"), 1280, 720),
      ],
    }));
    const sizes = await readPublicPhotoVariants({ query } as never, [
      published,
      uploaded,
      "https://images.unsplash.com/x",
    ]);
    expect(sizes).toEqual({
      [published]: {
        thumbnail: {
          url: published.replace("/original_safe/", "/thumbnail/"),
          width: 101,
          height: 180,
        },
        large: { url: published.replace("/original_safe/", "/large/"), width: 405, height: 720 },
        originalSafe: { url: published, width: 1080, height: 1920 },
      },
    });
    expect(query).toHaveBeenCalledOnce();
    expect((query.mock.calls[0] as unknown[])[1]).toEqual([[mediaId, otherId]]);
  });

  it("leaves out a size without its width, and asks nothing for addresses that aren't the pipeline's", async () => {
    const query = vi.fn(async () => ({
      rows: [
        {
          mediaObjectId: mediaId,
          variantName: "original_safe",
          url: published,
          width: 1920,
          height: 1080,
        },
        {
          mediaObjectId: mediaId,
          variantName: "large",
          url: published.replace("/original_safe/", "/large/"),
          width: null,
          height: null,
        },
      ],
    }));
    expect(await readPublicPhotoVariants({ query } as never, [published])).toEqual({
      [published]: { originalSafe: { url: published, width: 1920, height: 1080 } },
    });
    const none = vi.fn();
    expect(
      await readPublicPhotoVariants({ query: none } as never, ["https://images.unsplash.com/x"]),
    ).toEqual({});
    expect(none).not.toHaveBeenCalled();
  });

  it("gives a large address its photo's sizes when its own large row has that address", async () => {
    const header = uploaded.replace("/original_safe/", "/large/");
    const rows = [
      {
        mediaObjectId: otherId,
        variantName: "original_safe",
        url: uploaded,
        width: 1920,
        height: 1080,
      },
      { mediaObjectId: otherId, variantName: "large", url: header, width: 1280, height: 720 },
    ];
    const query = vi.fn(async () => ({ rows }));
    expect(await readPublicPhotoVariants({ query } as never, [header])).toEqual({
      [header]: {
        large: { url: header, width: 1280, height: 720 },
        originalSafe: { url: uploaded, width: 1920, height: 1080 },
      },
    });
    // Another large address of the same photo (a stale checksum) gets nothing.
    expect(
      await readPublicPhotoVariants({ query } as never, [header.replace("aaaa", "bbbb")]),
    ).toEqual({});
  });
});
