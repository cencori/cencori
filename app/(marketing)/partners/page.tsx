import type { Metadata } from "next";
import Link from "next/link";
import { Reveal } from "@/components/landing/Reveal";
import { Button } from "@/components/ui/button";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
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

/** A "+" centred on a corner or joint of a bordered block. Position it with top/left classes. */
function Plus({ className }: { className: string }) {
    return (
        <span
            aria-hidden="true"
            className={`pointer-events-none absolute z-10 flex h-3 w-3 -translate-x-1/2 -translate-y-1/2 items-center justify-center font-mono text-[13px] leading-none text-muted-foreground/70 select-none ${className}`}
        >
            +
        </span>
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
        <main className="pt-32 pb-24">
            <div className="mx-auto max-w-6xl px-4 md:px-6">
                {/* Hero */}
                <section className="mb-28">
                    <Reveal>
                        <SectionLabel>Partner Network</SectionLabel>
                    </Reveal>
                    <Reveal delay={0.05}>
                        <h1 className="text-[2.75rem] sm:text-[4rem] font-semibold tracking-[-0.04em] leading-[1.05] mb-8 max-w-3xl">
                            Cencori Partner Network.
                        </h1>
                    </Reveal>
                    <Reveal delay={0.1}>
                        <p className="text-base sm:text-lg text-muted-foreground leading-[1.7] max-w-xl mb-10">
                            Build, deploy and run AI and agents with Cencori.
                        </p>
                    </Reveal>
                    <Reveal delay={0.15}>
                        <div className="flex flex-wrap items-center gap-3">
                            <ArrowButton href={APPLY_URL}>Apply to become a partner</ArrowButton>
                            <Button asChild className="h-10 rounded-full px-5 text-sm font-semibold" variant="outline">
                                <Link href="/partners/finder">Find a partner</Link>
                            </Button>
                        </div>
                    </Reveal>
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
                                <Plus className="hidden md:flex left-1/3 top-0" />
                                <Plus className="hidden md:flex left-2/3 top-0" />
                                <Plus className="hidden md:flex left-1/3 top-full" />
                                <Plus className="hidden md:flex left-2/3 top-full" />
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

                {/* Finder link */}
                <Reveal>
                    <div className="relative mb-20">
                    <Plus className="left-0 top-0" />
                    <Plus className="left-full top-0" />
                    <Plus className="left-0 top-full" />
                    <Plus className="left-full top-full" />
                    <Link
                        href="/partners/finder"
                        className="group flex items-center justify-between gap-6 border border-border/60 p-8 hover:bg-foreground/[0.01] transition-colors"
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
                    </div>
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
