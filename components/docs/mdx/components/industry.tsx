"use client";

import Image from "next/image";
import Link from "next/link";
import React, { createContext, useContext, useEffect, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";

import { cn } from "@/lib/utils";

const ease = "duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]";
const isExternal = (href: string) => /^https?:\/\//.test(href);

/**
 * Layouts being tried on the Use cases page. Pick one with the switcher at
 * the bottom of the page (or ?layout=); the choice stays in the URL.
 * - split: the photo beside the industry, sides alternating
 * - banner: a wide photo with the industry over it, use cases in columns below
 * - gallery: a grid of photo tiles; the chosen industry's use cases show below
 */
const LAYOUTS = ["split", "banner", "gallery"] as const;
type Layout = (typeof LAYOUTS)[number];
const LayoutContext = createContext<Layout>("split");

type IndustryProps = {
  id: string;
  image: string;
  alt: string;
  /** Where the photo's subject sits, as a CSS object-position. */
  position?: string;
  title: string;
  description: string;
  reverse?: boolean;
  children: React.ReactNode;
};

/** Wraps the page's industries and lays them out in the chosen layout. */
export function UseCasesLayout({ children }: { children: React.ReactNode }) {
  const [layout, setLayout] = useState<Layout>("split");
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("layout");
    if (LAYOUTS.includes(fromUrl as Layout)) setLayout(fromUrl as Layout);
  }, []);
  const choose = (next: Layout) => {
    setLayout(next);
    const url = new URL(window.location.href);
    url.searchParams.set("layout", next);
    history.replaceState(null, "", url);
  };

  const industries = React.Children.toArray(children).filter(React.isValidElement) as React.ReactElement<IndustryProps>[];

  return (
    <LayoutContext.Provider value={layout}>
      {layout === "gallery" ? <Gallery industries={industries} /> : children}

      {/* Temporary: compare layouts, then keep one. */}
      <div className="not-prose fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border/60 bg-background/90 p-1 shadow-lg backdrop-blur">
        <span className="px-2 text-[11px] text-muted-foreground">Layout</span>
        {LAYOUTS.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => choose(name)}
            className={cn("rounded-full px-3 py-1 text-[12px] capitalize transition-colors", ease, layout === name ? "bg-foreground text-background" : "text-foreground hover:bg-foreground/[0.08]")}
          >
            {name}
          </button>
        ))}
      </div>
    </LayoutContext.Provider>
  );
}

function Photo({ image, alt, position, sizes, priority }: { image: string; alt: string; position?: string; sizes: string; priority?: boolean }) {
  return <Image src={image} alt={alt} fill sizes={sizes} priority={priority} className="object-cover" style={{ objectPosition: position ?? "center" }} />;
}

/** One industry: its photo, its name, a line on what AI changes there, and its use cases. */
export function Industry({ id, image, alt, position, title, description, reverse, children }: IndustryProps) {
  const layout = useContext(LayoutContext);

  if (layout === "banner") {
    return (
      <section id={id} className="not-prose mt-16 scroll-mt-24 first-of-type:mt-12">
        <div className="relative aspect-[16/9] overflow-hidden rounded-2xl bg-surface sm:aspect-[21/8]">
          <Photo image={image} alt={alt} position={position} sizes="(min-width: 1024px) 1024px, 100vw" />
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

  // split
  return (
    <section id={id} className="not-prose mt-16 scroll-mt-24 first-of-type:mt-12">
      <div className={cn("grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-10", reverse && "md:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]")}>
        <div className={cn("relative aspect-[16/10] overflow-hidden rounded-2xl bg-surface md:aspect-auto md:min-h-[440px]", reverse && "md:order-2")}>
          <Photo image={image} alt={alt} position={position} sizes="(min-width: 768px) 40vw, 100vw" />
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

/** Every industry as a photo tile; the one you pick shows its use cases underneath. */
function Gallery({ industries }: { industries: React.ReactElement<IndustryProps>[] }) {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    const index = industries.findIndex((item) => item.props.id === hash);
    if (index >= 0) setActive(index);
  }, [industries]);
  const current = industries[active]?.props;
  if (!current) return null;

  return (
    <section className="not-prose mt-10">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {industries.map((item, index) => {
          const { id, image, alt, position, title } = item.props;
          const selected = index === active;
          return (
            <button
              key={id}
              id={id}
              type="button"
              onClick={() => {
                setActive(index);
                history.replaceState(null, "", `${window.location.search}#${id}`);
              }}
              className={cn(
                "group relative aspect-[3/4] overflow-hidden rounded-xl bg-surface text-left outline-none ring-offset-2 ring-offset-background transition-all",
                ease,
                selected ? "ring-2 ring-foreground" : "opacity-70 hover:opacity-100",
              )}
            >
              <Photo image={image} alt={alt} position={position} sizes="(min-width: 1024px) 15vw, 50vw" />
              <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
              <span className="absolute inset-x-0 bottom-0 p-3 text-[13px] font-medium leading-4 text-white">{title}</span>
            </button>
          );
        })}
      </div>

      <div key={current.id} className="mt-8 animate-in fade-in duration-300">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground">{current.title}</h2>
        <p className="mt-2 text-[15px] leading-6 text-muted-foreground">{current.description}</p>
        <div className="mt-6 grid gap-x-8 sm:grid-cols-2 lg:grid-cols-3 [&>a]:border-t [&>a]:border-border/60">{current.children}</div>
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
