import Link from "next/link";
import React from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";

import { cn } from "@/lib/utils";
import { HeroBeam } from "./hero-beam";


const isExternal = (href: string) => /^https?:\/\//.test(href);
const linkProps = (href: string) => (isExternal(href) ? { target: "_blank", rel: "noopener noreferrer" } : {});

/** Tensor's mark, black on light and white on dark. */
function TensorMark({ className }: { className?: string }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/tensor/baseb.png" alt="" aria-hidden="true" className={cn("block w-auto dark:hidden", className)} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/tensor/base.png" alt="" aria-hidden="true" className={cn("hidden w-auto dark:block", className)} />
    </>
  );
}

function Button({ href, children, primary }: { href: string; children: React.ReactNode; primary?: boolean }) {
  return (
    <Link
      href={href}
      {...linkProps(href)}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium no-underline transition-colors duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
        primary
          ? "bg-foreground text-background hover:bg-foreground/90"
          : "bg-foreground/[0.07] text-foreground hover:bg-foreground/[0.1]",
      )}
    >
      {children}
      {isExternal(href) && <HugeiconsIcon icon={ArrowUpRight01Icon} className="h-3.5 w-3.5" />}
    </Link>
  );
}

/**
 * The top of the docs home: the headline and the way in on the left, a code
 * sample (its children) on the right.
 */
export function OverviewHero({
  title,
  description,
  primaryHref,
  primaryLabel,
  secondaryHref,
  secondaryLabel,
  children,
}: {
  title: string;
  description: string;
  primaryHref: string;
  primaryLabel: string;
  secondaryHref?: string;
  secondaryLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <HeroBeam className="not-prose -mt-2 block">
    <section className="relative overflow-hidden rounded-2xl border border-border/60 bg-surface/30">
      {/* A faint dot grid that fades out toward the code. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.35] [background-image:radial-gradient(var(--color-border)_1px,transparent_1px)] [background-size:16px_16px] [mask-image:linear-gradient(to_right,black,transparent_70%)]"
      />
      <div className="relative grid gap-8 p-6 sm:p-8 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:items-center lg:gap-10">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-[2.5rem] sm:leading-[1.1]">{title}</h1>
          <p className="mt-4 text-[15px] leading-6 text-muted-foreground">{description}</p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Button href={primaryHref} primary>{primaryLabel}</Button>
            {secondaryHref && secondaryLabel && <Button href={secondaryHref}>{secondaryLabel}</Button>}
          </div>
        </div>
        {/* Every tab's code sits in the same fixed box, so switching languages never changes the shape. */}
        <div className="min-w-0 [&_pre]:h-[17.5rem] [&_pre]:overflow-y-auto [&>div>[data-slot=tabs-content]>div]:mt-2">{children}</div>
      </div>
    </section>
    </HeroBeam>
  );
}

/** A one-line banner: a logo, what it is, and a button. */
export function OverviewStrip({
  logo,
  title,
  href,
  cta,
  children,
}: {
  logo?: "tensor";
  title: string;
  href: string;
  cta: string;
  children: React.ReactNode;
}) {
  return (
    <section className="not-prose my-6 flex flex-col gap-4 rounded-2xl border border-border/60 bg-surface/30 p-5 sm:flex-row sm:items-center">
      {logo === "tensor" && (
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-foreground/[0.06] ring-1 ring-inset ring-foreground/10">
          <TensorMark className="h-3.5" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <div className="mt-0.5 text-[13px] leading-5 text-muted-foreground [&_p]:m-0">{children}</div>
      </div>
      <Button href={href}>{cta}</Button>
    </section>
  );
}

/** A section of the docs home: a heading, an optional line under it, and a "view all" link. */
export function OverviewSection({
  id,
  title,
  description,
  href,
  linkLabel = "View all",
  children,
}: {
  id?: string;
  title: string;
  description?: string;
  href?: string;
  linkLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="not-prose mt-14 scroll-mt-24">
      <div className="mb-5 flex items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-foreground">{title}</h2>
          {description && <p className="mt-1.5 text-[13px] leading-5 text-muted-foreground">{description}</p>}
        </div>
        {href && (
          <Link href={href} className="shrink-0 text-[13px] text-muted-foreground no-underline transition-colors duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-foreground">
            {linkLabel}
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

/** A grid of PathCards: two across, or three with `columns={3}`. */
export function PathCards({ columns = 2, children }: { columns?: 2 | 3; children: React.ReactNode }) {
  return (
    <div className={cn("grid gap-3 sm:grid-cols-2", columns === 3 && "lg:grid-cols-3")}>{children}</div>
  );
}

/** One way in: a title, what it's for, and where to start. */
export function PathCard({
  href,
  title,
  cta,
  tag,
  children,
}: {
  href: string;
  title: string;
  /** Which product it runs on, shown top right. */
  tag?: "Platform" | "Tensor";
  cta?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      {...linkProps(href)}
      className="group relative flex flex-col overflow-hidden rounded-xl border border-border/60 bg-surface/30 p-5 no-underline transition-colors duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border hover:bg-surface/50"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-[15px] font-medium text-foreground">{title}</p>
        {tag && (
          <span className="shrink-0 rounded-[4px] bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-400">{tag}</span>
        )}
      </div>
      <div className="mt-1 flex-1 text-[13px] leading-5 text-muted-foreground [&_p]:m-0">{children}</div>
      {cta && (
        <span className="mt-4 inline-flex items-center gap-1 text-[13px] font-medium text-foreground">
          {cta}
          <HugeiconsIcon
            icon={isExternal(href) ? ArrowUpRight01Icon : ArrowRight01Icon}
            className="h-3.5 w-3.5 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-px motion-reduce:transition-none"
          />
        </span>
      )}
    </Link>
  );
}

/** The top of a landing page that has no code sample: a headline and a line under it. */
export function LandingHeader({ title, description }: { title: string; description: string }) {
  return (
    <header className="not-prose max-w-2xl">
      <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-[2.5rem] sm:leading-[1.1]">{title}</h1>
      <p className="mt-4 text-[15px] leading-6 text-muted-foreground">{description}</p>
    </header>
  );
}

/** A row of links to the sections further down the page. */
export function AnchorNav({ items }: { items: { id: string; label: string }[] }) {
  return (
    <nav className="not-prose mt-8 flex flex-wrap gap-2">
      {items.map((item) => (
        <a
          key={item.id}
          href={`#${item.id}`}
          className="rounded-full bg-foreground/[0.06] px-3 py-1 text-[13px] text-foreground no-underline transition-colors duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-foreground/[0.1]"
        >
          {item.label}
        </a>
      ))}
    </nav>
  );
}
