import { User02Icon } from "@hugeicons/core-free-icons";
import { createElement } from "react";
import styles from "./AgentsFeatures.module.css";

/* A WhatsApp chat (dark mode) with a business's Cencori agent taking an order.
   Hovering the card replays the conversation. */

type Message =
  | { kind: "in"; text: string; time: string }
  | { kind: "out"; text: string; time: string }
  | { kind: "order"; time: string };

const CONVERSATION: Message[] = [
  { kind: "in", text: "Hi Tolu, it's Kola. Your usual order: 2 bags of rice and a crate of eggs?", time: "9:41 AM" },
  { kind: "out", text: "Yes please. Deliver today", time: "9:42 AM" },
  { kind: "order", time: "9:42 AM" },
  { kind: "in", text: "Paid, thank you! It arrives between 2 and 4pm.", time: "9:44 AM" },
];


function Ticks() {
  return (
    <svg aria-hidden className="inline-block" fill="none" height="9" viewBox="0 0 16 10" width="14">
      <path d="M1 5.5 3.8 8.3 10 1.7M6.4 8.3 12.6 1.7" stroke="#53bdeb" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
    </svg>
  );
}

function Verified() {
  return (
    <svg aria-hidden className="inline-block" height="11" viewBox="0 0 24 24" width="11">
      <path
        d="M12 1.5l2.6 1.9 3.2-.1 1 3 2.6 1.9-1 3.1 1 3-2.6 1.9-1 3-3.2-.1L12 22.5l-2.6-1.9-3.2.1-1-3-2.6-1.9 1-3-1-3.1L5.2 6.3l1-3 3.2.1z"
        fill="#1d9bf0"
      />
      <path d="M8 12.3l2.6 2.6L16.2 9" fill="none" stroke="#fff" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
    </svg>
  );
}

/** WhatsApp sets the time in the bubble's bottom-right corner, with an invisible spacer
    at the end of the text so the last line never runs under it. */
function Time({ children, ticks }: { children: string; ticks?: boolean }) {
  return (
    <>
      <span aria-hidden className={`inline-block ${ticks ? "w-[54px]" : "w-[40px]"}`} />
      <span className="absolute right-2 bottom-1 flex items-center gap-1 text-[9px] text-white/50">
        {children}
        {ticks ? <Ticks /> : null}
      </span>
    </>
  );
}

const IN = "#252626";
const OUT = "#214f38";

/** The iOS WhatsApp tail: a curved point off the bubble's bottom corner. */
function Tail({ out }: { out: boolean }) {
  return (
    <svg
      aria-hidden
      className={`absolute bottom-0 ${out ? "-right-[5px] -scale-x-100" : "-left-[5px]"}`}
      height="13"
      viewBox="0 0 7 13"
      width="7"
    >
      <path d="M7 0C7 6 5.2 10.2 0 13C3.4 13 5.6 12.3 7 11.2Z" fill={out ? OUT : IN} />
    </svg>
  );
}

function Bubble({ message }: { message: Message }) {
  if (message.kind === "order") {
    return (
      <div className="relative w-[78%]">
        <div className="overflow-hidden rounded-[14px] rounded-bl-[4px]" style={{ background: IN }}>
          <div className="flex items-center gap-2.5 border-b border-white/10 p-2.5">
            <div className="grid size-9 shrink-0 grid-cols-2 gap-0.5 overflow-hidden rounded-md">
              <span className="bg-[#e8dcc2]" />
              <span className="bg-[#f3efe6]" />
              <span className="bg-[#f3efe6]" />
              <span className="bg-[#e8dcc2]" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-white">Order #4821</p>
              <p className="text-[10px] text-white/55">2 items · ₦38,500</p>
            </div>
          </div>
          <p className="py-2 text-center text-[11px] font-medium text-[#21c063]">Pay now</p>
        </div>
        <Tail out={false} />
      </div>
    );
  }
  const out = message.kind === "out";
  return (
    <div
      className={`relative w-fit max-w-[86%] rounded-[14px] px-3 py-1.5 text-[11px] leading-snug text-white ${out ? "ml-auto rounded-br-[4px]" : "rounded-bl-[4px]"}`}
      style={{ background: out ? OUT : IN }}
    >
      {message.text}
      <Time ticks={out}>{message.time}</Time>
      <Tail out={out} />
    </div>
  );
}

export function WhatsAppMock() {
  return (
    <div className={`${styles.mock} mx-auto flex h-full w-full max-w-[17.5rem] flex-col overflow-hidden rounded-t-[1.75rem] border-x-[5px] border-t-[5px] border-[#1a1a1a] bg-[#0b0b0b]`}>
      {/* Header */}
      <div className="flex items-center gap-2 bg-[#121212] px-2.5 pt-3 pb-2">
        <svg aria-hidden fill="none" height="14" viewBox="0 0 10 16" width="9">
          <path d="M8 2 2 8l6 6" stroke="#fff" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
        </svg>
        {/* WhatsApp's default avatar: a solid person, a lighter shade of the circle. */}
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#24402f] text-[#5fa57c]">
          <svg aria-hidden height="15" viewBox="0 0 24 24" width="15">
            {User02Icon.map(([tag, { key, ...attrs }]) =>
              createElement(tag, { key: String(key), ...attrs, fill: "currentColor" }),
            )}
          </svg>
        </span>
        <div className="min-w-0 leading-tight">
          <p className="text-[12px] font-semibold text-white">Kola Assistant</p>
          {/* While the agent writes, the subtitle reads "typing…", as WhatsApp does. */}
          <p className="relative text-[9.5px] text-white/55">
            <span className={`flex items-center gap-1 truncate ${styles.status}`}>
              Kola Foods <Verified /> · tap for contact info
            </span>
            <span className={`absolute inset-0 text-[#21c063] ${styles.typingLabel}`}>typing…</span>
          </p>
        </div>
      </div>

      {/* Chat */}
      <div className="relative flex-1 space-y-2 px-3 pt-3">
        <p className="mx-auto mb-2 w-fit rounded-full bg-[#1d1e1e] px-2.5 py-0.5 text-[9.5px] font-semibold text-white">Today</p>
        {CONVERSATION.map((message, i) => (
          <Bubble key={i} message={message} />
        ))}
      </div>
    </div>
  );
}
