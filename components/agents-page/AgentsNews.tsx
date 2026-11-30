import Image from "next/image";
import Link from "next/link";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { format } from "date-fns";
import { getAllPosts, getPostUrl } from "@/lib/blog";
import { COLUMN_CROSSES, Cross, OUTER_CROSSES } from "./iso";

/* The latest posts about agents, like the News block on /developers, in this page's frame. */

const AGENT_TAGS = new Set(["Agents", "AI Agents", "Embedded Agents"]);

export function AgentsNews() {
  const posts = getAllPosts()
    .filter((post) => post.tags.some((tag) => AGENT_TAGS.has(tag)))
    .slice(0, 3);
  if (posts.length === 0) return null;

  // No bottom padding: the FAQ continues this frame directly below.
  return (
    <section className="px-4 sm:px-9">
      {/* Joined to the frameworks above: their bottom edge and corner crosses are our top. */}
      <div className="relative mx-auto max-w-7xl border border-t-0 border-black/10">
        {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
          <Cross key={`${x}-${y}`} x={x} y={y} />
        ))}
        <div className="flex items-baseline justify-between gap-6 border-b border-black/10 px-6 py-10 sm:px-8 sm:py-12">
          <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] sm:text-4xl">News</h2>
          <Link className="group inline-flex items-center gap-1 text-sm font-medium" href="/newsroom">
            View all
            <HugeiconsIcon
              className="transition-transform duration-200 group-hover:translate-x-0.5"
              color="currentColor"
              icon={ArrowRight01Icon}
              size={16}
              strokeWidth={1.8}
            />
          </Link>
        </div>

        <div className="relative">
          {posts.length === 3
            ? COLUMN_CROSSES.map(([x, y]) => <Cross desktopOnly key={`${x}-${y}`} x={x} y={y} />)
            : null}
          <div className="grid grid-cols-1 gap-px bg-black/10 md:grid-cols-3">
            {posts.map((post) => (
              <Link className="group flex flex-col bg-white" href={getPostUrl(post)} key={post.slug}>
                {/* Full bleed, pulled out by a pixel so the covers sit over the grid lines and meet. */}
                <div className="relative -mx-px -mt-px aspect-square overflow-hidden bg-black/[0.04]">
                  {post.coverImage ? (
                    <Image
                      alt=""
                      className="object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      fill
                      sizes="(min-width: 768px) 33vw, 100vw"
                      src={post.coverImage}
                    />
                  ) : null}
                </div>
                <div className="p-6 sm:p-8">
                  <h3 className="line-clamp-2 text-[17px] leading-snug font-medium tracking-tight">{post.title}</h3>
                  <p className="mt-2 text-[15px] text-black/50">{format(new Date(post.date), "MMM d, yyyy")}</p>
                </div>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
