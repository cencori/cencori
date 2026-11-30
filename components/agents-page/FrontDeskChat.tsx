"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUp02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { AgentOrb } from "@/components/agents/AgentOrb";

/* A live front-desk widget visitors can talk to. Replies are scripted on purpose:
   instant, free, and impossible to steer off-topic. */

type Turn = { from: "agent" | "visitor"; text: string };

const GREETING: Turn = { from: "agent", text: "Hi, welcome to Kola Lounge. How can I help?" };
const SUGGESTIONS = ["Book a table", "Opening hours", "Call me back"];

/** Pick the front desk's answer. `awaitingTime` is true right after it asked for a booking time. */
function reply(input: string, awaitingTime: boolean): { text: string; awaitingTime: boolean } {
  const text = input.toLowerCase();
  const time = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (awaitingTime && time) {
    const label = `${time[1]}${time[2] ? `:${time[2]}` : ""}${time[3] ?? "pm"}`;
    return { text: `Booked for ${label} tonight. We've sent the details to your WhatsApp.`, awaitingTime: false };
  }
  if (/book|table|reserv|seat/.test(text)) {
    return { text: "Happy to. What time suits you: 7pm, 8pm or 9pm?", awaitingTime: true };
  }
  if (/hour|open|close|when/.test(text)) {
    return { text: "We're open every day from 12pm to 11pm, and until 1am on Fridays.", awaitingTime: false };
  }
  if (/call|phone|speak|person|human|someone|manager/.test(text)) {
    return { text: "Done. I've asked the team to call you back within the hour.", awaitingTime: false };
  }
  if (/menu|food|eat|drink|price|cost/.test(text)) {
    return { text: "Grills, small chops and cocktails. Shall I book you a table?", awaitingTime: false };
  }
  if (/thank|thanks|great|ok|okay/.test(text)) {
    return { text: "Anytime. Enjoy your evening!", awaitingTime: false };
  }
  return { text: "I can book a table, share our hours, or have the team call you back.", awaitingTime: false };
}

export function FrontDeskChat() {
  const [turns, setTurns] = useState<Turn[]>([GREETING]);
  const [draft, setDraft] = useState("");
  // "thinking" shows the dots; "streaming" is while the reply writes itself out.
  const [phase, setPhase] = useState<"idle" | "thinking" | "streaming">("idle");
  const awaitingTime = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const busy = phase !== "idle";

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [turns, phase]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  /** Write the reply out a word at a time, like a model streaming tokens. */
  function stream(text: string) {
    const words = text.split(/(?<=\s)/);
    setTurns((t) => [...t, { from: "agent", text: "" }]);
    setPhase("streaming");
    words.forEach((_, i) => {
      timers.current.push(
        setTimeout(() => {
          setTurns((t) => [...t.slice(0, -1), { from: "agent", text: words.slice(0, i + 1).join("") }]);
          if (i === words.length - 1) setPhase("idle");
        }, (i + 1) * 45),
      );
    });
  }

  function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    setTurns((t) => [...t, { from: "visitor", text: message }]);
    setDraft("");
    setPhase("thinking");
    const answer = reply(message, awaitingTime.current);
    awaitingTime.current = answer.awaitingTime;
    timers.current.push(setTimeout(() => stream(answer.text), 550));
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    send(draft);
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-[20rem] flex-col overflow-hidden bg-white text-[12.5px]">
      <div className="flex items-center gap-2.5 px-3.5 py-2.5">
        <AgentOrb className="size-7" seed="kola-lounge" />
        <div className="leading-tight">
          <p className="font-medium">Kola Lounge</p>
          <p className="text-[10.5px] text-black/45">{busy ? "Typing…" : "Front desk · replies instantly"}</p>
        </div>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-3.5" ref={scroller}>
        {turns.map((turn, i) => (
          <p
            className={
              turn.from === "agent"
                ? "max-w-[92%] leading-snug"
                : "ml-auto w-fit max-w-[85%] rounded-2xl rounded-tr-[4px] bg-black px-3 py-2 leading-snug text-white"
            }
            key={i}
          >
            {turn.text}
          </p>
        ))}
        {phase === "thinking" ? (
          <div aria-label="Typing" className="flex w-fit gap-1 py-1.5">
            {[0, 1, 2].map((i) => (
              <span className="size-1.5 animate-bounce rounded-full bg-black/35" key={i} style={{ animationDelay: `${i * 0.12}s` }} />
            ))}
          </div>
        ) : null}
        {turns.length === 1 ? (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {SUGGESTIONS.map((s) => (
              <button
                className="rounded-full bg-black/[0.04] px-2.5 py-1 text-[11.5px] transition-colors hover:bg-black/[0.08]"
                key={s}
                onClick={() => send(s)}
                type="button"
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <form className="p-3" onSubmit={onSubmit}>
        <div className="flex items-center rounded-full bg-black/[0.04] py-1 pr-1 pl-3.5 transition-colors focus-within:bg-black/[0.07]">
          <input
            aria-label="Message Kola Lounge"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-black/35"
            maxLength={200}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ask the front desk"
            value={draft}
          />
          <button
            aria-label="Send"
            className="flex size-7 shrink-0 items-center justify-center rounded-full bg-black text-white transition-opacity disabled:opacity-30"
            disabled={!draft.trim() || busy}
            type="submit"
          >
            <HugeiconsIcon color="currentColor" icon={ArrowUp02Icon} size={14} strokeWidth={2} />
          </button>
        </div>
      </form>
    </div>
  );
}
