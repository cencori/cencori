import Image from "next/image";
import Link from "next/link";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { Cross, OUTER_CROSSES } from "./iso";

/* The page's last word: the same two actions as the hero, so it opens and closes alike,
   in white over a dark green photo. */

// Photo: Ines M on Pexels (pexels-inesmfotografie-17214358), resized for the web.
const BACKGROUND = "/brand/agents-cta.jpg";

export function AgentsCta() {
  return (
    <section className="px-4 pb-24 sm:px-9 sm:pb-32">
      {/* Joined to the FAQ above: its bottom edge and corner crosses are our top. */}
      <div className="relative mx-auto max-w-7xl border border-t-0 border-black/10">
        {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
          <Cross key={`${x}-${y}`} x={x} y={y} />
        ))}
        {/* Pulled out by a pixel so the photo sits on the frame lines. Tall, with everything on the base. */}
        <div className="relative -mx-px -mt-px -mb-px grid min-h-[22rem] content-end gap-8 overflow-hidden px-6 pt-24 pb-8 text-white sm:px-8 sm:pb-10 lg:min-h-[28rem] lg:grid-cols-[1.4fr_1fr] lg:items-end lg:gap-x-16">
          <Image alt="" className="object-cover" fill sizes="(min-width: 1280px) 1280px, 100vw" src={BACKGROUND} />
          <div className="relative">
            <h2 className="text-4xl leading-[1.05] font-medium tracking-[-0.04em] text-balance sm:text-5xl">
              Build your first agent today.
            </h2>
            <p className="mt-5 max-w-md text-base leading-relaxed text-white/70 sm:text-lg">
              Start free in the console, or talk to us about agents for your team.
            </p>
          </div>
          <div className="relative flex flex-wrap items-center gap-3 lg:justify-end">
            <Link
              className="group inline-flex h-11 items-center gap-1.5 rounded-full bg-white pr-4 pl-5 text-sm font-medium text-black transition-colors hover:bg-white/85"
              href={getConsoleUrl("/signup")}
            >
              Start building
              <HugeiconsIcon
                className="transition-transform duration-200 group-hover:translate-x-0.5"
                color="currentColor"
                icon={ArrowRight01Icon}
                size={16}
                strokeWidth={1.8}
              />
            </Link>
            <Link
              className="inline-flex h-11 items-center rounded-full border border-white/30 px-5 text-sm font-medium transition-colors hover:border-white/70"
              href="/contact"
            >
              Book a demo
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
