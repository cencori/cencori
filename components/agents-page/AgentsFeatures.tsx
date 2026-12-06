import type { ReactNode } from "react";
import styles from "./AgentsFeatures.module.css";
import { AssistantChat } from "./AssistantChat";
import { CodingAgentShot } from "./CodingAgentShot";
import { FrontDeskChat } from "./FrontDeskChat";
import { VoiceOrb } from "./VoiceOrb";
import { WebsiteWidgetMock } from "./WebsiteWidgetMock";
import { WhatsAppMock } from "./WhatsAppMock";
import { COLUMN_CROSSES, Cross, OUTER_CROSSES } from "./iso";

/* What people build on Cencori. The first row is the agents developers build
   for themselves, the second shows three business agents as working mock-ups,
   and the third is text only. */

type UseCase = {
  title: string;
  body: string;
  /** A product mock-up and how its panel is laid out. Text-only cards have none. */
  visual?: { node: ReactNode; panel: string };
};

const USE_CASES: UseCase[] = [
  {
    title: "Build a coding agent",
    body: "Reads your repo, writes the change and runs the tests, with you approving each step.",
    visual: { node: <CodingAgentShot />, panel: "items-stretch p-0" },
  },
  {
    title: "Build a personal assistant",
    body: "Handles your email, calendar and errands, and remembers how you like things done.",
    visual: { node: <AssistantChat />, panel: "items-stretch justify-center p-0" },
  },
  {
    title: "Build a voice agent",
    body: "Listens to what people say and talks back, in the voice you choose.",
    visual: { node: <VoiceOrb />, panel: "items-stretch p-0" },
  },
  {
    title: "Take orders on WhatsApp",
    body: "Customers browse, order and pay in the chat they already use.",
    visual: { node: <WhatsAppMock />, panel: "items-end justify-center px-6 pt-6 pb-0" },
  },
  {
    title: "Run the front desk",
    body: "Books visits and tables, and flags call-backs for your team.",
    visual: { node: <FrontDeskChat />, panel: "items-stretch justify-center p-5" },
  },
  {
    title: "Answer support on your site",
    body: "Answers from your help pages and hands upset customers to a person.",
    visual: { node: <WebsiteWidgetMock />, panel: "items-stretch px-5 py-3" },
  },
  {
    title: "Give each customer an agent",
    body: "Each customer gets their own agent, data and bill.",
  },
  {
    title: "Automate the busywork",
    body: "Acts in your systems through MCP, with a person approving what matters.",
  },
  {
    title: "Put a copilot in your app",
    body: "A chat that knows your product and remembers each user.",
  },
];

export function AgentsFeatures() {
  // No bottom padding: the Dayroom story continues this frame directly below.
  return (
    <section className="px-4 sm:px-9">
      <div className="mx-auto max-w-7xl">
        {/* Joined to "Three ways to build" above: its bottom edge and corner crosses are our top. */}
        <div className="relative border border-t-0 border-black/10">
          {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
            <Cross key={`${x}-${y}`} x={x} y={y} />
          ))}
          <div className="grid gap-4 border-b border-black/10 px-6 py-10 sm:px-8 sm:py-12 lg:grid-cols-[1.4fr_1fr] lg:items-end">
            <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] text-balance sm:text-4xl">
              What you can build.
            </h2>
          </div>

          <div className="relative">
            {COLUMN_CROSSES.map(([x, y]) => (
              <Cross desktopOnly key={`${x}-${y}`} x={x} y={y} />
            ))}
            <div className="grid grid-cols-1 gap-px bg-black/10 md:grid-cols-2 lg:grid-cols-3">
              {USE_CASES.map((useCase) => (
                <div className={`group flex flex-col bg-white ${styles.card}`} key={useCase.title}>
                  <div className={useCase.visual ? "p-6 pb-2 sm:p-8 sm:pb-2" : "p-6 sm:p-8"}>
                    <h3 className="text-lg font-medium tracking-tight">{useCase.title}</h3>
                    {/* Two lines at most, and always two lines tall, so the visuals line up across a row. */}
                    <p className="mt-2 line-clamp-2 min-h-[3.25em] text-[15px] leading-relaxed text-black/60">
                      {useCase.body}
                    </p>
                  </div>
                  {useCase.visual ? (
                    <div className={`mt-auto flex h-[23rem] overflow-hidden ${useCase.visual.panel}`}>
                      {useCase.visual.node}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
