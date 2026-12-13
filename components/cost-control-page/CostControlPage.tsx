import Image from "next/image";
import Link from "next/link";
import { codeToHtml } from "shiki";
import {
    ArrowRight01Icon,
    Calendar03Icon,
    Cancel01Icon,
    GitForkIcon,
    Globe02Icon,
    PauseIcon,
    PlayIcon,
    Tick02Icon,
    WhatsappIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { cn } from "@/lib/utils";
import { BlurWords, HeroPills, Reveal, Walkthrough, type Pill, type WalkthroughStep } from "./CostControlMotion";
import styles from "./CostControlPage.module.css";

/*
 * /cost-control: the spend limits Cencori enforces, level by level. Every
 * claim maps to code:
 *   organization      spending cap            lib/billing/spending-cap.ts
 *   project           monthly budget and cap  lib/budgets.ts
 *   your users        rate plans              lib/end-user-billing.ts
 *   customers' agents installation/tenant     lib/embedded/budgets.ts
 *   subagents         budget_limit, max_calls supabase/migrations/20260926_000003_*
 *   each request      max_cost_usd            lib/gateway/request-controls.ts
 *   reporting         /v1/usage, FOCUS export app/api/v1/usage/**
 * Docs with the same levels: content/docs/platform/cost-control.mdx
 * Moving parts: ./CostControlMotion.tsx.
 */

const PAGE_BG = "#FFFFFF";
const INK = "text-[#1D242D]";

async function Code({ code, lang }: { code: string; lang: string }) {
    const html = await codeToHtml(code, { lang, themes: { light: "min-light", dark: "vesper" }, defaultColor: false });
    return (
        <div
            className="overflow-x-auto font-mono text-[12px] leading-[1.65] [&_pre]:!m-0 [&_pre]:!bg-transparent [&_pre]:!p-0"
            dangerouslySetInnerHTML={{ __html: html }}
        />
    );
}

function Mono({ children }: { children: React.ReactNode }) {
    return <code className="font-mono text-[12.5px] text-black/80">{children}</code>;
}

function Actions({ dark = false, center = false }: { dark?: boolean; center?: boolean }) {
    return (
        <div className={cn("flex flex-wrap items-center gap-x-6 gap-y-3", center && "justify-center")}>
            <Link
                className={cn(
                    "group inline-flex h-10 items-center gap-1.5 rounded-full pr-4 pl-5 text-sm font-medium transition-colors duration-200",
                    dark ? "bg-white text-[#1D242D] hover:bg-white/85" : "bg-[#1D242D] text-white hover:bg-black",
                )}
                href={getConsoleUrl("/signup")}
            >
                Start building
                <HugeiconsIcon className="transition-transform duration-200 group-hover:translate-x-0.5" color="currentColor" icon={ArrowRight01Icon} size={15} strokeWidth={1.8} />
            </Link>
            <Link
                className={cn("group inline-flex items-center gap-1 text-sm font-medium transition-colors", dark ? "text-white/80 hover:text-white" : "text-black/70 hover:text-black")}
                href="/docs/platform/cost-control"
            >
                Read the docs
                <HugeiconsIcon className="transition-transform duration-200 group-hover:translate-x-0.5" color="currentColor" icon={ArrowRight01Icon} size={14} strokeWidth={1.8} />
            </Link>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Hero */

const PILLS: Pill[] = [
    { label: "acme · agent run", amount: "$0.42", tone: "ok", left: "4%", top: "12%", delay: 0, duration: 11 },
    { label: "Project cap", amount: "80%", note: "Alert sent", tone: "warn", right: "6%", top: "9%", delay: 1.6, duration: 12 },
    { label: "user_8412", amount: "429", note: "Over plan", tone: "stop", right: "-3%", top: "44%", delay: 3.2, duration: 10 },
    { label: "Customer paused", amount: "$25.00", tone: "pause", left: "-3%", top: "52%", delay: 4.6, duration: 12 },
    { label: "Tool call checked", amount: "$0.03", tone: "ok", right: "14%", top: "85%", delay: 6.2, duration: 11 },
    { label: "max_cost_usd", amount: "402", note: "Stopped", tone: "stop", left: "10%", top: "87%", delay: 7.4, duration: 10 },
    { label: "Organization", amount: "$412 of $500", tone: "ok", left: "38%", top: "3%", delay: 8.8, duration: 12 },
    { label: "WhatsApp reply", amount: "$0.01", tone: "ok", right: "0%", top: "68%", delay: 9.8, duration: 11 },
];

function Hero() {
    return (
        <section className="relative overflow-hidden px-4 sm:px-9">
            <div className="relative mx-auto flex min-h-[640px] max-w-[1180px] flex-col items-center justify-center py-28 text-center sm:min-h-[720px]">
                <HeroPills pills={PILLS} />
                <p className="relative text-[13px] text-black/50">Cost control</p>
                <h1 className={cn("relative mt-5 max-w-3xl text-[44px] leading-[1.04] font-light tracking-[-0.045em] text-balance sm:text-6xl lg:text-[76px]", INK)}>
                    AI that can&apos;t spend money you didn&apos;t approve.
                </h1>
                <p className="relative mt-6 max-w-lg text-base leading-relaxed text-black/55 sm:text-[17px]">
                    Spending limits for your organization, each project, each customer and every call.
                </p>
                <div className="relative mt-9">
                    <Actions center />
                </div>
            </div>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* Panels: one small product view per level */

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
    return (
        <div className={cn("mx-auto w-full max-w-[440px] rounded-xl bg-white p-5 text-[12px] text-black/70 shadow-[0_1px_2px_rgba(0,0,0,0.05),0_24px_48px_-24px_rgba(0,0,0,0.25)] ring-1 ring-black/[0.04]", className)}>
            {children}
        </div>
    );
}

function Bar({ value, tone = "ink" }: { value: number; tone?: "ink" | "warn" | "stop" | "ok" }) {
    const color = { ink: "bg-[#1D242D]", warn: "bg-amber-500", stop: "bg-red-500", ok: "bg-emerald-500" }[tone];
    return (
        <div className="h-1.5 overflow-hidden rounded-full bg-black/[0.06]">
            <div className={cn("h-full rounded-full", color, styles.fill)} style={{ width: `${Math.min(100, value)}%` }} />
        </div>
    );
}

function Status({ tone, children }: { tone: "ok" | "warn" | "stop" | "muted"; children: React.ReactNode }) {
    const tones = {
        ok: "bg-emerald-50 text-emerald-700",
        warn: "bg-amber-50 text-amber-700",
        stop: "bg-red-50 text-red-700",
        muted: "bg-black/[0.04] text-black/55",
    };
    return <span className={cn("rounded-md px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap", tones[tone])}>{children}</span>;
}

function Check({ tone = "ok" }: { tone?: "ok" | "stop" | "pause" | "muted" }) {
    const map = {
        ok: { icon: Tick02Icon, cls: "bg-emerald-50 text-emerald-600" },
        stop: { icon: Cancel01Icon, cls: "bg-red-50 text-red-600" },
        pause: { icon: PauseIcon, cls: "bg-black/[0.06] text-black/70" },
        muted: { icon: PlayIcon, cls: "bg-black/[0.04] text-black/40" },
    }[tone];
    return (
        <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full", map.cls)}>
            <HugeiconsIcon color="currentColor" icon={map.icon} size={11} strokeWidth={2.2} />
        </span>
    );
}

function OrganizationPanel() {
    return (
        <Card>
            <div className="flex items-center justify-between">
                <p className="font-medium text-black/85">Organization cap</p>
                <p className="text-black/40">This billing period</p>
            </div>
            <p className={cn("mt-5 text-[34px] leading-none font-light tracking-[-0.03em] tabular-nums", INK)}>
                $412.80 <span className="text-[15px] tracking-normal text-black/35">of $500.00</span>
            </p>
            <div className="relative mt-5">
                <Bar value={82.5} />
                {[50, 80, 100].map((mark) => (
                    <span key={mark} className="absolute top-3 -translate-x-1/2 text-[10px] text-black/35 tabular-nums" style={{ left: `${mark === 100 ? 97 : mark}%` }}>
                        {mark}%
                    </span>
                ))}
            </div>
            <ul className="mt-9 space-y-2.5">
                <li className="flex items-center gap-2.5"><Check /> Alert at 50%: email and <Mono>spending_cap.threshold</Mono></li>
                <li className="flex items-center gap-2.5"><Check /> Alert at 80%</li>
                <li className="flex items-center gap-2.5 text-black/40"><Check tone="muted" /> At 100%: paid calls return <Mono>403</Mono></li>
            </ul>
            <p className="mt-5 border-t border-black/[0.06] pt-4 text-black/45">Calls on your own provider keys keep working.</p>
        </Card>
    );
}

const PROJECT_ROWS = [
    { name: "production", spent: "$1,204", cap: "$2,000", value: 60, tone: "ink" as const, status: <Status tone="muted">Hard stop</Status> },
    { name: "staging", spent: "$96", cap: "$100", value: 96, tone: "warn" as const, status: <Status tone="warn">Alerts only</Status> },
    { name: "experiments", spent: "$50", cap: "$50", value: 100, tone: "stop" as const, status: <Status tone="stop">Stopped · 402</Status> },
];

function ProjectPanel() {
    return (
        <Card>
            <div className="flex items-center justify-between">
                <p className="font-medium text-black/85">Projects</p>
                <p className="text-black/40">This month</p>
            </div>
            <ul className="mt-4 divide-y divide-black/[0.06]">
                {PROJECT_ROWS.map((row) => (
                    <li key={row.name} className="py-3.5">
                        <div className="mb-2 flex items-center justify-between gap-3">
                            <span className="font-medium text-black/80">{row.name}</span>
                            <span className="flex items-center gap-2.5">
                                <span className="tabular-nums text-black/50">{row.spent} <span className="text-black/30">/ {row.cap}</span></span>
                                {row.status}
                            </span>
                        </div>
                        <Bar value={row.value} tone={row.tone} />
                    </li>
                ))}
            </ul>
            <p className="mt-2 text-black/45">Budget alerts at 50, 80 and 100%, by email and <Mono>cost.threshold</Mono>.</p>
        </Card>
    );
}

function CustomerPanel() {
    return (
        <Card>
            <div className="flex items-center justify-between">
                <div>
                    <p className="font-mono text-[12px] text-black/85">user_8412</p>
                    <p className="mt-0.5 text-black/40">Plan: Pro</p>
                </div>
                <Status tone="stop">Over plan</Status>
            </div>
            <div className="mt-5 space-y-4">
                {[
                    { label: "Spend today", value: "$5.00 / $5.00", pct: 100, tone: "stop" as const },
                    { label: "Tokens this month", value: "1.8M / 2M", pct: 90, tone: "ink" as const },
                    { label: "Requests per minute", value: "41 / 60", pct: 68, tone: "ink" as const },
                ].map((row) => (
                    <div key={row.label}>
                        <div className="mb-1.5 flex justify-between"><span>{row.label}</span><span className="tabular-nums text-black/50">{row.value}</span></div>
                        <Bar value={row.pct} tone={row.tone} />
                    </div>
                ))}
            </div>
            <div className="mt-5 rounded-lg bg-[#F6F6F3] px-3.5 py-3 font-mono text-[11.5px] leading-relaxed">
                <p className="text-black/40">Next request</p>
                <p className="text-red-600">429 end_user_quota_exceeded</p>
            </div>
        </Card>
    );
}

const RUN_STEPS: { label: string; cost?: string; tone: "ok" | "stop" | "pause" }[] = [
    { label: "Run started · budget checked", tone: "ok" },
    { label: "search_orders", cost: "$0.18", tone: "ok" },
    { label: "lookup_refund", cost: "$0.22", tone: "ok" },
    { label: "send_email · budget reached", tone: "stop" },
    { label: "Customer paused · budget.pause sent", tone: "pause" },
];

function AgentsPanel() {
    return (
        <Card>
            <div className="flex items-center justify-between">
                <div>
                    <p className="font-medium text-black/85">Acme Co · Support agent</p>
                    <p className="mt-0.5 text-black/40">Budget: $25.00 a month</p>
                </div>
                <span className="tabular-nums text-black/50">$25.00 spent</span>
            </div>
            <div className="mt-4"><Bar value={100} tone="stop" /></div>
            <ol className="relative mt-5 space-y-3.5 before:absolute before:top-2 before:bottom-2 before:left-[9.5px] before:w-px before:bg-black/[0.08]">
                {RUN_STEPS.map((step) => (
                    <li key={step.label} className="relative flex items-center gap-3">
                        <Check tone={step.tone} />
                        <span className={cn("flex-1", step.tone === "stop" && "text-red-600", step.tone === "pause" && "font-medium text-black/85")}>{step.label}</span>
                        {step.cost ? <span className="tabular-nums text-black/45">{step.cost}</span> : null}
                    </li>
                ))}
            </ol>
        </Card>
    );
}

async function RequestPanel() {
    return (
        <Card className="space-y-4">
            <div>
                <p className="mb-2.5 text-black/40">Request</p>
                <Code
                    lang="ts"
                    code={`await client.chat.completions.create({
  model: 'gpt-5',
  messages,
  max_cost_usd: 0.05,
});`}
                />
            </div>
            <div className="rounded-lg bg-[#F6F6F3] px-3.5 py-3">
                <p className="mb-2 text-black/40">Response</p>
                <p className="font-mono text-[12px] text-red-600">402 budget_exceeded</p>
            </div>
            <p className="text-black/45">The call that crossed the line is still billed.</p>
        </Card>
    );
}

/* ------------------------------------------------------------------ */
/* The five levels */

type Level = {
    id: string;
    scope: string;
    title: string;
    body: string;
    tint: string;
    facts: { label: string; value: React.ReactNode }[];
    panel: React.ReactNode;
};

const LEVELS: Level[] = [
    {
        id: "organization",
        scope: "Organization",
        title: "One cap across every project.",
        body: "The most your organization pays for usage each billing period.",
        tint: "#ECE9E1",
        facts: [
            { label: "When reached", value: <>Paid calls return <Mono>403 spending_cap_reached</Mono>. Your own provider keys keep working.</> },
            { label: "Alerts", value: <>Email and <Mono>spending_cap.threshold</Mono> at 50, 80 and 100%.</> },
            { label: "Set it", value: <>Cost control, or <Mono>PUT /v1/billing/spending-cap</Mono>.</> },
        ],
        panel: <OrganizationPanel />,
    },
    {
        id: "project",
        scope: "Project",
        title: "A budget and a cap per project.",
        body: "Get warned at a budget, stopped at a cap. Keep experiments from eating into production.",
        tint: "#E3E7E0",
        facts: [
            { label: "When reached", value: <>Paid calls return <Mono>402 spend_cap_reached</Mono>, or you&apos;re only alerted. Your choice.</> },
            { label: "Alerts", value: <>Email and <Mono>cost.threshold</Mono> at 50, 80 and 100%.</> },
            { label: "Set it", value: "Cost control." },
        ],
        panel: <ProjectPanel />,
    },
    {
        id: "customer",
        scope: "Your users",
        title: "Limits for each of your users.",
        body: "Daily and monthly limits on dollars, tokens and requests, and which models each user may call. Name the user on each request.",
        tint: "#E7E4EA",
        facts: [
            { label: "When reached", value: <><Mono>429 end_user_quota_exceeded</Mono>, or let it through. Per plan.</> },
            { label: "Alerts", value: "Overages flagged in your dashboard." },
            { label: "Set it", value: <>Revenue → Plans, or <Mono>/v1/rate-plans</Mono>.</> },
        ],
        panel: <CustomerPanel />,
    },
    {
        id: "agents",
        scope: "Your agents' customers",
        title: "A budget for each customer's agent.",
        body: "Checked before every run, message and tool call, so a long run stops when the budget does.",
        tint: "#EEE4DA",
        facts: [
            { label: "When reached", value: <>Pause the customer, or refuse with <Mono>402 budget_exceeded</Mono> until it resets.</> },
            { label: "Alerts", value: <><Mono>budget.pause</Mono> when a customer is paused.</> },
            { label: "Set it", value: <>Cost control, or <Mono>PATCH /v1/agent-installations/:id</Mono>.</> },
        ],
        panel: <AgentsPanel />,
    },
    {
        id: "request",
        scope: "Each request",
        title: "A ceiling on one call.",
        body: "A call that costs more returns an error, so your loop stops.",
        tint: "#E2E5E9",
        facts: [
            { label: "When reached", value: <><Mono>402 budget_exceeded</Mono>. That call is still billed.</> },
            { label: "Set it", value: <><Mono>max_cost_usd</Mono> in the request.</> },
        ],
        panel: <RequestPanel />,
    },
];

function Statement() {
    return (
        <section className="px-4 py-28 sm:px-9 sm:py-36">
            <BlurWords
                className={cn("mx-auto max-w-[920px] text-center text-[32px] leading-[1.15] font-light tracking-[-0.035em] sm:text-[44px] lg:text-[52px]", INK)}
                text="Your organization, each project, each of your users, every customer's agent and every call. Set a limit at any level. Whichever is reached first stops spending."
            />
        </section>
    );
}

function Levels() {
    const steps: WalkthroughStep[] = LEVELS.map((level, index) => ({
        id: level.id,
        number: String(index + 1).padStart(2, "0"),
        tint: level.tint,
        panel: level.panel,
        content: (
            <div className="mt-2">
                <p className="text-[13px] text-black/45">{level.scope}</p>
                <h3 className={cn("mt-2 text-[28px] leading-[1.12] font-light tracking-[-0.03em] text-balance sm:text-[32px]", INK)}>{level.title}</h3>
                <p className="mt-3 max-w-md text-[15px] leading-relaxed text-black/55">{level.body}</p>
                <dl className="mt-7 max-w-md divide-y divide-black/[0.07] border-y border-black/[0.07]">
                    {level.facts.map((fact) => (
                        <div key={fact.label} className="grid grid-cols-[7.5rem_1fr] gap-4 py-3 text-[13.5px] leading-relaxed">
                            <dt className="text-black/40">{fact.label}</dt>
                            <dd className="text-black/70">{fact.value}</dd>
                        </div>
                    ))}
                </dl>
            </div>
        ),
    }));

    return (
        <section className="px-4 sm:px-9">
            <div className="mx-auto max-w-[1180px]">
                <Reveal>
                    <h2 className={cn("text-[40px] leading-[1.05] font-light tracking-[-0.04em] sm:text-[56px]", INK)}>Five levels. One rule.</h2>
                </Reveal>
                <Walkthrough steps={steps} />
            </div>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* A customer story. Vbox's saving came from moving its calls to Cencori,
   not from a cap, so it's told as what it cost them, nothing more.
   Source: lib/stories.ts (slug "vbox"). */

/* Vbox's logo, drawn from public/stories/vbox-mark.jpg: a rounded square with
   five bars cut out of it, then the wordmark. */
function VboxLogo() {
    const bars = [
        { x: 17, end: 45 },
        { x: 34, end: 55 },
        { x: 50, end: 70 },
        { x: 67, end: 55 },
        { x: 84, end: 45 },
    ];
    return (
        <span className="inline-flex items-center gap-2.5" aria-label="Vbox" role="img">
            <svg aria-hidden className="size-8" viewBox="0 0 100 100">
                <mask id="vbox-bars">
                    <rect fill="white" height="100" rx="24" width="100" />
                    {bars.map((bar) => (
                        <rect key={bar.x} fill="black" height={bar.end - 23} rx="3.2" width="6.4" x={bar.x - 3.2} y="23" />
                    ))}
                </mask>
                <rect fill="white" height="100" mask="url(#vbox-bars)" rx="24" width="100" />
            </svg>
            <span className="text-[26px] leading-none font-bold tracking-[-0.04em]">vbox</span>
        </span>
    );
}

function CustomerStory() {
    return (
        <section className="px-4 pt-24 sm:px-9 sm:pt-32">
            <Reveal className="mx-auto max-w-[1180px]">
                <Link
                    href="/customers/vbox"
                    className="group grid overflow-hidden rounded-2xl bg-[radial-gradient(120%_120%_at_0%_0%,#4A5059_0%,#1F242B_55%,#15191E_100%)] text-white lg:grid-cols-[1.1fr_1fr]"
                >
                    <div className="flex flex-col justify-between gap-16 p-8 sm:p-12 lg:p-14">
                        <VboxLogo />
                        <div>
                            <p className="text-[96px] leading-[0.9] font-light tracking-[-0.06em] tabular-nums sm:text-[140px]">75%</p>
                            <p className="mt-4 text-[22px] leading-[1.2] font-light tracking-[-0.02em] sm:text-[26px]">off their monthly AI bill.</p>
                            <p className="mt-5 max-w-md text-[15px] leading-relaxed text-white/60">
                                Within a month of moving to Cencori, Vbox went from about $800 a month to about $200, and pays in naira.
                            </p>
                        </div>
                        <span className="inline-flex items-center gap-1 text-sm font-medium text-white/85 transition-colors group-hover:text-white">
                            Read the story
                            <HugeiconsIcon className="transition-transform duration-200 group-hover:translate-x-0.5" color="currentColor" icon={ArrowRight01Icon} size={14} strokeWidth={1.8} />
                        </span>
                    </div>
                    <div className="relative min-h-[280px] overflow-hidden lg:min-h-[520px]">
                        <Image
                            alt=""
                            className="object-cover object-[38%_50%] transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.03]"
                            fill
                            sizes="(min-width: 1024px) 560px, 100vw"
                            src="/stories/vbox-commuter.webp"
                        />
                    </div>
                </Link>
            </Reveal>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* Where it goes */

const VISIBILITY: { title: string; body: string; href: string; link: string }[] = [
    { title: "Every limit on one page", body: "Your organization cap, every project, and each project's customers, in Cost control in the dashboard.", href: "/docs/platform/cost-control", link: "How it's laid out" },
    { title: "Cost by anything", body: "Spend by project, API key, customer, agent, model or day.", href: "/docs/platform/cost-control#seeing-where-spend-goes", link: "Usage in the API" },
    { title: "Exports", body: "Read usage through the API, as CSV, or in the FinOps FOCUS format.", href: "/docs/platform/cost-control#seeing-where-spend-goes", link: "Export usage" },
    { title: "Low credit", body: "Email and the credits.low webhook at a balance you choose.", href: "/docs/platform/cost-control#seeing-where-spend-goes", link: "Set an alert" },
];

function SeeWhereItGoes() {
    return (
        <section className="px-4 pt-28 sm:px-9 sm:pt-36">
            <div className="mx-auto max-w-[1180px]">
                <Reveal>
                    <h2 className={cn("text-[40px] leading-[1.05] font-light tracking-[-0.04em] sm:text-[56px]", INK)}>See where every dollar goes.</h2>
                    <p className="mt-4 text-[15px] text-black/50">Limits stop the spend. These show you what it was.</p>
                </Reveal>
                <div className="mt-12 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
                    {VISIBILITY.map((item, index) => (
                        <Reveal key={item.title} delay={index * 70}>
                            <Link href={item.href} className="group flex h-full min-h-[230px] flex-col rounded-lg bg-[#F3F2EE] p-6 transition-colors duration-200 hover:bg-[#ECEBE6]">
                                <h3 className={cn("text-[16px] font-medium tracking-tight", INK)}>{item.title}</h3>
                                <p className="mt-2.5 text-[14px] leading-relaxed text-black/55">{item.body}</p>
                                <span className="mt-auto inline-flex items-center gap-1 pt-8 text-[13px] font-medium text-black/80">
                                    {item.link}
                                    <HugeiconsIcon className="transition-transform duration-200 group-hover:translate-x-0.5" color="currentColor" icon={ArrowRight01Icon} size={13} strokeWidth={1.8} />
                                </span>
                            </Link>
                        </Reveal>
                    ))}
                </div>
            </div>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* Mid-run checks: the same agent run against a cap checked once, and
   against a Cencori budget checked before every step. */

const RUN: { label: string; total: number }[] = [
    { label: "Run starts", total: 4.1 },
    { label: "Tool call", total: 9.8 },
    { label: "Message", total: 15.2 },
    { label: "Tool call", total: 21.6 },
    { label: "Tool call", total: 25 },
    { label: "Handoff", total: 28.3 },
    { label: "Tool call", total: 31.4 },
];
const BUDGET = 25;
const STOP = RUN.findIndex((step) => step.total >= BUDGET);

function RunTrack({ checked }: { checked: "once" | "every" }) {
    const stopsHere = checked === "every";
    const steps = stopsHere ? RUN.slice(0, STOP + 1) : RUN;
    const final = steps[steps.length - 1]!.total;
    return (
        <div className="rounded-xl bg-white p-5 ring-1 ring-black/[0.06] sm:p-7">
            <div className="mb-7 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <p className={cn("text-[15px] font-medium tracking-tight", INK)}>{stopsHere ? "Cencori: checked before every step" : "A cap checked once"}</p>
                <p className={cn("text-[13px] tabular-nums", stopsHere ? "text-black/55" : "text-red-600")}>
                    {stopsHere ? `Paused at $${final.toFixed(2)}` : `$${final.toFixed(2)} spent on a $${BUDGET} budget`}
                </p>
            </div>
            <div className="overflow-x-auto pb-1">
                <ol className="relative grid min-w-[640px] grid-cols-7">
                    <span aria-hidden className="absolute top-[34px] right-[7%] left-[7%] h-px bg-black/[0.08]" />
                    <span
                        aria-hidden
                        className={cn("absolute top-[34px] left-[7%] h-px origin-left", styles.track, stopsHere ? "bg-[#1D242D]" : "bg-red-400")}
                        style={{ width: `${((steps.length - 1) / (RUN.length - 1)) * 86}%` }}
                    />
                    <span aria-hidden className="absolute top-2 bottom-8 w-px border-l border-dashed border-black/25" style={{ left: `${(100 / RUN.length) * (STOP + 0.5)}%` }}>
                        <span className="absolute -top-1 left-1.5 text-[10.5px] whitespace-nowrap text-black/45">Budget ${BUDGET}</span>
                    </span>
                    {RUN.map((step, index) => {
                        const reached = index < steps.length;
                        const over = step.total > BUDGET;
                        const isStop = stopsHere && index === STOP;
                        const isChecked = stopsHere ? index < STOP : index === 0;
                        return (
                            <li key={index} className={cn("relative flex flex-col items-center text-center", styles.node, !reached && styles.dim)} style={{ animationDelay: `${index * 110}ms` }}>
                                <span className={cn("mb-2 text-[11px] tabular-nums", over && reached ? "text-red-600" : "text-black/40")}>${step.total.toFixed(2)}</span>
                                <span
                                    className={cn(
                                        "relative z-10 flex size-[22px] items-center justify-center rounded-full ring-4 ring-white",
                                        isStop ? "bg-red-500 text-white" : isChecked ? "bg-emerald-500 text-white" : reached ? (over ? "bg-red-100" : "bg-black/[0.08]") : "bg-black/[0.05]",
                                    )}
                                >
                                    {isStop ? (
                                        <HugeiconsIcon color="currentColor" icon={PauseIcon} size={11} strokeWidth={2.4} />
                                    ) : isChecked ? (
                                        <HugeiconsIcon color="currentColor" icon={Tick02Icon} size={11} strokeWidth={2.4} />
                                    ) : null}
                                </span>
                                <span className="mt-2.5 text-[12px] text-black/60">{step.label}</span>
                                {isStop ? <span className="mt-0.5 text-[11px] text-red-600">Budget reached</span> : null}
                                {!stopsHere && index === 0 ? <span className="mt-0.5 text-[11px] text-emerald-600">Checked</span> : null}
                            </li>
                        );
                    })}
                </ol>
            </div>
        </div>
    );
}

const RUNS_ON: { icon: typeof PlayIcon; label: string }[] = [
    { icon: Calendar03Icon, label: "Scheduled runs" },
    { icon: Globe02Icon, label: "Your website" },
    { icon: WhatsappIcon, label: "WhatsApp" },
    { icon: GitForkIcon, label: "Handoffs between agents" },
];

function MidRun() {
    return (
        <section className="px-4 pt-28 sm:px-9 sm:pt-36">
            <div className="mx-auto max-w-[1180px]">
                <Reveal className="grid gap-6 lg:grid-cols-[1fr_1fr] lg:items-end lg:gap-16">
                    <h2 className={cn("text-[40px] leading-[1.05] font-light tracking-[-0.04em] text-balance sm:text-[56px]", INK)}>Checked while the agent runs, not after.</h2>
                    <p className="max-w-md text-[15px] leading-relaxed text-black/55">
                        Most caps check once, when a request starts. An agent can take dozens of paid steps after that. Cencori checks a customer&apos;s budget before each one.
                    </p>
                </Reveal>
                <Reveal className="mt-12 space-y-1.5 rounded-2xl bg-[#F3F2EE] p-1.5">
                    <RunTrack checked="once" />
                    <RunTrack checked="every" />
                </Reveal>
                <Reveal className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 text-[13.5px] text-black/60">
                    <span className="text-black/40">Everywhere it runs:</span>
                    {RUNS_ON.map((item) => (
                        <span key={item.label} className="inline-flex items-center gap-2">
                            <HugeiconsIcon className="text-black/45" color="currentColor" icon={item.icon} size={15} strokeWidth={1.6} />
                            {item.label}
                        </span>
                    ))}
                    <Link href="/docs/platform/cost-control#budgets-for-your-agents-customers" className="group ml-auto inline-flex items-center gap-1 font-medium text-black/80 hover:text-black">
                        How agent budgets work
                        <HugeiconsIcon className="transition-transform duration-200 group-hover:translate-x-0.5" color="currentColor" icon={ArrowRight01Icon} size={13} strokeWidth={1.8} />
                    </Link>
                </Reveal>
            </div>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* FAQ */

export const COST_FAQS: { q: string; a: string }[] = [
    { q: "Do I need to use agents?", a: "No. Every level works on plain model calls. Agent budgets are one more, if you run agents." },
    { q: "Which limit applies first?", a: "Whichever is reached first. A customer can be stopped while the project carries on." },
    {
        q: "Is a cap a hard stop or just an alert?",
        a: "The organization cap stops paid calls. Project caps and user plans stop or only alert, your choice. Agent budgets pause the customer or refuse requests.",
    },
    { q: "Do my own provider keys stop at the cap?", a: "No. They keep working when your organization reaches its cap." },
    { q: "How do I resume a paused customer?", a: "Raise or remove their budget in Cost control and save. That resumes them." },
    { q: "Can I see what each customer costs me?", a: "Yes, by customer, agent, model and day, in the dashboard and the API." },
];

const FAQ_SCHEMA = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: COST_FAQS.map((faq) => ({ "@type": "Question", name: faq.q, acceptedAnswer: { "@type": "Answer", text: faq.a } })),
};

function Faq() {
    return (
        <section className="px-4 pt-28 sm:px-9 sm:pt-36">
            <div className="mx-auto grid max-w-[1180px] gap-10 lg:grid-cols-[0.85fr_1.15fr] lg:gap-16">
                <Reveal>
                    <h2 className={cn("text-[40px] leading-[1.05] font-light tracking-[-0.04em] sm:text-[56px]", INK)}>Questions.</h2>
                </Reveal>
                <script dangerouslySetInnerHTML={{ __html: JSON.stringify(FAQ_SCHEMA).replace(/</g, "\\u003c") }} type="application/ld+json" />
                <div className="border-t border-black/[0.08]">
                    {COST_FAQS.map((faq) => (
                        <details className="group border-b border-black/[0.08]" key={faq.q}>
                            <summary className={cn("flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-[16px] [&::-webkit-details-marker]:hidden", INK)}>
                                {faq.q}
                                <span aria-hidden className="relative size-3 shrink-0 text-black/45 transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-open:rotate-45">
                                    <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-current" />
                                    <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-current" />
                                </span>
                            </summary>
                            <p className="max-w-xl pb-6 text-[15px] leading-relaxed text-black/55">{faq.a}</p>
                        </details>
                    ))}
                </div>
            </div>
        </section>
    );
}

/* ------------------------------------------------------------------ */

function Cta() {
    return (
        <section className="px-4 pt-28 pb-16 sm:px-9 sm:pt-36 sm:pb-24">
            <Reveal className="mx-auto max-w-[1180px]">
                <div className="flex min-h-[380px] flex-col items-start justify-end gap-8 rounded-2xl bg-[radial-gradient(120%_140%_at_100%_0%,#4A5059_0%,#1F242B_50%,#15191E_100%)] p-8 text-white sm:p-12 lg:flex-row lg:items-end lg:justify-between lg:p-14">
                    <div>
                        <h2 className="max-w-xl text-[36px] leading-[1.06] font-light tracking-[-0.04em] text-balance sm:text-[52px]">Ship agents without the surprise bill.</h2>
                        <p className="mt-4 max-w-md text-[15px] leading-relaxed text-white/60">Start free and set your limits in minutes.</p>
                    </div>
                    <Actions dark />
                </div>
            </Reveal>
        </section>
    );
}

export function CostControlPage() {
    return (
        <div className="font-inter text-foreground" style={{ backgroundColor: PAGE_BG }}>
            <Hero />
            <Statement />
            <Levels />
            <CustomerStory />
            <SeeWhereItGoes />
            <MidRun />
            <Faq />
            <Cta />
        </div>
    );
}
