import type { ReactNode } from "react";
import { InformationCircleIcon } from "@heroicons/react/24/outline";

// The help pages' parts (VAY-2515 /ai-apps, VAY-2730 /ai-apps/airbnb).

export function Strong({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-ink">{children}</strong>;
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono text-[15px] text-ink">{children}</code>;
}

export function Section({
  id,
  title,
  subtitle,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-24 flex-col gap-5 border-t border-border pt-10"
    >
      <div className="flex flex-col gap-1.5">
        <h2
          id={`${id}-title`}
          className="text-2xl font-bold leading-8 tracking-[-0.01em] text-primary-800"
        >
          {title}
        </h2>
        {subtitle ? <p className="text-[15px] leading-[22px] text-gray-500">{subtitle}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** Numbered steps; `start` continues a list another block interrupted (VAY-2730). */
export function Steps({ steps, start = 1 }: { steps: ReactNode[]; start?: number }) {
  return (
    <ol start={start} className="flex flex-col gap-3.5">
      {steps.map((step, index) => (
        <li key={index} className="flex items-start gap-4">
          <span
            aria-hidden="true"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-50 text-sm font-semibold text-primary-600"
          >
            {index + start}
          </span>
          <p className="text-[17px] leading-7 text-gray-600">{step}</p>
        </li>
      ))}
    </ol>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-gray-50 px-4 py-3.5">
      <InformationCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-gray-500" aria-hidden="true" />
      <p className="text-[15px] leading-6 text-gray-600">{children}</p>
    </div>
  );
}

export function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <pre className="overflow-x-auto rounded-xl bg-ink px-5 py-[18px] font-mono text-[13px] leading-[22px] text-gray-100 lg:text-[15px] lg:leading-6">
      <code>{children}</code>
    </pre>
  );
}
