import Link from "next/link";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";

export function AgentsHero() {
  return (
    <section className="px-4 pt-20 pb-24 sm:px-9 sm:pt-28 sm:pb-32">
      <div className="mx-auto max-w-7xl">
        <div className="grid gap-8 lg:grid-cols-[1.4fr_1fr] lg:gap-x-16">
          <h1 className="text-4xl leading-[1.05] font-medium tracking-[-0.04em] text-balance sm:text-5xl lg:text-6xl">
            The infrastructure agents run on.
          </h1>
          <p className="max-w-md lg:self-end text-base leading-relaxed text-black/60 sm:text-lg">
            Build, configure and deploy enterprise-grade agents. In the console,
            in code, or inside your own product.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              className="group inline-flex h-11 items-center gap-1.5 rounded-full bg-black pr-4 pl-5 text-sm font-medium text-white transition-colors hover:bg-black/80"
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
              className="inline-flex h-11 items-center rounded-full border border-black/15 px-5 text-sm font-medium transition-colors hover:border-black/40"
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
