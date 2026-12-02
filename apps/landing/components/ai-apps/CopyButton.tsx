"use client";

import { useEffect, useState } from "react";
import { CheckIcon, Square2StackIcon } from "@heroicons/react/24/outline";

/** Copies the MCP address. The address next to it stays selectable for browsers without a clipboard. */
export function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const Icon = copied ? CheckIcon : Square2StackIcon;
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? "Address copied" : "Copy the address"}
      className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full bg-primary-500 px-4 py-[11px] text-sm font-medium text-white transition-colors hover:bg-primary-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500 lg:py-[9px]"
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
