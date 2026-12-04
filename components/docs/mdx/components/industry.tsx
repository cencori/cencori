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
 * One industry on the Use cases page: a wide photo with the industry's name
 * and what AI changes there over it, and its use cases in columns below.
 */
export function Industry({
  id,
  image,
  alt,
  position = "center",
  title,
  description,
  children,
}: {
  id: string;
  image: string;
  alt: string;
  /** Where the photo's subject sits, as a CSS object-position. */
  position?: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="not-prose mt-16 scroll-mt-24 first-of-type:mt-12">
      <div className="relative aspect-[16/9] overflow-hidden rounded-2xl bg-surface sm:aspect-[21/8]">
        <Image
          src={image}
          alt={alt}
          fill
          sizes="(min-width: 1024px) 1024px, 100vw"
          className="object-cover"
          style={{ objectPosition: position }}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-6 sm:p-8">
          <h2 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">{title}</h2>
          <p className="mt-1.5 max-w-xl text-[14px] leading-6 text-white/80">{description}</p>
        </div>
      </div>
      <div className="mt-6 grid gap-x-8 sm:grid-cols-2 lg:grid-cols-3 [&>a]:border-t [&>a]:border-border/60">{children}</div>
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
