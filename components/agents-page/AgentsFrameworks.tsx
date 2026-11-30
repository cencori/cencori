import type { ReactNode } from "react";
import { CrewAI, Dify, LangChain, LangGraph, LlamaIndex, Microsoft, N8n, OpenAI } from "@/components/icons/provider-icons";
import { Cross, OUTER_CROSSES } from "./iso";

/* Frameworks agents can be built with on Cencori: each points at Cencori's
   OpenAI-compatible API (see content/docs/platform/agent-frameworks.mdx and
   content/docs/integrations/). Logos are the official marks, shown in black. */

const SIZE = 30;

/** Logos stored as white SVGs in /public, shown black. */
function PublicMark({ src, label }: { src: string; label: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a small static SVG
    <img alt={label} className="h-[26px] w-auto invert" src={src} />
  );
}

const FRAMEWORKS: { name: string; logo: ReactNode }[] = [
  { name: "Vercel AI SDK", logo: <PublicMark label="Vercel" src="/vercel.svg" /> },
  { name: "OpenAI Agents SDK", logo: <OpenAI size={SIZE} /> },
  { name: "LangChain", logo: <LangChain size={SIZE} /> },
  { name: "LangGraph", logo: <LangGraph size={SIZE} /> },
  { name: "LlamaIndex", logo: <LlamaIndex size={SIZE} /> },
  { name: "CrewAI", logo: <CrewAI size={SIZE} /> },
  { name: "AutoGen", logo: <Microsoft size={SIZE} /> },
  { name: "Mastra", logo: <PublicMark label="Mastra" src="/logos/mastra.svg" /> },
  { name: "n8n", logo: <N8n size={SIZE} /> },
  { name: "Dify", logo: <Dify size={SIZE} /> },
];

export function AgentsFrameworks() {
  // No bottom padding: the news continues this frame directly below.
  return (
    <section className="px-4 sm:px-9">
      {/* Joined to the layers above: their bottom edge and corner crosses are our top. */}
      <div className="relative mx-auto max-w-7xl border border-t-0 border-black/10">
        {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
          <Cross key={`${x}-${y}`} x={x} y={y} />
        ))}
        <div className="border-b border-black/10 px-6 py-10 sm:px-8 sm:py-12">
          <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] text-balance sm:text-4xl">
            Works with your framework.
          </h2>
        </div>

        <ul className="grid grid-cols-2 gap-px bg-black/10 sm:grid-cols-3 lg:grid-cols-5">
          {FRAMEWORKS.map((framework) => (
            <li className="flex flex-col items-center justify-center gap-4 bg-white px-4 py-10 text-black" key={framework.name}>
              <span className="flex h-8 items-center">{framework.logo}</span>
              <span className="text-[14px] text-black/60">{framework.name}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
