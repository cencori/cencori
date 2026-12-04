import Link from "next/link";
import React from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import AiNetworkIcon from "@hugeicons/core-free-icons/AiNetworkIcon";
import RoboticIcon from "@hugeicons/core-free-icons/RoboticIcon";
import AiBrain01Icon from "@hugeicons/core-free-icons/AiBrain01Icon";
import Invoice03Icon from "@hugeicons/core-free-icons/Invoice03Icon";
import ShieldKeyIcon from "@hugeicons/core-free-icons/ShieldKeyIcon";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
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
  desktop: ComputerIcon,
};

/** A grid of BuildCards: one column on phones, two on tablets, three on wide screens. */
export function BuildCards({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("not-prose my-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3", className)} {...props} />;
}

/** One path into the docs: an icon, what you'll build, a line on how, and where it goes. */
export function BuildCard({
  href,
  icon,
  title,
  children,
}: {
  href: string;
  icon: keyof typeof ICONS;
  title: string;
  children: React.ReactNode;
}) {
  const external = /^https?:\/\//.test(href);
  return (
    <Link
      href={href}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className="group relative flex flex-col gap-3 overflow-hidden rounded-xl border border-border/60 bg-surface/40 p-5 no-underline transition-all duration-200 hover:-translate-y-0.5 hover:border-border hover:bg-surface hover:shadow-lg"
    >
      {/* A soft light that follows the hover, top right. */}
      <span className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-foreground/[0.04] opacity-0 blur-2xl transition-opacity duration-300 group-hover:opacity-100" />
      <div className="flex items-center justify-between">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground ring-1 ring-inset ring-foreground/10">
          <HugeiconsIcon icon={ICONS[icon]} className="h-[18px] w-[18px]" />
        </span>
        <HugeiconsIcon
          icon={external ? ArrowUpRight01Icon : ArrowRight01Icon}
          className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-foreground"
        />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-[13px] leading-5 text-muted-foreground">{children}</p>
      </div>
    </Link>
  );
}
