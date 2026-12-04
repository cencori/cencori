import Image from "next/image";
import Link from "next/link";
import React from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";

import { cn } from "@/lib/utils";

const ease = "duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]";
const isExternal = (href: string) => /^https?:\/\//.test(href);

/**
 * One industry on the Use cases page: a photo on one side, and on the other
 * its name, a line on what AI changes there, and its use cases as rows.
 * `reverse` puts the photo on the right, so the page alternates.
 */
export function Industry({
  id,
  image,
  alt,
  position = "center",
  title,
  description,
  reverse,
  children,
}: {
  id: string;
  image: string;
  alt: string;
  /** Where the photo's subject sits, as a CSS object-position. */
  position?: string;
  title: string;
  description: string;
  reverse?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="not-prose mt-16 scroll-mt-24 first-of-type:mt-12">
      <div className={cn("grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-10", reverse && "md:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]")}>
        <div className={cn("relative aspect-[16/10] overflow-hidden rounded-2xl bg-surface md:aspect-auto md:min-h-[440px]", reverse && "md:order-2")}>
          <Image
            src={image}
            alt={alt}
            fill
            sizes="(min-width: 768px) 40vw, 100vw"
            className="object-cover"
            style={{ objectPosition: position }}
          />
        </div>
        <div className="flex flex-col justify-center">
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h2>
          <p className="mt-2 text-[15px] leading-6 text-muted-foreground">{description}</p>
          <div className="mt-6 divide-y divide-border/60 border-y border-border/60">{children}</div>
        </div>
      </div>
    </section>
  );
}

/** One use case: what it is, which product runs it, and where to start. */
export function UseCase({
  href,
  tag,
  title,
  children,
}: {
  href: string;
  tag: "Platform" | "Tensor";
  title: string;
  children: React.ReactNode;
}) {
  const external = isExternal(href);
  return (
    <Link
      href={href}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className={cn("group flex items-start gap-4 py-4 no-underline transition-colors", ease)}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn("text-[15px] font-medium text-foreground/90 transition-colors group-hover:text-foreground", ease)}>{title}</span>
          <span className="rounded-[4px] bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-400">{tag}</span>
        </div>
        <div className="mt-1 text-[13px] leading-5 text-muted-foreground [&_p]:m-0">{children}</div>
      </div>
      <HugeiconsIcon
        icon={external ? ArrowUpRight01Icon : ArrowRight01Icon}
        className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-all group-hover:translate-x-px group-hover:text-foreground motion-reduce:transition-none", ease)}
      />
    </Link>
  );
}
