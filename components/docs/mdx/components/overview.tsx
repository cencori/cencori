import Link from "next/link";
import React from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import AiNetworkIcon from "@hugeicons/core-free-icons/AiNetworkIcon";
import RoboticIcon from "@hugeicons/core-free-icons/RoboticIcon";
import AiBrain01Icon from "@hugeicons/core-free-icons/AiBrain01Icon";
import Invoice03Icon from "@hugeicons/core-free-icons/Invoice03Icon";
import ShieldKeyIcon from "@hugeicons/core-free-icons/ShieldKeyIcon";
import PlugSocketIcon from "@hugeicons/core-free-icons/PlugSocketIcon";
import SourceCodeIcon from "@hugeicons/core-free-icons/SourceCodeIcon";
import ApiIcon from "@hugeicons/core-free-icons/ApiIcon";
import DashboardSquare02Icon from "@hugeicons/core-free-icons/DashboardSquare02Icon";
import Store01Icon from "@hugeicons/core-free-icons/Store01Icon";
import UserGroupIcon from "@hugeicons/core-free-icons/UserGroupIcon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";

import { cn } from "@/lib/utils";

/** Icons a card can name from MDX, where an icon object can't be passed. */
const ICONS = {
  models: AiNetworkIcon,
  agents: RoboticIcon,
  memory: AiBrain01Icon,
  billing: Invoice03Icon,
  security: ShieldKeyIcon,
  plug: PlugSocketIcon,
  code: SourceCodeIcon,
  api: ApiIcon,
  ui: DashboardSquare02Icon,
  store: Store01Icon,
  tenants: UserGroupIcon,
  layers: Layers01Icon,
};
type IconName = keyof typeof ICONS;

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
    <section className="not-prose relative -mt-2 overflow-hidden rounded-2xl border border-border/60 bg-surface/30">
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
  logo: "tensor";
  title: string;
  href: string;
  cta: string;
  children: React.ReactNode;
}) {
  return (
    <section className="not-prose my-6 flex flex-col gap-4 rounded-2xl border border-border/60 bg-surface/30 p-5 sm:flex-row sm:items-center">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-foreground/[0.06] ring-1 ring-inset ring-foreground/10">
        {logo === "tensor" && <TensorMark className="h-3.5" />}
      </span>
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

/** One way in: an icon, a title, what it's for, and where to start. */
export function PathCard({
  href,
  icon,
  title,
  cta,
  children,
}: {
  href: string;
  icon: IconName;
  title: string;
  cta?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      {...linkProps(href)}
      className="group relative flex flex-col overflow-hidden rounded-xl border border-border/60 bg-surface/30 p-5 no-underline transition-colors duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border hover:bg-surface/50"
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground ring-1 ring-inset ring-foreground/10">
        <HugeiconsIcon icon={ICONS[icon]} className="h-[18px] w-[18px]" />
      </span>
      <p className="mt-4 text-[15px] font-medium text-foreground">{title}</p>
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
