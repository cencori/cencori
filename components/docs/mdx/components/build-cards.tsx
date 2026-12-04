import Link from "next/link";
import React from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import AiNetworkIcon from "@hugeicons/core-free-icons/AiNetworkIcon";
import RoboticIcon from "@hugeicons/core-free-icons/RoboticIcon";
import AiBrain01Icon from "@hugeicons/core-free-icons/AiBrain01Icon";
import Invoice03Icon from "@hugeicons/core-free-icons/Invoice03Icon";
import ShieldKeyIcon from "@hugeicons/core-free-icons/ShieldKeyIcon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";

import { cn } from "@/lib/utils";

/** Icons a card can name from MDX, where an icon object can't be passed. "tensor" uses Tensor's own mark. */
const ICONS = {
  models: AiNetworkIcon,
  agents: RoboticIcon,
  memory: AiBrain01Icon,
  billing: Invoice03Icon,
  security: ShieldKeyIcon,
};

/** BuildCards stacked one per row. */
export function BuildCards({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("not-prose my-6 flex flex-col gap-2", className)} {...props} />;
}

/** One path into the docs: an icon, what you'll build, a line on how, and where it goes. */
export function BuildCard({
  href,
  icon,
  title,
  children,
}: {
  href: string;
  icon: keyof typeof ICONS | "tensor";
  title: string;
  children: React.ReactNode;
}) {
  const external = /^https?:\/\//.test(href);
  return (
    <Link
      href={href}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className="group relative flex items-center gap-4 overflow-hidden rounded-xl border border-border/60 bg-surface/40 px-4 py-3.5 no-underline transition-all duration-200 hover:border-border hover:bg-surface hover:shadow-lg"
    >
      {/* A soft light that shows on hover, at the right. */}
      <span className="pointer-events-none absolute -right-10 top-1/2 h-28 w-28 -translate-y-1/2 rounded-full bg-foreground/[0.05] opacity-0 blur-2xl transition-opacity duration-300 group-hover:opacity-100" />
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground ring-1 ring-inset ring-foreground/10">
        {icon === "tensor" ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/tensor/baseb.png" alt="" aria-hidden="true" className="block h-3 w-auto dark:hidden" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/tensor/base.png" alt="" aria-hidden="true" className="hidden h-3 w-auto dark:block" />
          </>
        ) : (
          <HugeiconsIcon icon={ICONS[icon]} className="h-[18px] w-[18px]" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{title}</span>
        <span className="block text-[13px] leading-5 text-muted-foreground">{children}</span>
      </span>
      <HugeiconsIcon
        icon={external ? ArrowUpRight01Icon : ArrowRight01Icon}
        className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-foreground"
      />
    </Link>
  );
}
