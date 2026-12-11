import type { Metadata } from "next";
import type { ReactNode } from "react";
import {
  CheckIcon,
  ClockIcon,
  EnvelopeIcon,
  InformationCircleIcon,
} from "@heroicons/react/24/outline";
import { Footer, Navigation } from "@/components/layout";
import { CopyButton } from "@/components/ai-apps/CopyButton";
import { ROUTES } from "@/lib/constants/routes";

// VAY-2515: how to connect an AI app to vayada's MCP server (Paper boards approved
// 2026-12-02). Public, so the link works inside the AI app before anyone signs in.
const MCP_ADDRESS = "https://mcp.vayada.com/mcp";

export const metadata: Metadata = {
  title: "Connect Claude, ChatGPT or Codex | vayada",
  description:
    "Ask your own AI app about your hotel. Connect Claude, ChatGPT or Codex to vayada: it works with your own role, makes the changes you ask for at once (most can be undone in vayada), and sees guest names, contact details or payment amounts only if your account owner turns that on.",
};

const SECTIONS = [
  { id: "claude", label: "Claude" },
  { id: "claude-code", label: "Claude Code" },
  { id: "chatgpt", label: "ChatGPT" },
  { id: "codex", label: "Codex" },
  { id: "what-happens", label: "What happens when you connect" },
  { id: "remove", label: "Remove an AI app" },
  { id: "good-to-know", label: "Good to know" },
] as const;

const PROMISES = [
  "It makes the changes you ask for at once. Most can be undone in vayada.",
  "It sees guest names, contact details or payment amounts only if your account owner turns that on.",
  "It sees only what you can see in vayada, with your own role.",
];

function Strong({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-ink">{children}</strong>;
}

function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono text-[15px] text-ink">{children}</code>;
}

function Section({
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

function Steps({ steps }: { steps: ReactNode[] }) {
  return (
    <ol className="flex flex-col gap-3.5">
      {steps.map((step, index) => (
        <li key={index} className="flex items-start gap-4">
          <span
            aria-hidden="true"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-50 text-sm font-semibold text-primary-600"
          >
            {index + 1}
          </span>
          <p className="text-[17px] leading-7 text-gray-600">{step}</p>
        </li>
      ))}
    </ol>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-gray-50 px-4 py-3.5">
      <InformationCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-gray-500" aria-hidden="true" />
      <p className="text-[15px] leading-6 text-gray-600">{children}</p>
    </div>
  );
}

function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <pre className="overflow-x-auto rounded-xl bg-ink px-5 py-[18px] font-mono text-[13px] leading-[22px] text-gray-100 lg:text-[15px] lg:leading-6">
      <code>{children}</code>
    </pre>
  );
}

export default function AiAppsPage() {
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
              <h1 className="text-[34px] font-bold leading-10 tracking-[-0.025em] text-primary-800 lg:max-w-[600px] lg:text-5xl lg:leading-[56px]">
                Ask your own AI app about your hotel
              </h1>
              <p className="text-[17px] leading-7 text-gray-600 lg:text-lg lg:leading-[30px]">
                Connect Claude, ChatGPT or Codex to vayada, then ask in plain words: “Which rooms
                are still free this weekend?”, “What do we charge for the Garden Villa in March?”,
                “Which rooms are blocked next week?”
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

            <div className="flex flex-col gap-4 rounded-2xl bg-primary-50 p-5 lg:px-8 lg:py-7">
              <p className="text-sm font-semibold text-primary-800">
                The address to add in your AI app
              </p>
              <div className="flex flex-col gap-3.5 rounded-xl border border-primary-200 bg-white p-4 lg:flex-row lg:items-center lg:justify-between lg:gap-4 lg:py-3.5 lg:pl-5 lg:pr-3.5">
                <span className="select-all break-all font-mono text-[17px] font-medium text-ink lg:text-xl">
                  {MCP_ADDRESS}
                </span>
                <CopyButton value={MCP_ADDRESS} />
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="pr-1 text-sm text-gray-600">Steps for</span>
                {SECTIONS.slice(0, 4).map((section) => (
                  <a
                    key={section.id}
                    href={`#${section.id}`}
                    className="rounded-full border border-primary-100 bg-white px-3.5 py-1.5 text-sm font-medium text-primary-600 transition-colors hover:border-primary-300"
                  >
                    {section.label}
                  </a>
                ))}
              </div>
            </div>

            <Section
              id="claude"
              title="Claude"
              subtitle="claude.ai, the desktop app and the phone app"
            >
              <Steps
                steps={[
                  <>
                    In Claude, open <Strong>Settings › Plugins</Strong> and choose{" "}
                    <Strong>Add custom connector</Strong>.
                  </>,
                  <>
                    Name it <Strong>vayada</Strong> and paste the address above as the URL.
                  </>,
                  <>
                    Choose <Strong>Connect</Strong>, sign in with your vayada login, and confirm on
                    vayada’s page.
                  </>,
                  "In a chat, turn on vayada in the tools menu and ask your question.",
                ]}
              />
              <Note>
                On Claude Team or Enterprise, an admin of your Claude organization adds the
                connector first. Claude Free allows one custom connector.
              </Note>
            </Section>

            <Section id="claude-code" title="Claude Code" subtitle="In your terminal">
              <CodeBlock>
                claude mcp add --transport http
                <span className="lg:hidden">{" \\\n  "}</span>
                <span className="hidden lg:inline"> </span>
                vayada {MCP_ADDRESS}
              </CodeBlock>
              <p className="text-[17px] leading-7 text-gray-600">
                Then start <Code>claude</Code>, type <Code>/mcp</Code>, choose vayada and{" "}
                <Strong>Authenticate</Strong>. Sign in with your vayada login and confirm on
                vayada’s page.
              </p>
            </Section>

            <Section id="chatgpt" title="ChatGPT" subtitle="chatgpt.com and the ChatGPT apps">
              <Steps
                steps={[
                  <>
                    In ChatGPT, open <Strong>Settings › Plugins › Add</Strong> and choose{" "}
                    <Strong>Add custom MCP server</Strong>.
                  </>,
                  <>
                    Name it <Strong>vayada</Strong> and paste the address above.
                  </>,
                  "Sign in with your vayada login and confirm on vayada’s page.",
                ]}
              />
              <Note>
                Custom MCP servers need a paid ChatGPT plan. On Business and Enterprise, a workspace
                admin turns them on first.
              </Note>
            </Section>

            <Section id="codex" title="Codex" subtitle="Add these lines to ~/.codex/config.toml">
              <CodeBlock>{`[mcp_servers.vayada]\nurl = "${MCP_ADDRESS}"`}</CodeBlock>
              <p className="text-[17px] leading-7 text-gray-600">
                Then run <Code>codex mcp login vayada</Code>, sign in with your vayada login and
                confirm on vayada’s page.
              </p>
            </Section>

            <Section id="what-happens" title="What happens when you connect">
              <div className="flex flex-col gap-2.5 rounded-r-xl border-l-[3px] border-primary-500 bg-gray-50 px-6 py-5">
                <p className="text-[17px] leading-7 text-gray-600">
                  After you sign in, vayada asks you once more:
                </p>
                <p className="text-xl font-semibold leading-7 text-ink">
                  “Connect an AI app to vayada?”
                </p>
                <p className="text-[17px] leading-7 text-gray-600">
                  Only say yes if you started this in your AI app just now.
                </p>
              </div>
              <ul className="flex flex-col gap-3.5">
                <li className="flex items-start gap-4">
                  <EnvelopeIcon
                    className="mt-1 h-5 w-5 shrink-0 text-primary-500"
                    aria-hidden="true"
                  />
                  <span className="text-[17px] leading-7 text-gray-600">
                    The account owner gets an email for every new AI app.
                  </span>
                </li>
                <li className="flex items-start gap-4">
                  <ClockIcon
                    className="mt-1 h-5 w-5 shrink-0 text-primary-500"
                    aria-hidden="true"
                  />
                  <span className="text-[17px] leading-7 text-gray-600">
                    A connection ends by itself after 90 days, or after 30 days without use. Then
                    you connect again.
                  </span>
                </li>
              </ul>
            </Section>

            <Section id="remove" title="Remove an AI app">
              <p className="text-[17px] leading-7 text-gray-600">
                In the vayada PMS, open <Strong>Settings › Connected AI apps</Strong>. Everyone can
                remove their own AI apps. The account owner can remove anyone’s, or switch AI apps
                off for the whole account. Removing stops the AI app on its very next question.
              </p>
            </Section>

            <Section id="good-to-know" title="Good to know">
              <ul className="flex flex-col gap-3">
                {[
                  "Your AI company may use your chats to train its models, depending on your plan. Check the training setting in your AI app.",
                  "AI apps connect with your vayada PMS login. A login with Booking Admin access only can’t connect yet.",
                ].map((item) => (
                  <li key={item} className="flex items-start gap-4">
                    <span
                      aria-hidden="true"
                      className="flex h-7 w-5 shrink-0 items-center justify-center"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-gray-400" />
                    </span>
                    <span className="text-[17px] leading-7 text-gray-600">{item}</span>
                  </li>
                ))}
              </ul>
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
