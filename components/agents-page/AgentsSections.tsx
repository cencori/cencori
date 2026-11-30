import Image from "next/image";
import Link from "next/link";
import { codeToHtml } from "shiki";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Code                                                               */
/* ------------------------------------------------------------------ */

async function Code({ code, lang, className }: { code: string; lang: string; className?: string }) {
  let html: string;
  try {
    html = await codeToHtml(code, { lang, themes: { light: "min-light", dark: "vesper" }, defaultColor: false });
  } catch {
    html = await codeToHtml(code, { lang: "text", themes: { light: "min-light", dark: "vesper" }, defaultColor: false });
  }
  return (
    <div
      className={cn(
        "overflow-x-auto font-mono text-[12px] leading-[1.6] [&_pre]:!m-0 [&_pre]:!bg-transparent [&_pre]:!p-0",
        className,
      )}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

const SDK_CODE = `import { Agent, run } from 'cencori/agents';

const support = new Agent({
  name: 'Support',
  instructions: 'Answer from the docs.',
  tools: [searchDocs, refund],
});

const result = await run(support, input);`;

const API_CODE = `POST /v1/sessions
Authorization: Bearer csk_...

{
  "agent_id": "fea49590-...",
  "turn": { "input": "Where is my order?" }
}`;

const UI_CODE = `<AgentChat api="/api/chat" />`;

const OBSERVE_CODE = `import 'cencori/observe';`;

/* ------------------------------------------------------------------ */
/* Shared bits                                                        */
/* ------------------------------------------------------------------ */

function Arrow() {
  return (
    <HugeiconsIcon
      className="transition-transform duration-200 group-hover:translate-x-0.5"
      color="currentColor"
      icon={ArrowRight01Icon}
      size={14}
      strokeWidth={1.9}
    />
  );
}

function SectionHeading({ eyebrow, title, body }: { eyebrow: string; title: string; body: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="text-xs font-medium text-muted-foreground">{eyebrow}</p>
      <h2 className="mt-3 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{title}</h2>
      <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-base">{body}</p>
    </div>
  );
}

function CardFooter({ name, tag, body, dark = true }: { name: string; tag: string; body: string; dark?: boolean }) {
  return (
    <div className="flex items-end justify-between gap-4">
      <div>
        <div className="flex items-baseline gap-2">
          <h3 className={cn("text-base font-semibold tracking-tight", dark ? "text-white" : "text-black")}>{name}</h3>
          <span className={cn("text-[13px]", dark ? "text-white/45" : "text-black/45")}>{tag}</span>
        </div>
        <p className={cn("mt-1 max-w-sm text-sm leading-relaxed", dark ? "text-white/60" : "text-black/60")}>{body}</p>
      </div>
      <span
        className={cn(
          "inline-flex h-8 shrink-0 items-center gap-0.5 rounded-full pr-2.5 pl-4 text-[13px] font-semibold",
          dark ? "bg-white text-black" : "bg-black text-white",
        )}
      >
        Docs
        <Arrow />
      </span>
    </div>
  );
}

const cardBase = "group flex flex-col overflow-hidden rounded-2xl border transition-colors";
const darkCard = "border-white/10 bg-white/[0.02] hover:border-white/25 hover:bg-white/[0.04]";

/* ------------------------------------------------------------------ */
/* Ways to build                                                      */
/* ------------------------------------------------------------------ */

export async function AgentsWays() {
  return (
    <section className="px-4 pb-24 sm:pb-32">
      <div className="mx-auto max-w-6xl">
        <SectionHeading
          eyebrow="Ways to build"
          title="Build it your way. Run it on Cencori."
          body="Describe an agent in the console, write one in TypeScript, call one from any language, or put agents inside your own product. They all run on the same infrastructure."
        />

        <div className="mt-10 grid grid-cols-1 gap-4 text-left lg:grid-cols-3">
          {/* Console agents */}
          <Link className={cn(cardBase, "relative min-h-[26rem] border-white/10 hover:border-white/40 lg:col-span-2")} href="/docs/agents/overview">
            <Image
              alt="The console asking what an agent should do"
              className="object-cover object-[center_42%] transition-transform duration-300 group-hover:scale-[1.02]"
              fill
              priority
              sizes="(max-width: 1024px) 100vw, 66vw"
              src="/brand/agents-pixel-dawn.jpg"
            />
            <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/10 to-transparent" />
            <div className="relative mt-auto p-6">
              <CardFooter
                name="Console agents"
                tag="No code"
                body="Say what it should do, give it your knowledge and tools, and publish it to your website, a link or WhatsApp."
              />
            </div>
          </Link>

          {/* Agent UI */}
          <Link className={cn(cardBase, darkCard, "min-h-[26rem] bg-black")} href="/docs/agent-ui/overview">
            <div className="flex flex-1 flex-col justify-end gap-3 p-6">
              <div className="ml-auto max-w-[80%] rounded-2xl bg-white px-3.5 py-2 text-sm text-black">How did sales do this week?</div>
              <div className="max-w-[90%] text-sm leading-relaxed text-white/85">
                Up 12% on last week. Most of it came from the new plan.
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <div className="flex h-16 items-end gap-1.5">
                  {[38, 52, 44, 61, 58, 72, 86].map((h, i) => (
                    <div className="flex-1 rounded-sm bg-white/70" key={i} style={{ height: `${h}%`, opacity: 0.35 + i * 0.09 }} />
                  ))}
                </div>
              </div>
              <div className="mt-1 flex items-center gap-2 rounded-full border border-white/10 px-4 py-2 text-[13px] text-white/40">
                Ask anything
                <span className="ml-auto grid size-6 place-items-center rounded-full bg-white text-black">↑</span>
              </div>
              <Code className="mt-2 opacity-80" code={UI_CODE} lang="tsx" />
            </div>
            <div className="p-6 pt-0">
              <CardFooter name="Agent UI" tag="React" body="A full chat interface with streaming, tools, approvals and charts." />
            </div>
          </Link>

          {/* Agents SDK */}
          <Link className={cn(cardBase, darkCard)} href="/docs/agents-sdk/overview">
            <div className="flex-1 p-6">
              <Code code={SDK_CODE} lang="ts" />
            </div>
            <div className="p-6 pt-2">
              <CardFooter name="Agents SDK" tag="TypeScript" body="Agents, tools, handoffs and approvals in code, on durable sessions." />
            </div>
          </Link>

          {/* Agent API */}
          <Link className={cn(cardBase, darkCard)} href="/docs/agents-api/overview">
            <div className="flex-1 p-6">
              <Code code={API_CODE} lang="http" />
            </div>
            <div className="p-6 pt-2">
              <CardFooter name="Agent API" tag="Any language" body="Sessions, runs, stored agents and approvals over HTTP." />
            </div>
          </Link>

          {/* Embedded agents */}
          <Link className={cn(cardBase, "border-white/10 bg-white hover:border-white/40")} href="/docs/embedded-agents/overview">
            <div className="flex flex-1 items-center p-6">
              <div className="w-full rounded-xl border border-black/10 bg-white">
                {[
                  { name: "Acme Logistics", runs: "1,204 runs", spend: "$84.10" },
                  { name: "Northwind Clinic", runs: "318 runs", spend: "$22.75" },
                  { name: "Kola Foods", runs: "2,960 runs", spend: "$191.42" },
                ].map((tenant, i) => (
                  <div className={cn("flex items-center justify-between px-4 py-3 text-[13px]", i > 0 && "border-t border-black/10")} key={tenant.name}>
                    <span className="font-medium text-black">{tenant.name}</span>
                    <span className="flex gap-4 tabular-nums text-black/50">
                      <span>{tenant.runs}</span>
                      <span className="text-black">{tenant.spend}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div className="p-6 pt-2">
              <CardFooter
                dark={false}
                name="Embedded Agents"
                tag="In your product"
                body="Agents for each of your customers: tenants, knowledge, approvals and usage per customer."
              />
            </div>
          </Link>
        </div>

        {/* Your own framework */}
        <Link
          className={cn(cardBase, darkCard, "mt-4 flex-col gap-6 p-6 sm:flex-row sm:items-center sm:justify-between")}
          href="/docs/observability/frameworks"
        >
          <div>
            <div className="flex items-baseline gap-2">
              <h3 className="text-base font-semibold tracking-tight text-white">Your own framework</h3>
              <span className="text-[13px] text-white/45">LangChain, OpenAI, Anthropic, Vercel AI SDK</span>
            </div>
            <p className="mt-1 max-w-xl text-sm leading-relaxed text-white/60">
              Keep what you built. Add one line to trace it, then use the model API, memory or billing when you need them.
            </p>
          </div>
          <div className="flex items-center gap-4">
            <Code className="rounded-lg border border-white/10 bg-black px-4 py-2.5" code={OBSERVE_CODE} lang="ts" />
            <span className="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-full bg-white pr-2.5 pl-4 text-[13px] font-semibold text-black">
              Docs
              <Arrow />
            </span>
          </div>
        </Link>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Layers                                                             */
/* ------------------------------------------------------------------ */

type Status = "Live" | "Beta" | "Coming";

const LAYERS: { name: string; body: string; status: Status; href?: string }[] = [
  {
    name: "Models",
    body: "One API to 100+ models, with fallback, caching, your own provider keys and one bill.",
    status: "Live",
    href: "/ai-gateway",
  },
  {
    name: "Runtime",
    body: "Durable sessions that survive restarts, tool calls run by your code or by Cencori, handoffs and sub-agents, and stored, versioned agents.",
    status: "Live",
    href: "/docs/agents-api/overview",
  },
  {
    name: "Knowledge and memory",
    body: "Long-term memory of each user, knowledge bases, and web search, fetch and crawl.",
    status: "Live",
    href: "/docs/memory",
  },
  {
    name: "Tools and channels",
    body: "MCP servers, managed connections to other apps, the website widget, share links, WhatsApp and webhooks.",
    status: "Live",
    href: "/docs/agents-sdk/tools",
  },
  {
    name: "Trust and control",
    body: "Human approvals, PII protection, guardrails, tenant isolation, spend budgets and an audit ledger.",
    status: "Live",
    href: "/docs/agents-sdk/guardrails-and-approvals",
  },
  {
    name: "Observability",
    body: "Traces of every run from any framework, request logs and cost per call, by user and session.",
    status: "Beta",
    href: "/docs/observability",
  },
  {
    name: "Billing",
    body: "Charge your own users for their AI usage, with rate plans, quotas and invoices.",
    status: "Live",
    href: "/developers/billing",
  },
  {
    name: "Hosting",
    body: "Run your agent's own code on Cencori, on a schedule or when something happens.",
    status: "Coming",
  },
];

function StatusLabel({ status }: { status: Status }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[12px] font-medium",
        status === "Live" && "text-emerald-400",
        status === "Beta" && "text-violet-300",
        status === "Coming" && "text-white/40",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full",
          status === "Live" && "bg-emerald-400",
          status === "Beta" && "bg-violet-300",
          status === "Coming" && "bg-white/30",
        )}
      />
      {status}
    </span>
  );
}

export function AgentsLayers() {
  return (
    <section className="px-4 pb-24 sm:pb-32">
      <div className="mx-auto max-w-6xl">
        <SectionHeading
          eyebrow="The platform"
          title="One platform underneath."
          body="Every layer works on its own. Start with the one you need; the rest is there when you need it."
        />
        <div className="mt-10 overflow-hidden rounded-2xl border border-white/10">
          {LAYERS.map((layer, i) => {
            const row = (
              <div className="grid grid-cols-1 gap-2 px-6 py-5 sm:grid-cols-[14rem_1fr_6rem_1.5rem] sm:items-center sm:gap-6">
                <div className="flex items-center justify-between gap-3 sm:block">
                  <h3 className="text-[15px] font-semibold tracking-tight text-white">{layer.name}</h3>
                  <span className="sm:hidden">
                    <StatusLabel status={layer.status} />
                  </span>
                </div>
                <p className="text-sm leading-relaxed text-white/60">{layer.body}</p>
                <span className="hidden sm:block">
                  <StatusLabel status={layer.status} />
                </span>
                <span className="hidden text-white/40 transition-colors group-hover:text-white sm:block">
                  {layer.href ? <Arrow /> : null}
                </span>
              </div>
            );
            const border = i > 0 ? "border-t border-white/10" : "";
            return layer.href ? (
              <Link className={cn("group block transition-colors hover:bg-white/[0.03]", border)} href={layer.href} key={layer.name}>
                {row}
              </Link>
            ) : (
              <div className={border} key={layer.name}>
                {row}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Why                                                                */
/* ------------------------------------------------------------------ */

const REASONS = [
  {
    title: "Any framework, any piece.",
    body: "Some tools only watch your agents. Others run them, but only inside their own stack. Cencori runs and watches agents from any framework, and doesn't ask you to rebuild.",
  },
  {
    title: "Control built into every run.",
    body: "Approvals, PII protection and the audit ledger are part of how a run executes, not a dashboard added afterwards. Built for teams that answer to regulators.",
  },
  {
    title: "Agents that pay for themselves.",
    body: "Usage is metered per user and charged through Cencori, so an agent can be a product with its own revenue from day one.",
  },
];

export function AgentsWhy() {
  return (
    <section className="px-4 pb-24 sm:pb-32">
      <div className="mx-auto max-w-6xl">
        <SectionHeading
          eyebrow="Why Cencori"
          title="More than a framework."
          body="A framework gets an agent working. Production needs everything around it."
        />
        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-3">
          {REASONS.map((reason) => (
            <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-6" key={reason.title}>
              <h3 className="text-base font-semibold tracking-tight text-white">{reason.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-white/60">{reason.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
