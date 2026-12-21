import type { Metadata } from "next";
import type { ReactNode } from "react";
import { CheckIcon } from "@heroicons/react/24/outline";
import { Footer, Navigation } from "@/components/layout";
import { Code, CodeBlock, Note, Section, Steps, Strong } from "@/components/ai-apps/HelpParts";
import { ROUTES } from "@/lib/constants/routes";
import SETUP_TOOLS from "./setup-tools.json";

// VAY-2730 (AI onboarding from an Airbnb link, VAY-2721): how a new hotel sets itself up through
// its own AI app (design page approved by Flamur 2026-12-21: its own page, the "Not on Airbnb?"
// note, the tool list collapsed). The tool texts come from setup-tools.json, which an apps/api
// test keeps word for word with what the AI app is told.
const MCP_ADDRESS = "https://mcp.vayada.com/mcp";

export const metadata: Metadata = {
  title: "Set up your hotel from your Airbnb listing | vayada",
  description:
    "Sign up, connect Claude or ChatGPT, and paste your Airbnb link: your AI app fills in your hotel in vayada. You give it your prices and say when to publish your booking page.",
};

const SECTIONS = [
  { id: "before", label: "Before you start" },
  { id: "steps", label: "Five steps" },
  { id: "who", label: "Who does what" },
  { id: "good-to-know", label: "Good to know" },
  { id: "tools", label: "What your AI app is told" },
] as const;

const PROMISES = [
  "It uses your own AI app, with your vayada login.",
  "It changes your setup at once. You can undo each change in vayada, except prices, opening the calendar and publishing.",
  "Prices and publishing happen only when you say so, and a price is named back to you first.",
];

const PROMPT = `Set up my hotel in vayada from my Airbnb listing:
https://www.airbnb.com/rooms/12345678`;

function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item, index) => (
        <li key={index} className="flex items-start gap-4">
          <span aria-hidden="true" className="flex h-7 w-5 shrink-0 items-center justify-center">
            <span className="h-1.5 w-1.5 rounded-full bg-gray-400" />
          </span>
          <span className="text-[17px] leading-7 text-gray-600">{item}</span>
        </li>
      ))}
    </ul>
  );
}

function Column({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border p-5">
      <p className="text-base font-semibold text-ink">{title}</p>
      <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[15px] leading-6 text-gray-600">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export default function AiAppsAirbnbPage() {
  return (
    <div className="flex min-h-screen flex-col bg-white">
      <Navigation />
      <main className="flex-1 pt-16">
        <div className="mx-auto flex max-w-[1184px] items-start gap-28 px-5 pb-16 pt-10 lg:px-8 lg:pb-[120px] lg:pt-[88px]">
          <div className="flex min-w-0 flex-1 flex-col gap-11 lg:max-w-[760px] lg:gap-14">
            <div className="flex flex-col gap-5">
              <p className="text-[13px] font-semibold uppercase tracking-[0.08em] text-primary-500">
                Help · AI apps
              </p>
              <h1 className="text-[34px] font-bold leading-10 tracking-[-0.025em] text-primary-800 lg:max-w-[640px] lg:text-5xl lg:leading-[56px]">
                Set up your hotel from your Airbnb listing
              </h1>
              <p className="text-[17px] leading-7 text-gray-600 lg:text-lg lg:leading-[30px]">
                Sign up, connect Claude or ChatGPT, and paste your Airbnb link. Your AI app fills in
                your hotel from it: description, amenities, photos and room types. You give it your
                prices and say when to publish your booking page.
              </p>
              <ul className="flex flex-col gap-2.5 pt-2">
                {PROMISES.map((promise) => (
                  <li key={promise} className="flex items-start gap-3">
                    <CheckIcon
                      className="mt-0.5 h-5 w-5 shrink-0 text-primary-500"
                      aria-hidden="true"
                    />
                    <span className="text-base leading-6 text-ink">{promise}</span>
                  </li>
                ))}
              </ul>
            </div>

            <Section id="before" title="Before you start">
              <Bullets
                items={[
                  <>
                    Use <Strong>your own</Strong> Airbnb listing: the text and photos must be yours
                    to use.
                  </>,
                  <>
                    Know your <Strong>price per night</Strong> for each room type. vayada doesn’t
                    read prices from Airbnb.
                  </>,
                  <>
                    Have your <Strong>street address</Strong> ready. Airbnb doesn’t show it to us.
                  </>,
                ]}
              />
            </Section>

            <Section
              id="steps"
              title="Five steps"
              subtitle="About 15 minutes, most of it your AI app working"
            >
              <Steps
                steps={[
                  <>
                    <Strong>Create your vayada account.</Strong> The quickest way: start step 2, and
                    when vayada asks you to sign in, choose <Strong>Sign up</Strong>. You come
                    straight back to connecting.
                  </>,
                  <>
                    <Strong>Connect your AI app</Strong> with the address <Code>{MCP_ADDRESS}</Code>
                    , following the{" "}
                    <a
                      href="/ai-apps"
                      className="text-primary-600 underline hover:text-primary-700"
                    >
                      steps for Claude or ChatGPT
                    </a>
                    . When you connect, vayada asks for your hotel’s name, type, country, city,
                    street, email and phone, and for your tick that the listing is your own. It then
                    starts you on the Commission plan, with guests paying at the property. You can
                    change both later in Settings.
                  </>,
                  <>
                    <Strong>Paste your Airbnb link</Strong> into a chat with vayada turned on, for
                    example:
                  </>,
                ]}
              />
              <CodeBlock>{PROMPT}</CodeBlock>
              <Steps
                start={4}
                steps={[
                  <>
                    <Strong>Give your prices</Strong> when it asks: one price a night per room type,
                    and how many days before arrival guests can cancel for free (1, 3, 7 or 14). It
                    names the price back to you before saving it. A price includes all taxes and
                    fees.
                  </>,
                  <>
                    <Strong>Publish.</Strong> Look over what it filled in (ask “what is still
                    missing?”), then say “publish my booking page”. It goes live within a minute.
                  </>,
                ]}
              />
              <Note>
                Not on Airbnb? Tell your AI app about your hotel in your own words: it sets up the
                rest the same way. Photos can only be copied from an Airbnb listing for now, so add
                yours in Booking Admin before you publish.
              </Note>
            </Section>

            <Section id="who" title="Who does what">
              <div className="grid gap-4 md:grid-cols-2">
                <Column
                  title="Your AI app, from your listing"
                  items={[
                    "Description and amenities",
                    "Hotel photos, the cover photo and room photos",
                    "Room types, guests, beds and number of rooms",
                    "Your booking page’s colour and fonts",
                    "Opening your calendar all year",
                  ]}
                />
                <Column
                  title="You"
                  items={[
                    "Sign-up and your hotel’s address",
                    "Prices, said in the chat",
                    "The go to publish",
                    "After that: changes in vayada (Booking Admin and the PMS)",
                  ]}
                />
              </div>
            </Section>

            <Section id="good-to-know" title="Good to know">
              <Bullets
                items={[
                  <>
                    <Strong>One listing, one hotel.</Strong> A listing already set up in vayada
                    can’t set up a second hotel.
                  </>,
                  <>
                    <Strong>Undo.</Strong> Every change shows in vayada under AI changes. Undo it
                    there, or ask your AI app to undo it. Prices, opening the calendar and
                    publishing can’t be undone, but you can change them in vayada.
                  </>,
                  <>
                    <Strong>Once your page is live</Strong>, your AI app no longer changes your
                    setup. Make changes in vayada. It can still answer questions about your hotel.
                  </>,
                  <>
                    <Strong>Photos</Strong> are copied from your listing’s image addresses only.
                    vayada doesn’t browse Airbnb.
                  </>,
                ]}
              />
            </Section>

            <Section
              id="tools"
              title="What your AI app is told"
              subtitle="The descriptions vayada gives your AI app for the setup steps, word for word"
            >
              <details className="rounded-xl border border-border px-5">
                <summary className="cursor-pointer py-4 text-base font-semibold text-ink">
                  {SETUP_TOOLS.length} setup tools
                </summary>
                <dl className="flex flex-col gap-4 pb-5">
                  {SETUP_TOOLS.map((tool) => (
                    <div key={tool.name} className="flex flex-col gap-1">
                      <dt className="font-mono text-sm font-semibold text-ink">{tool.name}</dt>
                      <dd className="text-[15px] leading-6 text-gray-600">{tool.description}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </Section>
          </div>

          <aside className="sticky top-28 hidden w-[248px] shrink-0 flex-col gap-3.5 pt-1 lg:flex">
            <p className="text-[13px] font-semibold uppercase tracking-[0.08em] text-gray-500">
              On this page
            </p>
            <div className="flex flex-col gap-2.5 border-l border-border pl-3.5">
              {SECTIONS.map((section) => (
                <a
                  key={section.id}
                  href={`#${section.id}`}
                  className="text-[15px] leading-[22px] text-gray-600 transition-colors hover:text-primary-600"
                >
                  {section.label}
                </a>
              ))}
            </div>
            <p className="pt-4 text-[15px] leading-[22px] text-gray-600">
              Questions?{" "}
              <a
                href={ROUTES.CONTACT}
                className="text-primary-600 underline hover:text-primary-700"
              >
                Contact us
              </a>
            </p>
          </aside>
        </div>
      </main>
      <Footer />
    </div>
  );
}
