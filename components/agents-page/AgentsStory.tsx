import Image from "next/image";
import Link from "next/link";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Cross, OUTER_CROSSES } from "./iso";

/* A customer story on agents: Dayroom builds its team-chat companion on Cencori.
   The quote is Fikayo Adeleke's, from the story at /stories/dayroom (lib/stories.ts). */

// Photo: cottonbro studio on Pexels (pexels-cottonbro-8467594), resized for the web.
const PHOTO = "/stories/agents-dayroom.jpg";
// Dayroom's wordmark in white, lifted from the story cover (dayroom-braille.jpg) onto transparent.
// A black version sits beside it at /stories/dayroom-logo.png.
const LOGO = { src: "/stories/dayroom-logo-white.png", width: 597, height: 137 };

export function AgentsStory() {
  // No bottom padding: the integrations continue this frame directly below.
  return (
    <section className="px-4 sm:px-9">
      {/* Joined to "What you can build" above: its bottom edge and corner crosses are our top. */}
      <div className="relative mx-auto max-w-7xl border border-t-0 border-black/10">
        {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
          <Cross key={`${x}-${y}`} x={x} y={y} />
        ))}
        {/* Pulled out by a pixel so the photo sits on the frame lines instead of just inside them. */}
        <Link className="group relative -mx-px -mt-px block h-[30rem] overflow-hidden sm:h-[34rem]" href="/stories/dayroom">
          <Image
            alt=""
            className="object-cover object-[50%_48%] transition-transform duration-700 ease-out group-hover:scale-[1.02]"
            fill
            sizes="(min-width: 1280px) 1280px, 100vw"
            src={PHOTO}
          />
          {/* Keeps white text readable on the photo. */}
          <div aria-hidden className="absolute inset-0 bg-black/45" />

          <div className="relative flex h-full flex-col justify-between p-6 text-white sm:p-10">
            <Image alt="Dayroom" className="h-6 w-fit" height={LOGO.height} src={LOGO.src} width={LOGO.width} />

            <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
              <div className="max-w-3xl">
                <blockquote className="text-2xl leading-[1.25] font-medium tracking-[-0.02em] text-balance sm:text-[2rem]">
                  “Cencori has been a really great product for me to use, especially building agents right here on
                  Dayroom.”
                </blockquote>
                <p className="mt-6 text-sm text-white/75">Fikayo Adeleke, Founder, Dayroom</p>
              </div>
              <span className="inline-flex items-center gap-1 text-sm font-medium">
                Read the story
                <HugeiconsIcon
                  className="transition-transform duration-200 group-hover:translate-x-0.5"
                  color="currentColor"
                  icon={ArrowRight01Icon}
                  size={16}
                  strokeWidth={1.8}
                />
              </span>
            </div>
          </div>
        </Link>
      </div>
    </section>
  );
}
