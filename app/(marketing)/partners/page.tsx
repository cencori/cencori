import type { Metadata } from "next";
import Link from "next/link";
import { Reveal } from "@/components/landing/Reveal";
import { Button } from "@/components/ui/button";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

export const metadata: Metadata = {
    title: "Partner Network | Cencori",
    description:
        "Join the Cencori Partner Network. Help businesses build, deploy and run AI products and agents with Cencori, and earn commission on every customer you bring.",
};

const PORTAL_URL = "https://partners.cencori.com";
const APPLY_URL = `${PORTAL_URL}/partners/auth`;
const SIGN_IN_URL = `${PORTAL_URL}/partners/auth?mode=signin`;

const PARTNER_TYPES = [
    {
        title: "Referral Partner",
        who: "Individuals and businesses",
        body: "You introduce businesses to Cencori. When a referral becomes a paying customer, you earn an agreed commission.",
    },
    {
        title: "Distribution / Implementation Partner",
        who: "Agencies, consultancies and technology companies",
        body: "You sell, build or implement Cencori-powered solutions for your clients on a repeat basis. Commission can be higher, set by how involved you are and your agreement with us.",
    },
];

const STEPS = [
    {
        title: "Apply",
        body: "Sign in with your Cencori account and tell us who you are and how you'll bring businesses to Cencori. It takes a couple of minutes.",
    },
    {
        title: "Get approved",
        body: "The Cencori team reviews every application. Once approved, you agree your commission rate and commission period with us.",
    },
    {
        title: "Bring customers",
        body: "Register opportunities from your partner dashboard, so every introduction is attributed to you.",
    },
    {
        title: "Earn",
        body: "When a customer you brought pays Cencori, you earn commission on the revenue we collect, for the period you agreed.",
    },
];

const RULES = [
    "No commission is payable on an introduction alone. The customer must enter a paid commercial relationship with Cencori.",
    "Commission is calculated only on eligible revenue actually collected. Refunds, chargebacks and billing adjustments are reflected in earnings.",
    "Each partner has an agreed commission rate and commission duration.",
    "If two partners refer the same customer, Cencori decides the attribution.",
    "Partners never see confidential customer information, Cencori-wide revenue or another partner's data.",
];

function ArrowButton({ href, children }: { href: string; children: React.ReactNode }) {
    return (
        <Button asChild className="group h-10 rounded-full pr-2 pl-5 text-sm font-semibold">
            <a href={href}>
                {children}
                <HugeiconsIcon
                    className="transition-transform duration-200 group-hover:translate-x-0.5"
                    color="currentColor"
                    icon={ArrowRight01Icon}
                    size={14}
                    strokeWidth={1.9}
                />
            </a>
        </Button>
    );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
    return (
        <p className="text-[11px] font-medium uppercase tracking-[0.25em] text-muted-foreground mb-6">
            {children}
        </p>
    );
}

export default function PartnersPage() {
    return (
        <main className="pt-32 pb-24">
            <div className="mx-auto max-w-6xl px-4 md:px-6">
                {/* Hero */}
                <section className="mb-28">
                    <Reveal>
                        <SectionLabel>Partner Network</SectionLabel>
                    </Reveal>
                    <Reveal delay={0.05}>
                        <h1 className="text-[2.75rem] sm:text-[4rem] font-semibold tracking-[-0.04em] leading-[1.05] mb-8 max-w-3xl">
                            Grow with Cencori.
                        </h1>
                    </Reveal>
                    <Reveal delay={0.1}>
                        <p className="text-base sm:text-lg text-muted-foreground leading-[1.7] max-w-xl mb-10">
                            Help businesses build, deploy and run AI products and agents with Cencori. Earn commission on every customer you bring.
                        </p>
                    </Reveal>
                    <Reveal delay={0.15}>
                        <div className="flex flex-wrap items-center gap-3">
                            <ArrowButton href={APPLY_URL}>Apply to become a partner</ArrowButton>
                            <Button asChild className="h-10 rounded-full px-5 text-sm font-semibold" variant="outline">
                                <a href={SIGN_IN_URL}>Partner sign in</a>
                            </Button>
                        </div>
                    </Reveal>
                </section>

                {/* Partner types */}
                <section className="mb-28">
                    <Reveal>
                        <SectionLabel>Ways to partner</SectionLabel>
                    </Reveal>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-px bg-border/20 border border-border/20">
                        {PARTNER_TYPES.map((type, i) => (
                            <Reveal key={type.title} delay={i * 0.05}>
                                <div className="bg-background p-8 h-full flex flex-col">
                                    <p className="text-xs text-muted-foreground mb-10">{type.who}</p>
                                    <h2 className="text-xl font-medium tracking-tight mb-3">{type.title}</h2>
                                    <p className="text-sm text-muted-foreground leading-relaxed">{type.body}</p>
                                </div>
                            </Reveal>
                        ))}
                    </div>
                </section>

                {/* How it works */}
                <section className="mb-28">
                    <Reveal>
                        <SectionLabel>How it works</SectionLabel>
                    </Reveal>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-border/20 border border-border/20">
                        {STEPS.map((step, i) => (
                            <Reveal key={step.title} delay={i * 0.05}>
                                <div className="bg-background p-8 h-full">
                                    <p className="font-mono text-xs text-muted-foreground mb-10">0{i + 1}</p>
                                    <h3 className="text-lg font-medium mb-3">{step.title}</h3>
                                    <p className="text-sm text-muted-foreground leading-relaxed">{step.body}</p>
                                </div>
                            </Reveal>
                        ))}
                    </div>
                </section>

                {/* Commission rules */}
                <section className="mb-28 grid grid-cols-1 lg:grid-cols-[1fr_1.4fr] gap-12">
                    <Reveal>
                        <div>
                            <SectionLabel>How commission works</SectionLabel>
                            <h2 className="text-3xl font-semibold tracking-tight text-balance">
                                Clear terms, agreed up front.
                            </h2>
                        </div>
                    </Reveal>
                    <Reveal delay={0.05}>
                        <ul className="divide-y divide-border/20 border-y border-border/20">
                            {RULES.map((rule) => (
                                <li key={rule} className="py-4 text-sm text-muted-foreground leading-relaxed">
                                    {rule}
                                </li>
                            ))}
                        </ul>
                    </Reveal>
                </section>

                {/* Finder link */}
                <Reveal>
                    <Link
                        href="/partners/finder"
                        className="group mb-20 flex items-center justify-between gap-6 border border-border/20 p-8 hover:bg-foreground/[0.01] transition-colors"
                    >
                        <div>
                            <h3 className="text-lg font-medium mb-1">Looking for a partner?</h3>
                            <p className="text-sm text-muted-foreground">
                                Find the tools, platforms and teams that work with Cencori.
                            </p>
                        </div>
                        <HugeiconsIcon
                            className="shrink-0 text-muted-foreground transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-foreground"
                            color="currentColor"
                            icon={ArrowRight01Icon}
                            size={18}
                            strokeWidth={1.9}
                        />
                    </Link>
                </Reveal>

                {/* Apply CTA */}
                <Reveal delay={0.05}>
                    <div className="relative flex min-h-[360px] items-center justify-center overflow-hidden rounded-2xl bg-white/[0.06] px-6 py-16 text-center sm:min-h-[420px] sm:py-20">
                        <div className="relative z-10 mx-auto max-w-xl">
                            <h2 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
                                Become a Partner.
                            </h2>
                            <p className="mt-4 text-base text-muted-foreground text-balance">
                                Apply with your Cencori account. We review every application and reply by email.
                            </p>
                            <div className="mt-8 flex flex-row items-center justify-center gap-3">
                                <ArrowButton href={APPLY_URL}>Apply now</ArrowButton>
                                <Button asChild className="h-10 rounded-full px-5 text-sm font-semibold" variant="outline">
                                    <Link href="/contact">Talk to us</Link>
                                </Button>
                            </div>
                        </div>
                    </div>
                </Reveal>
            </div>
        </main>
    );
}
