"use client";

import Image, { type ImageProps } from "next/image";
import { useState } from "react";

import { readyPhotoLoader, readyPhotoSizes } from "@/lib/readyPhotoSizes";

/**
 * next/image for the booking pages' photos (VAY-2666). A photo whose ready sizes the booking API named
 * loads the smallest one that covers each width straight from the image CDN, so this server never
 * resizes it; any other photo goes through next/image's resizer exactly as before.
 */
export default function ReadyImage(props: ImageProps) {
  // A ready size that fails to load (not expected: the pipeline makes all sizes public together)
  // falls back to the resizer for that photo, whose own error handling then applies as before.
  const [failed, setFailed] = useState<ImageProps["src"] | null>(null);
  const sizes = failed === props.src ? undefined : readyPhotoSizes(props.src);
  if (!sizes) return <Image {...props} />;
  return <Image {...props} loader={readyPhotoLoader(sizes)} onError={() => setFailed(props.src)} />;
}
