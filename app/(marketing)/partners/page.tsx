import type { Metadata } from "next";
import Link from "next/link";
import { Reveal } from "@/components/landing/Reveal";
import { Button } from "@/components/ui/button";
import { ArrowRight01Icon, ChartIncreaseIcon, CodeIcon, HandshakeIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { StoriesGrid } from "@/components/stories/StoriesGrid";
import { getStories, storyHref, type Story } from "@/lib/stories";

export const metadata: Metadata = {
    title: "Partner Network | Cencori",
    description:
        "Join the Cencori Partner Network. Build, deploy and run AI and agents with Cencori.",
};

const PORTAL_URL = "https://partners.cencori.com";
const APPLY_URL = `${PORTAL_URL}/partners/auth`;

const BENEFITS = [
    {
        icon: HandshakeIcon,
        title: "Co-sell with Cencori",
        body: "Bring Cencori to the businesses you already work with. We sell alongside you, and you earn on every customer you bring.",
    },
    {
        icon: CodeIcon,
        title: "Co-build and deploy",
        body: "Build AI products and agents for your clients on Cencori's models, agent infrastructure and APIs, with the Cencori team behind you.",
    },
    {
        icon: ChartIncreaseIcon,
        title: "Take customers from ambition to outcome",
        body: "Your industry knowledge and client relationships, our infrastructure. Together we turn AI plans into products running in production.",
    },
];

const PARTNER_TYPES = [
    {
        title: "Referral Partner",
        who: "Individuals and businesses",
        body: "You introduce businesses to Cencori. When a referral becomes a paying customer, you earn an agreed commission.",
    },
    {
        title: "Distribution / Implementation Partner",
        who: "Agencies, consultancies and technology companies",
        body: "You sell, build or implement Cencori-powered solutions for your clients on a repeat basis, with commission set by how involved you are.",
    },
];

const STEPS = [
    {
        title: "Apply",
        body: "Sign in with your Cencori account and tell us who you are and how you'll work with Cencori. It takes a couple of minutes.",
    },
    {
        title: "Get approved",
        body: "The Cencori team reviews every application and replies by email. Once you're in, we agree your terms together.",
    },
    {
        title: "Start building and selling",
        body: "Your partner dashboard opens. Register the businesses you bring and start building with them on Cencori.",
    },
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

/** The /agents page's corner crosshair, centred on a corner or joint. Position it with top/left classes. */
function Plus({ className }: { className: string }) {
    return (
        <svg
            aria-hidden
            className={`pointer-events-none absolute z-10 size-[15px] -translate-x-1/2 -translate-y-1/2 text-foreground/45 ${className}`}
            fill="none"
            viewBox="0 0 15 15"
        >
            <path d="M7.5 0v15M0 7.5h15" stroke="currentColor" strokeWidth={1} />
        </svg>
    );
}

/** Partner wordmarks, same files as the landing page rail, drawn pure white over the hero picture. */
const PARTNER_LOGOS = [
    { name: "Quality", src: "/logos/partners/quality.svg" },
    { name: "CostGraph", src: "/logos/partners/costgraph.svg", large: true },
    { name: "Spitch", src: "/logos/partners/spitch.png" },
    { name: "Univad", src: "/logos/partners/univad-white.png" },
    { name: "Celo", src: "/logos/partners/celo.png", small: true },
] as const;

/** The logos scrolling on a loop: two identical tracks, each sliding its own width. */
function LogoRail() {
    const track = (copy: boolean) => (
        <ul
            aria-hidden={copy || undefined}
            className="flex shrink-0 items-center gap-16 pr-16 animate-marquee motion-reduce:[animation-play-state:paused]"
        >
            {PARTNER_LOGOS.map((logo) => (
                <li key={logo.name} className="flex h-10 shrink-0 items-center">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src={logo.src}
                        alt={copy ? "" : logo.name}
                        className={`w-auto object-contain opacity-80 brightness-0 invert ${"large" in logo ? "h-10" : "small" in logo ? "h-5" : "h-7"}`}
                    />
                </li>
            ))}
        </ul>
    );
    return (
        <div className="mt-20 flex w-full overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_15%,black_85%,transparent)]">
            {track(false)}
            {track(true)}
            {track(true)}
        </div>
    );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
    return (
        <p className="text-[11px] font-medium uppercase tracking-[0.25em] text-muted-foreground mb-6">
            {children}
        </p>
    );
}

function Attribution({ story }: { story: Story }) {
    return (
        <figcaption className="mt-8 text-sm">
            <span className="block font-medium">{story.quote!.by}</span>
            <span className="block text-muted-foreground">Read the story →</span>
        </figcaption>
    );
}

export default function PartnersPage() {
    const all = [...getStories()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    const stories = all.slice(0, 6);
    const quoted = all.filter((story) => story.quote);
    const [featured, ...rest] = [
        ...quoted.filter((story) => story.featured),
        ...quoted.filter((story) => !story.featured),
    ];

    return (
        <main className="pb-24">
            {/* Hero: full-bleed picture that fades into the page below */}
            <section className="relative isolate mb-20 overflow-hidden">
                <div aria-hidden="true" className="absolute inset-0 -z-10">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/partners/hero.webp" alt="" className="h-full w-full object-cover object-center" fetchPriority="high" />
                    <div className="absolute inset-0 bg-black/45" />
                    <div className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/60 to-transparent" />
                    <div className="absolute inset-x-0 bottom-0 h-[55%] bg-gradient-to-b from-transparent via-background/70 to-background" />
                </div>
                <div className="mx-auto flex max-w-6xl flex-col items-center px-4 pt-44 pb-16 text-center text-white md:px-6 md:pt-52">
                    <Reveal delay={0.05}>
                        <h1 className="text-[2.75rem] sm:text-[4rem] font-semibold tracking-[-0.04em] leading-[1.05] mb-8 max-w-3xl">
                            Cencori Partner Network.
                        </h1>
                    </Reveal>
                    <Reveal delay={0.1}>
                        <p className="mx-auto text-base sm:text-lg text-white/75 leading-[1.7] max-w-xl mb-10">
                            Build, deploy and run AI and agents with Cencori.
                        </p>
                    </Reveal>
                    <Reveal delay={0.15}>
                        <div className="flex flex-wrap items-center justify-center gap-3">
                            <ArrowButton href={APPLY_URL}>Become a partner</ArrowButton>
                            <Button asChild className="h-10 rounded-full px-5 text-sm font-semibold" variant="outline">
                                <Link href="/partners/finder">Find a partner</Link>
                            </Button>
                        </div>
                    </Reveal>
                    <Reveal delay={0.2} className="w-full">
                        <LogoRail />
                    </Reveal>
                </div>
            </section>

            <div className="mx-auto max-w-6xl px-4 md:px-6">

                {/* Benefits */}
                <section className="mb-28">
                    <Reveal>
                        <h2 className="mx-auto mb-12 max-w-3xl text-center text-[2rem] sm:text-[2.75rem] font-semibold tracking-[-0.03em] leading-[1.1] text-balance">
                            Partnerships that end in production.
                        </h2>
                    </Reveal>
                    <div className="relative grid grid-cols-1 md:grid-cols-3 gap-px bg-border/60 border border-border/60">
                        <Plus className="left-0 top-0" />
                        <Plus className="left-full top-0" />
                        <Plus className="left-0 top-full" />
                        <Plus className="left-full top-full" />
                        <Plus className="hidden md:block left-1/3 top-0" />
                        <Plus className="hidden md:block left-2/3 top-0" />
                        <Plus className="hidden md:block left-1/3 top-full" />
                        <Plus className="hidden md:block left-2/3 top-full" />
                        {BENEFITS.map((benefit, i) => (
                            <Reveal key={benefit.title} delay={i * 0.05}>
                                <div className="bg-background p-8 h-full flex flex-col">
                                    <HugeiconsIcon icon={benefit.icon} size={22} strokeWidth={1.5} color="currentColor" />
                                    <h3 className="mt-10 text-xl font-medium tracking-tight leading-snug">{benefit.title}</h3>
                                    <p className="mt-3 text-sm text-muted-foreground leading-relaxed">{benefit.body}</p>
                                </div>
                            </Reveal>
                        ))}
                    </div>
                </section>

                {/* Ways to partner: one wide split card, to break up the two grids */}
                <section className="mb-28">
                    <Reveal>
                        <div className="relative grid grid-cols-1 lg:grid-cols-2 border border-border/60">
                            <Plus className="left-0 top-0" />
                            <Plus className="left-full top-0" />
                            <Plus className="left-0 top-full" />
                            <Plus className="left-full top-full" />
                            <Plus className="hidden lg:block left-1/2 top-0" />
                            <Plus className="hidden lg:block left-1/2 top-full" />
                            <div className="relative min-h-[280px] overflow-hidden border-b border-border/60 lg:min-h-[460px] lg:border-b-0 lg:border-r">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                    src="/partners/hero.webp"
                                    alt=""
                                    loading="lazy"
                                    className="absolute inset-0 h-full w-full scale-[1.6] object-cover object-[78%_30%]"
                                />
                                <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
                                <p className="absolute bottom-8 left-8 right-8 text-2xl sm:text-3xl font-semibold tracking-tight leading-tight text-white text-balance">
                                    Two ways to partner.
                                </p>
                            </div>
                            <div className="flex flex-col divide-y divide-border/60">
                                {PARTNER_TYPES.map((type) => (
                                    <div key={type.title} className="flex flex-1 flex-col justify-center p-8 md:p-10">
                                        <p className="text-xs text-muted-foreground">{type.who}</p>
                                        <h3 className="mt-6 text-xl font-medium tracking-tight leading-snug">{type.title}</h3>
                                        <p className="mt-3 text-sm text-muted-foreground leading-relaxed max-w-md">{type.body}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </Reveal>
                </section>

                {/* How to become a partner */}
                <section className="mb-28">
                    <div className="mb-12 flex flex-wrap items-end justify-between gap-6">
                        <Reveal>
                            <h2 className="max-w-3xl text-[2rem] sm:text-[2.75rem] font-semibold tracking-[-0.03em] leading-[1.1] text-balance">
                                Become a partner in three steps.
                            </h2>
                        </Reveal>
                        <Reveal delay={0.05}>
                            <ArrowButton href={APPLY_URL}>Become a partner</ArrowButton>
                        </Reveal>
                    </div>
                    <div className="relative grid grid-cols-1 md:grid-cols-3 gap-px bg-border/60 border border-border/60">
                        <Plus className="left-0 top-0" />
                        <Plus className="left-full top-0" />
                        <Plus className="left-0 top-full" />
                        <Plus className="left-full top-full" />
                        <Plus className="hidden md:block left-1/3 top-0" />
                        <Plus className="hidden md:block left-2/3 top-0" />
                        <Plus className="hidden md:block left-1/3 top-full" />
                        <Plus className="hidden md:block left-2/3 top-full" />
                        {STEPS.map((step, i) => (
                            <Reveal key={step.title} delay={i * 0.05}>
                                <div className="bg-background p-8 h-full flex flex-col">
                                    <p className="font-mono text-xs text-muted-foreground">0{i + 1}</p>
                                    <h3 className="mt-10 text-xl font-medium tracking-tight leading-snug">{step.title}</h3>
                                    <p className="mt-3 text-sm text-muted-foreground leading-relaxed">{step.body}</p>
                                </div>
                            </Reveal>
                        ))}
                    </div>
                </section>

                {/* Stories */}
                <section className="mb-28">
                    <Reveal>
                        <SectionLabel>Stories</SectionLabel>
                    </Reveal>
                    <div className="mb-12 flex flex-wrap items-end justify-between gap-6">
                        <Reveal delay={0.05}>
                            <h2 className="text-3xl font-semibold tracking-tight text-balance max-w-2xl">
                                Teams building and running AI on Cencori.
                            </h2>
                        </Reveal>
                        <Link href="/stories" className="text-sm text-muted-foreground hover:text-foreground transition-colors">
                            All stories →
                        </Link>
                    </div>
                    <StoriesGrid stories={stories} />
                </section>

                {/* Testimonials */}
                {featured && (
                    <section className="mb-28">
                        <Reveal>
                            <SectionLabel>What they say</SectionLabel>
                        </Reveal>
                        <div className="relative">
                        <Plus className="left-0 top-0" />
                        <Plus className="left-full top-0" />
                        <Plus className="left-0 top-full" />
                        <Plus className="left-full top-full" />
                        <Reveal delay={0.05}>
                            <Link href={storyHref(featured)} className="group block border border-border/60 p-8 md:p-12 hover:bg-foreground/[0.01] transition-colors">
                                <blockquote className="text-2xl sm:text-3xl font-medium tracking-tight leading-snug text-balance max-w-4xl">
                                    “{featured.quote!.text}”
                                </blockquote>
                                <Attribution story={featured} />
                            </Link>
                        </Reveal>
                        {rest.length > 0 && (
                            <div className="relative grid grid-cols-1 md:grid-cols-3 gap-px bg-border/60 border border-t-0 border-border/60">
                                <Plus className="left-0 top-0" />
                                <Plus className="left-full top-0" />
                                <Plus className="hidden md:block left-1/3 top-0" />
                                <Plus className="hidden md:block left-2/3 top-0" />
                                <Plus className="hidden md:block left-1/3 top-full" />
                                <Plus className="hidden md:block left-2/3 top-full" />
                                {rest.map((story, i) => (
                                    <Reveal key={story.slug} delay={i * 0.05}>
                                        <Link href={storyHref(story)} className="bg-background p-8 h-full flex flex-col hover:bg-foreground/[0.01] transition-colors">
                                            <blockquote className="text-base leading-relaxed flex-1">“{story.quote!.text}”</blockquote>
                                            <Attribution story={story} />
                                        </Link>
                                    </Reveal>
                                ))}
                            </div>
                        )}
                        </div>
                    </section>
                )}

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
                            </div>
                        </div>
                    </div>
                </Reveal>
            </div>
        </main>
    );
}
