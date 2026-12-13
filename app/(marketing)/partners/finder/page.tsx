"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Reveal } from "@/components/landing/Reveal";
import { partners } from "@/config/partners";
import { Search, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Plus } from "@/components/partners/Plus";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

type PartnerType = "technology" | "solution";

const TABS: { id: PartnerType; label: string }[] = [
    { id: "technology", label: "Technology partners" },
    { id: "solution", label: "Solution partners" },
];

export default function PartnersIndexPage() {
    const [searchQuery, setSearchQuery] = useState("");
    const [tab, setTab] = useState<PartnerType>("technology");

    const inTab = Object.values(partners).filter((p) => (p.type ?? "technology") === tab);
    const query = searchQuery.trim().toLowerCase();
    const filteredPartners = inTab.filter((p) =>
        `${p.name} ${p.category ?? ""}`.toLowerCase().includes(query)
    );

    return (
      <main className="pt-32 pb-24">
                <div className="mx-auto max-w-6xl px-4 md:px-6">
                    <Reveal>
                        <h1 className="text-center text-[2.75rem] sm:text-[4rem] font-semibold tracking-[-0.04em] leading-[1.05] mb-10">
                            Find a Partner
                        </h1>
                    </Reveal>

                    {/* Tabs: centred, outside the frame */}
                    <Reveal delay={0.05}>
                        <div className="mb-10 flex justify-center">
                            <div role="tablist" aria-label="Partner type" className="inline-flex rounded-full border border-border/60 p-1">
                                {TABS.map((t) => (
                                    <button
                                        key={t.id}
                                        type="button"
                                        role="tab"
                                        aria-selected={tab === t.id}
                                        onClick={() => setTab(t.id)}
                                        className={`h-9 rounded-full px-5 text-sm transition-colors ${
                                            tab === t.id
                                                ? "bg-foreground text-background"
                                                : "text-muted-foreground hover:text-foreground"
                                        }`}
                                    >
                                        {t.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </Reveal>

                    {/* Search, sitting directly on the grid and running its full width */}
                    <Reveal delay={0.05}>
                        <div className="relative border border-border/60">
                            <Plus className="left-0 top-0" />
                            <Plus className="left-full top-0" />
                            <Search className="absolute left-5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                            <input
                                type="text"
                                placeholder="Search partners..."
                                aria-label="Search partners"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="h-14 w-full bg-transparent pl-12 pr-5 text-sm placeholder:text-muted-foreground focus:outline-none focus:bg-foreground/[0.02] transition-colors"
                            />
                        </div>
                    </Reveal>

                    {/* Partners grid: each card draws its right and bottom edge, so empty cells stay empty */}
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 border-l border-border/60">
                        {filteredPartners.length > 0 ? (
                            filteredPartners.map((partner, i) => (
                                <Reveal key={partner.slug} delay={i * 0.05} className="relative border-r border-b border-border/60">
                                    <Plus className="left-0 top-0" />
                                    <Plus className="left-full top-0" />
                                    <Plus className="left-0 top-full" />
                                    <Plus className="left-full top-full" />
                                    <Link
                                        href={`/partners/${partner.slug}`}
                                        className="group relative p-8 hover:bg-foreground/[0.02] transition-colors h-full flex flex-col"
                                    >
                                        <div className="flex justify-between items-start mb-12">
                                            <div className={`${partner.logoWide ? "h-10 w-36 py-1.5 justify-start" : "h-10 w-10 justify-center"} text-foreground group-hover:scale-110 transition-transform duration-500 flex items-center`}>
                                                {partner.logo ? (
                                                    <partner.logo className="h-full w-full object-contain" />
                                                ) : (
                                                    <div className="h-full w-full bg-foreground/5" />
                                                )}
                                            </div>
                                            <ArrowUpRight className="h-4 w-4 text-muted-foreground group-hover:text-foreground group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all" />
                                        </div>
                                        <h3 className="text-lg font-medium mb-3">{partner.name}</h3>
                                        <p className="text-sm text-muted-foreground leading-relaxed flex-1">
                                            {partner.hero.subtitle}
                                        </p>
                                    </Link>
                                </Reveal>
                            ))
                        ) : (
                            <div className="relative col-span-full px-6 py-32 text-center border-r border-b border-border/60">
                                <Plus className="left-0 top-full" />
                                <Plus className="left-full top-full" />
                                {inTab.length === 0 && tab === "solution" ? (
                                    <>
                                        <p className="text-lg font-medium">Solution partners are on their way.</p>
                                        <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
                                            Agencies and consultancies that build on Cencori for their clients will be listed here.
                                        </p>
                                        <a
                                            href="https://partners.cencori.com"
                                            className="mt-6 inline-flex h-10 items-center rounded-full bg-foreground px-5 text-sm font-semibold text-background"
                                        >
                                            Become a partner
                                        </a>
                                    </>
                                ) : (
                                    <p className="text-sm text-muted-foreground">No partners match &ldquo;{searchQuery}&rdquo;.</p>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Become a partner */}
                    <Reveal delay={0.2}>
                        <div className="relative mt-20 flex min-h-[360px] items-center justify-center overflow-hidden rounded-2xl bg-white/[0.06] px-6 py-16 text-center sm:min-h-[420px] sm:py-20">
                            <div className="relative z-10 mx-auto max-w-xl">
                                <h2 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
                                    Become a Partner.
                                </h2>
                                <p className="mt-4 text-base text-muted-foreground text-balance">
                                    Build, deploy and run AI and agents with Cencori.
                                </p>
                                <div className="mt-8 flex flex-row items-center justify-center gap-3">
                                    <Button asChild className="group h-10 rounded-full pr-2 pl-5 text-sm font-semibold">
                                        <Link href="/partners">
                                            Learn about the program
                                            <HugeiconsIcon
                                                className="transition-transform duration-200 group-hover:translate-x-0.5"
                                                color="currentColor"
                                                icon={ArrowRight01Icon}
                                                size={14}
                                                strokeWidth={1.9}
                                            />
                                        </Link>
                                    </Button>
                                    <Button asChild className="h-10 rounded-full px-5 text-sm font-semibold" variant="outline">
                                        <a href="https://partners.cencori.com">Apply</a>
                                    </Button>
                                </div>
                            </div>
                        </div>
                    </Reveal>
                </div>
            </main>
    );
}
