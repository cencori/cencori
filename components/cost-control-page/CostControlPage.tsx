import Image from "next/image";
import Link from "next/link";
import { codeToHtml } from "shiki";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { cn } from "@/lib/utils";
import { Cross, OUTER_CROSSES } from "@/components/agents-page/iso";

/*
 * /cost-control: the spend limits Cencori enforces, level by level
 * (organization, project, customer, request), each answering the same
 * questions: who it's for, what happens when it's reached, alerts, where to
 * set it. The /agents page's framed style. Every claim here maps to code:
 *   each request      max_cost_usd            lib/gateway/request-controls.ts
 *   each customer     installation/tenant     lib/embedded/budgets.ts
 *   each project      monthly spend cap       lib/budgets.ts
 *   organization      monthly spending cap    lib/billing/spending-cap.ts
 *   subagents         budget_limit, max_calls supabase/migrations/20260926_000003_*
 *   your customers    rate plans              lib/end-user-billing.ts
 *   reporting         /v1/usage, FOCUS export app/api/v1/usage/**
 * Docs with the same levels: content/docs/platform/cost-control.mdx
 */

async function Code({ code, lang, className }: { code: string; lang: string; className?: string }) {
  let html: string;
  try {
    html = await codeToHtml(code, { lang, themes: { light: "min-light", dark: "vesper" }, defaultColor: false });
  } catch {
    html = await codeToHtml(code, { lang: "text", themes: { light: "min-light", dark: "vesper" }, defaultColor: false });
  }
  return (
    <div
      className={cn("overflow-x-auto font-mono text-[12px] leading-[1.6] [&_pre]:!m-0 [&_pre]:!bg-transparent [&_pre]:!p-0", className)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function Frame({ children, first = false, last = false }: { children: React.ReactNode; first?: boolean; last?: boolean }) {
  return (
    <section className={cn("px-4 sm:px-9", last && "pb-24 sm:pb-32")}>
      <div className={cn("relative mx-auto max-w-7xl border border-black/10", !first && "border-t-0")}>
        {OUTER_CROSSES.filter(([, y]) => first || y !== "0%").map(([x, y]) => (
          <Cross key={`${x}-${y}`} x={x} y={y} />
        ))}
        {children}
      </div>
    </section>
  );
}

function Heading({ children, intro }: { children: React.ReactNode; intro?: string }) {
  return (
    <div className="border-b border-black/10 px-6 py-10 sm:px-8 sm:py-12">
      <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] text-balance sm:text-4xl">{children}</h2>
      {intro ? <p className="mt-4 max-w-2xl text-base leading-relaxed text-black/60">{intro}</p> : null}
    </div>
  );
}

function Actions({ dark = false }: { dark?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Link
        className={cn(
          "group inline-flex h-11 items-center gap-1.5 rounded-full pr-4 pl-5 text-sm font-medium transition-colors",
          dark ? "bg-white text-black hover:bg-white/85" : "bg-black text-white hover:bg-black/80",
        )}
        href={getConsoleUrl("/signup")}
      >
        Start building
        <HugeiconsIcon className="transition-transform duration-200 group-hover:translate-x-0.5" color="currentColor" icon={ArrowRight01Icon} size={16} strokeWidth={1.8} />
      </Link>
      <Link
        className={cn(
          "inline-flex h-11 items-center rounded-full border px-5 text-sm font-medium transition-colors",
          dark ? "border-white/30 hover:border-white/70" : "border-black/15 hover:border-black/40",
        )}
        href="/contact"
      >
        Book a demo
      </Link>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Hero() {
  return (
    <section className="px-4 pt-20 pb-24 sm:px-9 sm:pt-28 sm:pb-32">
      <div className="mx-auto grid max-w-7xl gap-8 lg:grid-cols-[1.4fr_1fr] lg:gap-x-16">
        <h1 className="text-4xl leading-[1.05] font-medium tracking-[-0.04em] text-balance sm:text-5xl lg:text-6xl">
          AI that can&apos;t spend money you didn&apos;t approve.
        </h1>
        <p className="max-w-md text-base leading-relaxed text-black/60 sm:text-lg lg:self-end">
          Spending limits for your whole organization, each project, each of your customers and every call. Set the
          ones you need, and see where every dollar goes.
        </p>
        <Actions />
      </div>
    </section>
  );
}

/* The four levels, drawn nested: each one sits inside the one above it. */

const NEST: { scope: string; line: string }[] = [
  { scope: "Organization", line: "Everything you spend, across every project." },
  { scope: "Project", line: "One app or environment, such as production." },
  { scope: "Customer", line: "One of your users, or one customer's agent." },
  { scope: "Request", line: "One call to a model." },
];

function Levels() {
  return (
    <Frame first>
      <Heading intro="Set a limit at any level. Each one is checked on its own, and whichever is reached first stops the spend.">
        Four levels, from your whole organization to one call.
      </Heading>
      <div className="p-6 sm:p-8">
        <NestedBox depth={0} />
      </div>
    </Frame>
  );
}

function NestedBox({ depth }: { depth: number }) {
  const level = NEST[depth];
  if (!level) return null;
  return (
    <div className={cn("border border-black/15 p-4 sm:p-6", depth === 0 ? "bg-white" : depth % 2 ? "bg-[#fbfbfb]" : "bg-white")}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <a className="text-lg font-medium tracking-tight underline-offset-4 hover:underline" href={`#${level.scope.toLowerCase()}`}>
          {level.scope}
        </a>
        <p className="text-[15px] text-black/60">{level.line}</p>
      </div>
      {NEST[depth + 1] ? (
        <div className="mt-4 sm:mt-6">
          <NestedBox depth={depth + 1} />
        </div>
      ) : null}
    </div>
  );
}

/* Every level answers the same questions, in the same order. */

type Fact = { label: string; value: React.ReactNode };
type Level = {
  id: string;
  scope: string;
  title: string;
  body: string;
  facts: Fact[];
  code?: { label: string; code: string; lang: string };
};

const Mono = ({ children }: { children: React.ReactNode }) => (
  <span className="font-mono text-[13px] text-black/80">{children}</span>
);

const LEVELS: Level[] = [
  {
    id: "organization",
    scope: "Organization",
    title: "One cap across every project.",
    body: "The most your organization pays for usage in a billing period, across all its projects. It counts what you pay beyond your plan's included usage.",
    facts: [
      { label: "For", value: "Everyone." },
      {
        label: "When it's reached",
        value: (
          <>
            Paid calls return <Mono>403 spending_cap_reached</Mono> until you raise the cap or the period ends. Calls on
            your own provider keys keep working, and raising the cap resumes paid calls straight away.
          </>
        ),
      },
      {
        label: "Alerts",
        value: (
          <>
            At 50, 80 and 100%: an email to owners and admins, and the <Mono>spending_cap.threshold</Mono> webhook.
          </>
        ),
      },
      {
        label: "Set it",
        value: (
          <>
            Billing → Spend limits, or <Mono>PUT /v1/billing/spending-cap</Mono>.
          </>
        ),
      },
    ],
    code: {
      label: "Cap the organization at $500",
      lang: "bash",
      code: `curl -X PUT https://api.cencori.com/v1/billing/spending-cap \\
  -H "Authorization: Bearer $CENCORI_API_KEY" \\
  -d '{ "cap_usd": 500 }'`,
    },
  },
  {
    id: "project",
    scope: "Project",
    title: "A budget and a cap for each project.",
    body: "Give each project a monthly budget to be warned against, and a spend cap that stops it. Keep an experiment from eating into production.",
    facts: [
      { label: "For", value: "Everyone." },
      {
        label: "When it's reached",
        value: (
          <>
            With the cap set to stop, paid calls return <Mono>402 spend_cap_reached</Mono> until you raise it or the
            month ends. Left as advisory, you&apos;re only alerted.
          </>
        ),
      },
      {
        label: "Alerts",
        value: (
          <>
            At 50, 80 and 100% of the budget: an email, and the <Mono>cost.threshold</Mono> webhook.
          </>
        ),
      },
      { label: "Set it", value: "Project settings → Budget. Every project's cap is also listed in Billing → Spend limits." },
    ],
  },
  {
    id: "customer",
    scope: "Customer",
    title: "Limits for each of your users.",
    body: "Put each user of your app on a plan with daily and monthly limits on dollars, tokens and requests, a rate per minute, and the models they may use. Name the user in each request and Cencori keeps count.",
    facts: [
      { label: "For", value: "Anyone with users of their own, whether or not they use agents." },
      {
        label: "When it's reached",
        value: (
          <>
            Requests return <Mono>429 end_user_quota_exceeded</Mono> with a <Mono>Retry-After</Mono> header. Or let them
            through: you choose per plan.
          </>
        ),
      },
      { label: "Alerts", value: "Overages are flagged in your dashboard, and each user's usage is recorded, ready to bill with your own prices." },
      {
        label: "Set it",
        value: (
          <>
            Models → Revenue → Plans, or <Mono>/v1/rate-plans</Mono> and <Mono>/v1/end-users</Mono>.
          </>
        ),
      },
    ],
    code: {
      label: "Name the user on each call",
      lang: "ts",
      code: `// Any OpenAI-compatible client pointed at Cencori
await client.chat.completions.create({
  model: 'gpt-5',
  messages,
  user: 'user_8412', // counted against their plan
});`,
    },
  },
  {
    id: "agents",
    scope: "Customer · agents",
    title: "A budget for each customer's agent.",
    body: "Give every customer's agent its own budget, monthly or over a rolling window. It's checked before every run, every message and every step where the agent calls a tool, so a long run stops when the budget does.",
    facts: [
      { label: "For", value: "Anyone running agents for their customers." },
      {
        label: "When it's reached",
        value: (
          <>
            Pause the customer until you resume them, or refuse their requests with <Mono>402 budget_exceeded</Mono>{" "}
            until the budget resets.
          </>
        ),
      },
      {
        label: "Alerts",
        value: (
          <>
            The <Mono>budget.pause</Mono> webhook when a customer is paused.
          </>
        ),
      },
      {
        label: "Set it",
        value: (
          <>
            The agent&apos;s Customers page, or <Mono>PATCH /v1/agent-installations/:id</Mono>.
          </>
        ),
      },
    ],
    code: {
      label: "$25 a month for one customer",
      lang: "ts",
      code: `await cencori.installations.update(installationId, {
  budget: {
    max_spend_usd: 25,
    window: 'calendar_month',
    action: 'pause', // or 'alert': refuse, don't pause
  },
});`,
    },
  },
  {
    id: "request",
    scope: "Request",
    title: "A ceiling on one call.",
    body: "Send max_cost_usd with a request. If the call costs more, you get an error instead of its answer: a clean signal for a loop to stop before it makes the next call.",
    facts: [
      { label: "For", value: "Everyone, especially code that calls models in a loop." },
      {
        label: "When it's reached",
        value: (
          <>
            The request returns <Mono>402 budget_exceeded</Mono>. The call that crossed the line is still billed.
          </>
        ),
      },
      { label: "Alerts", value: "None: the error is the signal." },
      {
        label: "Set it",
        value: (
          <>
            <Mono>max_cost_usd</Mono> in the request body.
          </>
        ),
      },
    ],
  },
];

async function LevelSection({ level }: { level: Level }) {
  return (
    <Frame>
      <div className="scroll-mt-24 grid lg:grid-cols-[1fr_1.2fr]" id={level.id}>
        <div className="border-b border-black/10 p-6 sm:p-8 lg:border-r lg:border-b-0">
          <p className="font-mono text-[11px] tracking-wide text-black/40 uppercase">{level.scope}</p>
          <h2 className="mt-4 text-2xl leading-[1.15] font-medium tracking-[-0.03em] text-balance sm:text-3xl">{level.title}</h2>
          <p className="mt-4 max-w-md text-[15px] leading-relaxed text-black/60">{level.body}</p>
          {level.code ? (
            <div className="mt-8 border border-black/10 bg-[#fbfbfb] p-5">
              <p className="mb-3 font-mono text-[11px] tracking-wide text-black/40 uppercase">{level.code.label}</p>
              <Code code={level.code.code} lang={level.code.lang} />
            </div>
          ) : null}
        </div>
        <dl className="divide-y divide-black/10">
          {level.facts.map((fact) => (
            <div className="grid gap-1 p-6 sm:grid-cols-[10rem_1fr] sm:gap-6 sm:p-8" key={fact.label}>
              <dt className="text-sm font-medium">{fact.label}</dt>
              <dd className="text-[15px] leading-relaxed text-black/60">{fact.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Frame>
  );
}

function MidRun() {
  return (
    <Frame>
      <Heading>Checked while the agent runs, not after.</Heading>
      <div className="grid gap-px bg-black/10 lg:grid-cols-3">
        {[
          {
            title: "Most caps check once",
            body: "A limit checked when a request starts lets the call that crosses it run to the end. An agent can take dozens of steps in one run.",
          },
          {
            title: "Cencori checks every step",
            body: "A customer's budget is checked again before each step where the agent calls a tool, so the run stops when the money does.",
          },
          {
            title: "Everywhere the agent runs",
            body: "On scheduled runs, your website and WhatsApp, and on handoffs between agents: each handoff has its own limit on spend and on calls.",
          },
        ].map((item) => (
          <div className="bg-white p-6 sm:p-8" key={item.title}>
            <h3 className="text-lg font-medium tracking-tight">{item.title}</h3>
            <p className="mt-2 text-[15px] leading-relaxed text-black/60">{item.body}</p>
          </div>
        ))}
      </div>
    </Frame>
  );
}

const VISIBILITY: { title: string; body: string }[] = [
  { title: "Cost by anything", body: "Break spend down by project, API key, customer, agent, model or day." },
  { title: "Exports", body: "Read usage through the API, download it as CSV, or export it in the FinOps Foundation's FOCUS format." },
  { title: "Low credit", body: "Hear when your credit balance drops to a level you choose, by email and the credits.low webhook." },
];

function SeeWhereItGoes() {
  return (
    <Frame>
      <Heading>See where every dollar goes.</Heading>
      <ul className="grid grid-cols-1 gap-px bg-black/10 lg:grid-cols-3">
        {VISIBILITY.map((item) => (
          <li className="bg-white p-6 sm:p-8" key={item.title}>
            <h3 className="text-lg font-medium tracking-tight">{item.title}</h3>
            <p className="mt-2 text-[15px] leading-relaxed text-black/60">{item.body}</p>
          </li>
        ))}
      </ul>
      <div className="border-t border-black/10 px-6 py-5 sm:px-8">
        <Link className="text-sm font-medium underline-offset-4 hover:underline" href="/docs/platform/cost-control">
          Read the cost control docs →
        </Link>
      </div>
    </Frame>
  );
}

export const COST_FAQS: { q: string; a: string }[] = [
  {
    q: "Do I need to use agents?",
    a: "No. The organization cap, project caps, limits for your users and the per-request ceiling all work on plain model calls. Agent budgets add one more level if you run agents.",
  },
  {
    q: "Which limit applies first?",
    a: "Each level is checked on its own. Whichever is reached first stops the spend, so a customer's budget can stop them while the project carries on.",
  },
  {
    q: "Is a cap a hard stop or just an alert?",
    a: "The organization cap stops paid calls. A project cap stops them or only alerts, as you choose. Limits for your users block or let requests through, per plan. A customer's agent budget pauses the customer or refuses their requests.",
  },
  {
    q: "Do calls on my own provider keys count?",
    a: "They keep working when your organization reaches its cap, so a cap never takes down traffic you pay your provider for directly.",
  },
  {
    q: "How do I resume a paused customer?",
    a: "Raise or remove their budget on the agent's Customers page and save. That resumes them. You can do the same through the API.",
  },
  {
    q: "Can I see what each customer costs me?",
    a: "Yes. Usage is broken down by project, API key, customer, agent, model and day, in the dashboard and through the API.",
  },
];

const FAQ_SCHEMA = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: COST_FAQS.map((faq) => ({ "@type": "Question", name: faq.q, acceptedAnswer: { "@type": "Answer", text: faq.a } })),
};

function Faq() {
  return (
    <Frame>
      <Heading>Questions, answered.</Heading>
      <script dangerouslySetInnerHTML={{ __html: JSON.stringify(FAQ_SCHEMA).replace(/</g, "\\u003c") }} type="application/ld+json" />
      <div className="divide-y divide-black/10">
        {COST_FAQS.map((faq) => (
          <details className="group px-6 sm:px-8" key={faq.q}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-[17px] font-medium tracking-tight [&::-webkit-details-marker]:hidden">
              {faq.q}
              <span aria-hidden className="relative size-3.5 shrink-0 text-black/50 transition-transform duration-200 group-open:rotate-45">
                <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-current" />
                <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-current" />
              </span>
            </summary>
            <p className="max-w-3xl pb-6 text-[15px] leading-relaxed text-black/60">{faq.a}</p>
          </details>
        ))}
      </div>
    </Frame>
  );
}

// Photo: the /agents page's closing image (Ines M on Pexels), so the two pages close alike.
const BACKGROUND = "/brand/agents-cta.jpg";

function Cta() {
  return (
    <Frame last>
      <div className="relative -mx-px -mt-px -mb-px grid min-h-[22rem] content-end gap-8 overflow-hidden px-6 pt-24 pb-8 text-white sm:px-8 sm:pb-10 lg:min-h-[28rem] lg:grid-cols-[1.4fr_1fr] lg:items-end lg:gap-x-16">
        <Image alt="" className="object-cover" fill sizes="(min-width: 1280px) 1280px, 100vw" src={BACKGROUND} />
        <div className="relative">
          <h2 className="text-4xl leading-[1.05] font-medium tracking-[-0.04em] text-balance sm:text-5xl">
            Ship agents without the surprise bill.
          </h2>
          <p className="mt-5 max-w-md text-base leading-relaxed text-white/70 sm:text-lg">
            Start free, set your limits in minutes, or talk to us about controls for your team.
          </p>
        </div>
        <div className="relative lg:flex lg:justify-end">
          <Actions dark />
        </div>
      </div>
    </Frame>
  );
}

export function CostControlPage() {
  return (
    <div className="bg-background font-inter text-foreground">
      <Hero />
      <Levels />
      {LEVELS.map((level) => (
        <LevelSection key={level.id} level={level} />
      ))}
      <MidRun />
      <SeeWhereItGoes />
      <Faq />
      <Cta />
    </div>
  );
}
