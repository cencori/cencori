"use client";

import Link from "next/link";
import { BorderBeam } from "border-beam";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@/components/ui/button";
import { getConsoleUrl } from "@/lib/auth-redirect";

export function AgentsHero() {
  return (
    <section className="relative flex min-h-[88svh] items-center justify-center overflow-hidden px-4 pt-24 pb-16">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[520px] sm:h-[620px]"
        style={{
          background:
            "radial-gradient(ellipse 55% 65% at 50% -8%, rgba(216, 205, 255, 0.95) 0%, rgba(150, 124, 255, 0.5) 32%, rgba(88, 62, 190, 0.18) 55%, transparent 75%)",
        }}
      />
      <div className="relative z-10 mx-auto max-w-6xl text-center">
        <BorderBeam
          borderRadius={999}
          className="mb-8 inline-block"
          colorVariant="colorful"
          size="md"
          strength={0.59}
        >
          <Link
            className="group inline-flex items-center gap-2 rounded-full bg-white/5 py-2 pr-3 pl-4 text-[13px] text-white/80 backdrop-blur transition-colors hover:text-white"
            href="/docs/observability"
          >
            Trace any agent, any framework
            <HugeiconsIcon
              className="transition-transform duration-200 group-hover:translate-x-0.5"
              color="currentColor"
              icon={ArrowRight01Icon}
              size={14}
              strokeWidth={1.9}
            />
          </Link>
        </BorderBeam>
        <p className="mb-4 text-sm font-medium text-white/60">Agent Infrastructure</p>
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
          <span className="block">Everything an agent</span>
          <span className="block">needs in production.</span>
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-base text-muted-foreground sm:text-lg">
          Models, runtime, memory, tools, control, observability and billing
          for agents. Bring your own framework. Use one piece or all of them.
        </p>
        <div className="mt-8 flex flex-row items-center justify-center gap-3">
          <Button asChild className="group h-10 rounded-full pr-2 pl-5 text-sm font-semibold">
            <Link href={getConsoleUrl("/signup")}>
              Start building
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
            <Link href="/docs/agents-sdk/overview">Read the docs</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
