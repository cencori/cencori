import type { Metadata } from "next";
import Link from "next/link";
import { Reveal } from "@/components/landing/Reveal";
import { Button } from "@/components/ui/button";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { StoriesGrid } from "@/components/stories/StoriesGrid";
import { getPartnerStories } from "@/lib/stories";
import { partnerTestimonials, type PartnerTestimonial } from "@/config/partner-testimonials";

export const metadata: Metadata = {
    title: "Partner Network | Cencori",
    description:
        "Join the Cencori Partner Network. Build, deploy and run AI and agents with Cencori.",
};

const PORTAL_URL = "https://partners.cencori.com";
const APPLY_URL = `${PORTAL_URL}/partners/auth`;

const IS_DEV = process.env.NODE_ENV === "development";

/** Layout previews for local dev only. Never rendered in production. */
const SAMPLE_STORIES = [
    { title: "Sample: how an agency ships AI agents for its clients on Cencori", partner: "Sample agency" },
    { title: "Sample: a consultancy's first year in the Partner Network", partner: "Sample consultancy" },
    { title: "Sample: bringing Cencori to banks across West Africa", partner: "Sample reseller" },
];

const SAMPLE_TESTIMONIALS: PartnerTestimonial[] = [
    { quote: "Sample quote. A partner's words about working with Cencori go here, two or three sentences long, in their own voice.", name: "Sample Name", role: "Founder", company: "Sample Co." },
    { quote: "Sample quote. Shorter one.", name: "Sample Name", role: "Head of Partnerships", company: "Sample Co." },
    { quote: "Sample quote. Another partner on what changed for their clients.", name: "Sample Name", role: "CEO", company: "Sample Co." },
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

function Attribution({ testimonial }: { testimonial: PartnerTestimonial }) {
    return (
        <figcaption className="mt-8 flex items-center gap-3">
            {testimonial.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={testimonial.avatar} alt="" className="h-9 w-9 rounded-full object-cover" />
            ) : null}
            <span className="text-sm">
                <span className="block font-medium">{testimonial.name}</span>
                <span className="block text-muted-foreground">
                    {testimonial.role}, {testimonial.company}
                </span>
            </span>
        </figcaption>
    );
}

export default function PartnersPage() {
    const stories = getPartnerStories();
    const usingSamples = partnerTestimonials.length === 0 && IS_DEV;
    const testimonials = usingSamples ? SAMPLE_TESTIMONIALS : partnerTestimonials;
    const [featured, ...rest] = testimonials;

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
                {(stories.length > 0 || IS_DEV) && (
                    <section className="mb-28">
                        <Reveal>
                            <SectionLabel>Partner stories</SectionLabel>
                        </Reveal>
                        <Reveal delay={0.05}>
                            <h2 className="text-3xl font-semibold tracking-tight text-balance mb-12 max-w-2xl">
                                How partners build and grow with Cencori.
                            </h2>
                        </Reveal>
                        {stories.length > 0 ? (
                            <StoriesGrid stories={stories} />
                        ) : (
                            <div className="grid grid-cols-1 gap-x-6 gap-y-12 md:grid-cols-3">
                                {SAMPLE_STORIES.map((story) => (
                                    <div key={story.title}>
                                        <span className="flex aspect-square w-full items-center justify-center rounded-xl border border-dashed border-foreground/20 bg-muted text-xs uppercase tracking-[0.25em] text-muted-foreground">
                                            Sample, dev only
                                        </span>
                                        <span className="mt-5 block text-xl font-medium leading-snug tracking-tight">
                                            {story.title}
                                        </span>
                                        <span className="mt-3 block text-base text-muted-foreground">{story.partner}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>
                )}

                {/* Testimonials */}
                {testimonials.length > 0 && (
                    <section className="mb-28">
                        <Reveal>
                            <SectionLabel>What partners say{usingSamples ? " (sample, dev only)" : ""}</SectionLabel>
                        </Reveal>
                        <Reveal delay={0.05}>
                            <figure className="mb-px border border-border/20 p-8 md:p-12">
                                <blockquote className="text-2xl sm:text-3xl font-medium tracking-tight leading-snug text-balance max-w-4xl">
                                    “{featured.quote}”
                                </blockquote>
                                <Attribution testimonial={featured} />
                            </figure>
                        </Reveal>
                        {rest.length > 0 && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-px bg-border/20 border border-t-0 border-border/20">
                                {rest.map((t, i) => (
                                    <Reveal key={`${t.name}-${i}`} delay={i * 0.05}>
                                        <figure className="bg-background p-8 h-full flex flex-col">
                                            <blockquote className="text-base leading-relaxed flex-1">“{t.quote}”</blockquote>
                                            <Attribution testimonial={t} />
                                        </figure>
                                    </Reveal>
                                ))}
                            </div>
                        )}
                    </section>
                )}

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
