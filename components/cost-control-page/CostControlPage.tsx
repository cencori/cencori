import Image from "next/image";
import Link from "next/link";
import { codeToHtml } from "shiki";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { cn } from "@/lib/utils";
import { Cross, OUTER_CROSSES } from "@/components/agents-page/iso";

/*
 * /infrastructure/cost-control: the spend limits Cencori enforces, in the
 * /agents page's framed style. Every claim here maps to code:
 *   each request      max_cost_usd            lib/gateway/request-controls.ts
 *   each customer     installation/tenant     lib/embedded/budgets.ts
 *   each project      monthly spend cap       lib/budgets.ts
 *   organization      monthly spending cap    lib/billing/spending-cap.ts
 *   subagents         budget_limit, max_calls supabase/migrations/20260926_000003_*
 *   your customers    rate plans              lib/end-user-billing.ts
 *   reporting         /v1/usage, FOCUS export app/api/v1/usage/**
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
          Limits on every request, every customer, every project and your whole organization, checked before the
          money is spent. Then bill each customer for what they used.
        </p>
        <Actions />
      </div>
    </section>
  );
}

const LIMITS: { scope: string; title: string; body: string }[] = [
  {
    scope: "Each request",
    title: "A price ceiling on one call",
    body: "Send max_cost_usd with a request to set the most that one call may cost.",
  },
  {
    scope: "Each customer",
    title: "A budget for every customer's agent",
    body: "Monthly or over a rolling window. When it's reached, pause that customer or refuse their requests until it resets.",
  },
  {
    scope: "Each project",
    title: "A monthly spend cap",
    body: "Paid calls stop at the cap. Email and webhook alerts go out at 50, 80 and 100% of your monthly budget.",
  },
  {
    scope: "Your organization",
    title: "One cap across every project",
    body: "Owners and admins hear at 50, 80 and 100%. Calls on your own provider keys keep working.",
  },
];

const QUARTER_CROSSES: [x: string, y: string][] = ["25%", "50%", "75%"].flatMap((x): [string, string][] => [
  [x, "0%"],
  [x, "100%"],
]);

function Limits() {
  return (
    <Frame first>
      <Heading intro="Each limit stands on its own. Whichever is reached first stops the spend.">Four limits, checked on every call.</Heading>
      <div className="relative">
        {QUARTER_CROSSES.map(([x, y]) => (
          <Cross desktopOnly key={`${x}-${y}`} x={x} y={y} />
        ))}
        <ul className="grid grid-cols-1 gap-px bg-black/10 sm:grid-cols-2 lg:grid-cols-4">
          {LIMITS.map((limit) => (
            <li className="bg-white p-6 sm:p-8" key={limit.scope}>
              <p className="font-mono text-[11px] tracking-wide text-black/40 uppercase">{limit.scope}</p>
              <h3 className="mt-3 text-lg font-medium tracking-tight">{limit.title}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-black/60">{limit.body}</p>
            </li>
          ))}
        </ul>
      </div>
    </Frame>
  );
}

const BUDGET_CODE = `// The most one customer's agent can cost you each month
await cencori.installations.update(installationId, {
  budget: {
    max_spend_usd: 25,
    window: 'calendar_month',
    action: 'pause', // or 'alert': refuse requests, don't pause
  },
});`;

const REFUSAL_CODE = `HTTP/1.1 402 Payment Required

{
  "error": {
    "code": "budget_exceeded",
    "message": "installation spend budget exceeded (spent $25.03 of $25.00)"
  }
}`;

async function MidRun() {
  return (
    <Frame>
      <Heading>Checked while the agent runs, not after.</Heading>
      <div className="grid lg:grid-cols-2">
        <div className="space-y-5 border-b border-black/10 p-6 text-[15px] leading-relaxed text-black/60 sm:p-8 lg:border-r lg:border-b-0">
          <p>
            Most spending limits are checked when a request starts, so the call that crosses the line still runs to
            the end. An agent can take dozens of steps in one run, and each one costs money.
          </p>
          <p>
            Cencori checks a customer&apos;s budget before every run, every message and every step where the agent
            calls a tool. A long run stops when the budget does, not after it.
          </p>
          <p>
            It holds on scheduled runs, on your website and on WhatsApp, and when one agent hands work to another:
            each handoff has its own limit on what it can spend and how many calls it can make.
          </p>
          <p>
            Set budgets in the console, from each agent&apos;s Customers page, or through the API. When a customer
            is paused, you get a <span className="font-mono text-[13px] text-black/80">budget.pause</span> webhook.
          </p>
        </div>
        <div className="divide-y divide-black/10 bg-[#fbfbfb]">
          <div className="p-6 sm:p-8">
            <p className="mb-3 font-mono text-[11px] tracking-wide text-black/40 uppercase">Set a budget</p>
            <Code code={BUDGET_CODE} lang="ts" />
          </div>
          <div className="p-6 sm:p-8">
            <p className="mb-3 font-mono text-[11px] tracking-wide text-black/40 uppercase">When it&apos;s reached</p>
            <Code code={REFUSAL_CODE} lang="http" />
          </div>
        </div>
      </div>
    </Frame>
  );
}

const BILLING: { title: string; body: string }[] = [
  { title: "Rate plans", body: "Daily and monthly limits on tokens, requests and dollars for each of your users, plus the models they may use." },
  { title: "Your prices", body: "Add a markup or a flat price per request. Usage is metered per user, ready for your own invoices." },
  { title: "Block or warn", body: "When a user goes over, refuse the request or let it through. You choose, per plan." },
];

function BillYourCustomers() {
  return (
    <Frame>
      <Heading intro="Caps protect your margin. Rate plans turn the same usage into revenue.">
        Charge your customers for what they use.
      </Heading>
      <ul className="grid grid-cols-1 gap-px bg-black/10 lg:grid-cols-3">
        {BILLING.map((item) => (
          <li className="bg-white p-6 sm:p-8" key={item.title}>
            <h3 className="text-lg font-medium tracking-tight">{item.title}</h3>
            <p className="mt-2 text-[15px] leading-relaxed text-black/60">{item.body}</p>
          </li>
        ))}
      </ul>
    </Frame>
  );
}

const VISIBILITY: { title: string; body: string }[] = [
  { title: "Cost by anything", body: "Break spend down by customer, agent, model or day, or by your own tags on each request." },
  { title: "Exports", body: "Pull usage through the API or export it in the FinOps Foundation's FOCUS format for your cost tools." },
  { title: "Alerts", body: "Hear when credits run low and as each cap fills, by email and by webhook to your own systems." },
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
    </Frame>
  );
}

export const COST_FAQS: { q: string; a: string }[] = [
  {
    q: "Is a cap a hard stop or just an alert?",
    a: "Your choice for customer budgets: pause the customer, or refuse their requests until the budget resets. Project and organization caps stop paid calls. Alerts go out before you get there.",
  },
  {
    q: "What happens to a run that's already going?",
    a: "The budget is checked again before each step where the agent calls a tool, so the run stops instead of finishing on money you didn't approve.",
  },
  {
    q: "Do calls on my own provider keys count?",
    a: "Calls on your own provider keys keep working when your organization reaches its cap, so a cap never takes down traffic you pay for yourself.",
  },
  {
    q: "How do I resume a paused customer?",
    a: "Raise or remove their budget on the agent's Customers page and save. That resumes them. You can do the same through the API.",
  },
  {
    q: "Can I see what each customer costs me?",
    a: "Yes. Usage is broken down by customer, agent, model and day, and you can tag requests with your own labels.",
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
      <Limits />
      <MidRun />
      <BillYourCustomers />
      <SeeWhereItGoes />
      <Faq />
      <Cta />
    </div>
  );
}
