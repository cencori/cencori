import Image from "next/image";
import Link from "next/link";
import { codeToHtml } from "shiki";
import {
    AiBrain01Icon,
    ArrowRight01Icon,
    Database01Icon,
    File01Icon,
    GitForkIcon,
    Globe02Icon,
    Image01Icon,
    Mic01Icon,
    PlayIcon,
    WhatsappIcon,
    Wrench01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { cn } from "@/lib/utils";
import { BlurWords, HeroPills, Reveal, Walkthrough, type Pill, type WalkthroughStep } from "@/components/cost-control-page/CostControlMotion";

/*
 * /developers/billing: charging your own customers for the AI they use.
 * Built like /cost-control, from its motion parts. Every claim maps to code:
 *   pricing, naira, tiers     record_end_user_usage    database/brimble/9400_end_user_billing_v2.sql
 *   limits, refusals          check_end_user_quota     lib/end-user-billing.ts (gateEndUser, endUserRefusal)
 *   metering everything       logGatewayRequest, chargePlatformUsage, run-execution, subagents, WhatsApp
 *   invoices, rails, the fee  lib/invoice-generation.ts (INVOICE_FEE_PERCENT, from PLATFORM_PRICES_START)
 *   alerts                    lib/end-user-alerts.ts
 * Docs: content/docs/platform/monetization.mdx
 */

const PAGE_BG = "#FFFFFF";
const INK = "text-[#1D242D]";
const MUTED = "text-[#1D242D]/45";
const SOFT = "text-[#1D242D]/65";

async function Code({ code, lang }: { code: string; lang: string }) {
    const html = await codeToHtml(code, { lang, theme: "min-light" });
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
                href="/docs/platform/monetization"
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
    { label: "user_8412 · chat", amount: "₦23.00", tone: "ok", left: "4%", top: "12%", delay: 0, duration: 11 },
    { label: "Invoice paid", amount: "$1,442.36", note: "Stripe", tone: "ok", right: "6%", top: "9%", delay: 1.6, duration: 12 },
    { label: "user_0193", amount: "429", note: "Over plan", tone: "stop", right: "-3%", top: "44%", delay: 3.2, duration: 10 },
    { label: "Agent run", amount: "₦9.00", tone: "ok", left: "-3%", top: "52%", delay: 4.6, duration: 12 },
    { label: "Spend alert", amount: "80%", note: "Webhook sent", tone: "warn", right: "14%", top: "85%", delay: 6.2, duration: 11 },
    { label: "Invoice sent", amount: "₦42,350", note: "Paystack", tone: "ok", left: "10%", top: "87%", delay: 7.4, duration: 10 },
    { label: "Tool call", amount: "$0.006", tone: "ok", left: "38%", top: "3%", delay: 8.8, duration: 12 },
    { label: "WhatsApp reply", amount: "₦15.00", tone: "ok", right: "0%", top: "68%", delay: 9.8, duration: 11 },
];

function Hero() {
    return (
        <section className="relative overflow-hidden px-4 sm:px-9">
            <div className="relative mx-auto flex min-h-[640px] max-w-[1180px] flex-col items-center justify-center py-28 text-center sm:min-h-[720px]">
                <HeroPills pills={PILLS} />
                <p className="relative text-[13px] text-black/50">Billing</p>
                <h1 className={cn("relative mt-5 max-w-3xl text-[44px] leading-[1.04] font-light tracking-[-0.045em] text-balance sm:text-6xl lg:text-[76px]", INK)}>
                    Charge your customers for the AI they use.
                </h1>
                <p className="relative mt-6 max-w-lg text-base leading-relaxed text-black/55 sm:text-[17px]">
                    Set the price, the limits and the currency. Cencori meters every call and sends the invoices. You get paid directly.
                </p>
                <div className="relative mt-9">
                    <Actions center />
                </div>
            </div>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* Panels */

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
    return (
        <div
            className={cn(
                "mx-auto w-full max-w-[400px] rounded-[20px] bg-white px-7 py-7 text-[13px] text-[#1D242D] shadow-[0_1px_0_rgba(16,24,40,0.03),0_32px_64px_-32px_rgba(16,24,40,0.22)] ring-1 ring-[#1D242D]/[0.05]",
                className,
            )}
        >
            {children}
        </div>
    );
}

function Eyebrow({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
    return (
        <div className={cn("flex items-baseline justify-between gap-4 text-[10.5px] tracking-[0.09em] uppercase", MUTED)}>
            <span>{children}</span>
            {right ? <span className="tabular-nums">{right}</span> : null}
        </div>
    );
}

function Rule() {
    return <div className="my-5 h-px bg-[#1D242D]/[0.06]" />;
}

function Code2({ children, red = false }: { children: React.ReactNode; red?: boolean }) {
    return <code className={cn("font-mono text-[11.5px] tracking-[-0.01em]", red ? "text-[#D93036]" : SOFT)}>{children}</code>;
}

function Meter({ value, stopped = false }: { value: number; stopped?: boolean }) {
    return (
        <div className="relative h-[3px] rounded-full bg-[#1D242D]/[0.07]">
            <div className={cn("h-full rounded-full", stopped ? "bg-[#E5484D]" : "bg-[#1D242D]")} style={{ width: `${Math.min(100, value)}%` }} />
        </div>
    );
}

function PlanPanel() {
    return (
        <Card>
            <Eyebrow right="NGN">Plan · Pro</Eyebrow>
            <dl className="mt-6 space-y-3.5">
                {[
                    { k: "Markup on cost", v: "30%" },
                    { k: "Per model call", v: "₦5.00" },
                    { k: "Spend limit", v: "₦5,000 a day" },
                    { k: "Requests a minute", v: "60" },
                    { k: "Models", v: "gpt-4o, claude-sonnet-4.5" },
                ].map((row) => (
                    <div key={row.k} className="flex items-baseline justify-between gap-4">
                        <dt className={SOFT}>{row.k}</dt>
                        <dd className="tabular-nums">{row.v}</dd>
                    </div>
                ))}
            </dl>
            <Rule />
            <Eyebrow>Or price by volume</Eyebrow>
            <ul className="mt-3 space-y-2">
                {[
                    { tier: "First 1M tokens", price: "₦3.00 / 1M" },
                    { tier: "Up to 10M", price: "₦2.25 / 1M" },
                    { tier: "Above", price: "₦1.50 / 1M" },
                ].map((row) => (
                    <li key={row.tier} className="flex items-baseline justify-between gap-4">
                        <span className={MUTED}>{row.tier}</span>
                        <span className={cn("tabular-nums", SOFT)}>{row.price}</span>
                    </li>
                ))}
            </ul>
        </Card>
    );
}

const LEDGER = [
    { what: "chat · gpt-4o", charge: "₦23.00" },
    { what: "agent run", charge: "₦9.00" },
    { what: "apps · gmail.send", charge: "₦9.75" },
    { what: "memory search", charge: "₦1.95" },
    { what: "chat · retry", charge: "Duplicate", dup: true },
];

function MeterPanel() {
    return (
        <Card>
            <Eyebrow right="Today">user_8412</Eyebrow>
            <ul className="mt-6 space-y-3.5">
                {LEDGER.map((row) => (
                    <li key={row.what} className={cn("flex items-baseline justify-between gap-4", row.dup && "opacity-55")}>
                        <span className="font-mono text-[12px] tracking-[-0.01em]">{row.what}</span>
                        <span className={cn("tabular-nums", row.dup ? MUTED : SOFT)}>{row.charge}</span>
                    </li>
                ))}
            </ul>
            <Rule />
            <div className="flex items-baseline justify-between gap-3">
                <span className={MUTED}>Charged today</span>
                <span className="text-[22px] font-extralight tracking-[-0.03em] tabular-nums">₦43.70</span>
            </div>
        </Card>
    );
}

function LimitPanel() {
    return (
        <Card>
            <Eyebrow right="Pro plan">user_0193</Eyebrow>
            <ul className="mt-6 space-y-5">
                {[
                    { label: "Spend today", value: "₦5,000", of: "₦5,000", pct: 100, stopped: true },
                    { label: "Tokens this month", value: "1.8M", of: "2M", pct: 90 },
                    { label: "Requests a minute", value: "41", of: "60", pct: 68 },
                ].map((row) => (
                    <li key={row.label}>
                        <div className="mb-2.5 flex items-baseline justify-between gap-3">
                            <span className={SOFT}>{row.label}</span>
                            <span className={cn("tabular-nums", MUTED)}>
                                <span className={row.stopped ? "text-[#D93036]" : SOFT}>{row.value}</span> of {row.of}
                            </span>
                        </div>
                        <Meter value={row.pct} stopped={row.stopped} />
                    </li>
                ))}
            </ul>
            <Rule />
            <div className="flex items-baseline justify-between gap-3">
                <span className={MUTED}>Next request</span>
                <Code2 red>429 end_user_quota_exceeded</Code2>
            </div>
        </Card>
    );
}

function InvoicePanel() {
    return (
        <Card>
            <Eyebrow right="Paid">Invoice · November</Eyebrow>
            <p className="mt-5 font-mono text-[15px] tracking-[-0.02em]">user_8412</p>
            <ul className="mt-5 space-y-2.5">
                {[
                    { item: "AI usage", amount: "₦31,200.00" },
                    { item: "Agent runs", amount: "₦7,920.00" },
                    { item: "App actions", amount: "₦2,145.00" },
                    { item: "Memory searches", amount: "₦1,085.00" },
                ].map((row) => (
                    <li key={row.item} className="flex items-baseline justify-between gap-4">
                        <span className={SOFT}>{row.item}</span>
                        <span className="tabular-nums">{row.amount}</span>
                    </li>
                ))}
            </ul>
            <Rule />
            <div className="flex items-baseline justify-between gap-3">
                <span className={MUTED}>Paid through Paystack</span>
                <span className="text-[22px] font-extralight tracking-[-0.03em] tabular-nums">₦42,350</span>
            </div>
        </Card>
    );
}

async function RequestPanel() {
    return (
        <Card>
            <Eyebrow>Name the customer</Eyebrow>
            <div className="mt-4">
                <Code
                    lang="ts"
                    code={`await client.chat.completions.create({
  model: 'gpt-4o',
  messages,
  user: 'user_8412',
});`}
                />
            </div>
            <Rule />
            <p className={MUTED}>
                Or the <Code2>X-Cencori-User-Id</Code2> header. For agents, it&apos;s the user the session is for.
            </p>
        </Card>
    );
}

/* ------------------------------------------------------------------ */
/* Steps */

type Step = { id: string; scope: string; title: string; body: string; tint: string; facts: { label: string; value: React.ReactNode }[]; panel: React.ReactNode };

const STEPS: Step[] = [
    {
        id: "price",
        scope: "Price",
        title: "Your price, in dollars or naira.",
        body: "A markup on cost, a fee per call, or a price list that drops as customers use more. One plan per tier of customer.",
        tint: "#F3F1EC",
        facts: [
            { label: "Pricing", value: "Markup, flat fee per call, tiered or volume." },
            { label: "Currency", value: "US dollars or naira, per plan." },
            { label: "Set it", value: <>Revenue → Plans, or <Mono>/v1/rate-plans</Mono>.</> },
        ],
        panel: <PlanPanel />,
    },
    {
        id: "name",
        scope: "Connect",
        title: "Say who each request is for.",
        body: "One field on the calls you already make. Requests without a customer are refused, so nothing goes unbilled.",
        tint: "#EEF1EC",
        facts: [
            { label: "Through Cencori", value: <><Mono>user</Mono> in the body, or the <Mono>X-Cencori-User-Id</Mono> header.</> },
            { label: "Your own calls", value: <>Check with <Mono>/v1/billing/check-quota</Mono>, report to <Mono>/v1/billing/usage-events</Mono>.</> },
        ],
        panel: <RequestPanel />,
    },
    {
        id: "meter",
        scope: "Meter",
        title: "Every call, once.",
        body: "Model calls, agent runs, tool calls and searches go on the customer's bill as they happen. A retry is never billed twice.",
        tint: "#F1EFF3",
        facts: [
            { label: "Recorded", value: "Once per request. Failed calls and test keys are never billed." },
            { label: "See it", value: "Revenue in the dashboard, or export it." },
        ],
        panel: <MeterPanel />,
    },
    {
        id: "limit",
        scope: "Limit",
        title: "Limits per customer.",
        body: "Daily and monthly spend, tokens and requests, a rate per minute, and which models they may call. Checked before the work runs.",
        tint: "#F5EFE9",
        facts: [
            { label: "When reached", value: <><Mono>429 end_user_quota_exceeded</Mono>, or let it through and alert you.</> },
            { label: "Alerts", value: <>Email and <Mono>end_user.limit_exceeded</Mono>.</> },
        ],
        panel: <LimitPanel />,
    },
    {
        id: "invoice",
        scope: "Get paid",
        title: "Invoices they pay you directly.",
        body: "At the end of each period, invoices go out by email with a payment link. Usage is never invoiced twice.",
        tint: "#EDF0F3",
        facts: [
            { label: "Paid into", value: "Your Stripe, Paystack or Flutterwave account." },
            { label: "When paid", value: <>Marked paid automatically. <Mono>end_user_invoice.paid</Mono> fires.</> },
        ],
        panel: <InvoicePanel />,
    },
];

function Statement() {
    return (
        <section className="px-4 py-28 sm:px-9 sm:py-36">
            <BlurWords
                className={cn("mx-auto max-w-[920px] text-center text-[32px] leading-[1.15] font-light tracking-[-0.035em] sm:text-[44px] lg:text-[52px]", INK)}
                text="Your customers use AI in your product. Every call costs you money. Price it, limit it, invoice it, and get paid for it, without building a billing system."
            />
        </section>
    );
}

function Steps() {
    const steps: WalkthroughStep[] = STEPS.map((step, index) => ({
        id: step.id,
        number: String(index + 1).padStart(2, "0"),
        tint: step.tint,
        panel: step.panel,
        content: (
            <div className="mt-2">
                <p className="text-[13px] text-black/45">{step.scope}</p>
                <h3 className={cn("mt-2 text-[28px] leading-[1.12] font-light tracking-[-0.03em] text-balance sm:text-[32px]", INK)}>{step.title}</h3>
                <p className="mt-3 max-w-md text-[15px] leading-relaxed text-black/55">{step.body}</p>
                <dl className="mt-7 max-w-md divide-y divide-black/[0.07] border-y border-black/[0.07]">
                    {step.facts.map((fact) => (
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
                <Reveal className="mb-16 sm:mb-24">
                    <h2 className={cn("text-center text-[40px] leading-[1.05] font-light tracking-[-0.04em] sm:text-[56px]", INK)}>From first call to paid invoice.</h2>
                </Reveal>
                <Walkthrough steps={steps} />
            </div>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* Everything is metered */

const METERED: { icon: typeof PlayIcon; label: string }[] = [
    { icon: AiBrain01Icon, label: "Model calls" },
    { icon: PlayIcon, label: "Agent runs and turns" },
    { icon: GitForkIcon, label: "Subagent runs" },
    { icon: Wrench01Icon, label: "Tool and app calls" },
    { icon: Database01Icon, label: "Memory and knowledge" },
    { icon: File01Icon, label: "Documents" },
    { icon: Image01Icon, label: "Images" },
    { icon: Mic01Icon, label: "Speech and transcription" },
    { icon: Globe02Icon, label: "Web search and browsing" },
    { icon: WhatsappIcon, label: "WhatsApp messages" },
];

function Everything() {
    return (
        <section className="px-4 pt-28 sm:px-9 sm:pt-36">
            <Reveal className="mx-auto max-w-[1180px]">
                <div className="grid gap-12 overflow-hidden rounded-2xl bg-black p-8 text-white sm:p-12 lg:grid-cols-[1fr_1.1fr] lg:items-center lg:p-14">
                    <div>
                        <h2 className="text-[36px] leading-[1.06] font-light tracking-[-0.04em] text-balance sm:text-[48px]">Everything they use is on the bill.</h2>
                        <p className="mt-5 max-w-md text-[15px] leading-relaxed text-white/60">
                            Not just tokens. When an agent searches, calls an app or replies on WhatsApp for a customer, that goes on their bill too, at your markup.
                        </p>
                    </div>
                    <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-white/[0.12] ring-1 ring-white/[0.12]">
                        {METERED.map((item) => (
                            <li key={item.label} className="flex min-h-[92px] flex-col justify-between bg-black p-4">
                                <HugeiconsIcon className="text-white/55" color="currentColor" icon={item.icon} size={17} strokeWidth={1.6} />
                                <span className="mt-4 text-[13.5px]">{item.label}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            </Reveal>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* Naira and the rails */

const RAILS: { title: string; body: string }[] = [
    { title: "Stripe", body: "Dollar invoices, emailed by Stripe from your own account. Connected once for your organization." },
    { title: "Paystack", body: "Naira invoices with a payment link. Connect with your secret key, per project." },
    { title: "Flutterwave", body: "Naira invoices with a payment link. Connect with your secret key, per project." },
];

function Naira() {
    return (
        <section className="px-4 pt-28 sm:px-9 sm:pt-36">
            <div className="mx-auto max-w-[1180px]">
                <Reveal>
                    <h2 className={cn("text-[40px] leading-[1.05] font-light tracking-[-0.04em] sm:text-[56px]", INK)}>Bill in naira, properly.</h2>
                    <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-black/50">
                        A naira plan prices, limits and invoices in naira, at ₦1,500 to the dollar. Your customers pay in their own currency, through the providers they already use.
                    </p>
                </Reveal>
                <div className="mt-12 grid gap-1.5 sm:grid-cols-3">
                    {RAILS.map((rail, index) => (
                        <Reveal key={rail.title} delay={index * 70}>
                            <div className="flex h-full min-h-[200px] flex-col rounded-lg bg-[#F3F2EE] p-6">
                                <h3 className={cn("text-[16px] font-medium tracking-tight", INK)}>{rail.title}</h3>
                                <p className="mt-2.5 text-[14px] leading-relaxed text-black/55">{rail.body}</p>
                            </div>
                        </Reveal>
                    ))}
                </div>
                <p className="mt-5 text-[13px] text-black/45">The money goes straight to you. Cencori never holds it.</p>
            </div>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* The fee */

function Fee() {
    return (
        <section className="px-4 pt-28 sm:px-9 sm:pt-36">
            <Reveal className="mx-auto max-w-[1180px]">
                <div className="grid gap-10 border-y border-black/[0.08] py-14 lg:grid-cols-[0.85fr_1.15fr] lg:items-end lg:gap-16">
                    <p className={cn("text-[96px] leading-[0.9] font-light tracking-[-0.06em] tabular-nums sm:text-[140px]", INK)}>1%</p>
                    <div>
                        <p className={cn("text-[22px] leading-[1.25] font-light tracking-[-0.02em] sm:text-[26px]", INK)}>Of each invoice your customers pay. Nothing else.</p>
                        <p className="mt-4 max-w-md text-[15px] leading-relaxed text-black/55">
                            No commission on your margin and nothing on unpaid invoices. The fee goes on your Cencori bill when an invoice is paid, from January 1, 2027.
                        </p>
                    </div>
                </div>
            </Reveal>
        </section>
    );
}

/* ------------------------------------------------------------------ */
/* FAQ */

export const BILLING_FAQS: { q: string; a: string }[] = [
    { q: "Do I need to use agents?", a: "No. It works on plain model calls. Agent runs, tools and searches are billed too, if you use them." },
    { q: "What if I call AI providers myself?", a: "Check the customer's limits before the call and report what it cost after. The same plans, limits and invoices apply." },
    { q: "What if I bring my own provider key?", a: "Your markup applies to what the provider charged you." },
    { q: "Can a customer be billed twice for the same call?", a: "No. Each charge is recorded once, keyed by the request, and usage on an invoice can't be invoiced again." },
    { q: "Are test requests billed?", a: "No. Test-key traffic is metered and limited separately, and never invoiced." },
    { q: "Who holds the money?", a: "You do. Customers pay into your own Stripe, Paystack or Flutterwave account." },
];

const FAQ_SCHEMA = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: BILLING_FAQS.map((faq) => ({ "@type": "Question", name: faq.q, acceptedAnswer: { "@type": "Answer", text: faq.a } })),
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
                    {BILLING_FAQS.map((faq) => (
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
                <div className="relative isolate flex min-h-[380px] flex-col items-start justify-end gap-8 overflow-hidden rounded-2xl p-8 text-white sm:p-12 lg:flex-row lg:items-end lg:justify-between lg:p-14">
                    <Image alt="" className="-z-10 object-cover" fill sizes="(min-width: 1180px) 1180px, 100vw" src="/brand/agents-cta.jpg" />
                    <div>
                        <h2 className="max-w-xl text-[36px] leading-[1.06] font-light tracking-[-0.04em] text-balance sm:text-[52px]">Get paid for the AI you ship.</h2>
                        <p className="mt-4 max-w-md text-[15px] leading-relaxed text-white/60">Start free. Your first plan takes minutes.</p>
                    </div>
                    <Actions dark />
                </div>
            </Reveal>
        </section>
    );
}

export function BillingPage() {
    return (
        <div className="font-inter text-foreground" style={{ backgroundColor: PAGE_BG }}>
            <Hero />
            <Statement />
            <Steps />
            <Everything />
            <Naira />
            <Fee />
            <Faq />
            <Cta />
        </div>
    );
}
