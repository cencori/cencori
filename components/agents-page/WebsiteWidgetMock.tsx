"use client";

import { useState, type ReactNode } from "react";
import { ArrowUp02Icon, Book02Icon, Cancel01Icon, UserSwitchIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { AgentOrb } from "@/components/agents/AgentOrb";

/* A customer's website with the Cencori widget installed in its corner, drawn the way
   public/widget.js draws it: a launcher card that turns into a round close
   button, and the chat above it. Click the launcher to close and reopen. */

const ORB_SEED = "kola-foods-help";

/* Line-drawn groceries for the product cards. */
const FOODS: Record<string, ReactNode> = {
  rice: (
    <>
      <path d="M13 9h14l3 5v16a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3V14z" />
      <path d="M13 9l-1-3h16l-1 3M15 19h10M15 23h7" />
    </>
  ),
  eggs: (
    <>
      <path d="M6 24h28v4a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2z" />
      <ellipse cx="12" cy="19" rx="4" ry="5" />
      <ellipse cx="20" cy="18" rx="4" ry="5.5" />
      <ellipse cx="28" cy="19" rx="4" ry="5" />
    </>
  ),
  tomatoes: (
    <>
      <circle cx="15" cy="22" r="7" />
      <circle cx="26" cy="23" r="6" />
      <path d="M15 15c-1-2-3-2.5-4-2M15 15c1-2 3-2.5 4-2M26 17c0-1.5 1-3 2.5-3.5" />
    </>
  ),
  plantain: (
    <>
      <path d="M8 14c4 12 16 17 26 12-9 1-18-4-22-13" />
      <path d="M10 11c6 10 15 13 24 10-8-1-15-5-20-12" />
      <path d="M8 14l-2-4M10 11l-1-3" />
    </>
  ),
  beans: (
    <>
      <path d="M6 18h28c0 7-6 12-14 12S6 25 6 18z" />
      <path d="M11 18c1-3 3-4 5-3M19 18c1-3 3-4 5-2M26 18c1-2 3-3 4-1" />
    </>
  ),
  oil: (
    <>
      <path d="M17 6h6v4l3 4v15a3 3 0 0 1-3 3h-6a3 3 0 0 1-3-3V14l3-4z" />
      <path d="M14 18h12M14 26h12" />
    </>
  ),
};

const PRODUCTS = [
  { name: "Rice, 50kg", price: "₦38,000", food: "rice" },
  { name: "Eggs, crate", price: "₦4,500", food: "eggs" },
  { name: "Tomatoes, 1kg", price: "₦1,800", food: "tomatoes" },
  { name: "Palm oil, 5L", price: "₦9,200", food: "oil" },
  { name: "Plantain, bunch", price: "₦3,200", food: "plantain" },
  { name: "Beans, 5kg", price: "₦7,500", food: "beans" },
];

/** The customer's shop, in a dark browser. The widget opens over it, as it would on a real site. */
function Site() {
  return (
    <div
      aria-hidden
      className="absolute inset-0 flex flex-col overflow-hidden rounded-xl bg-[#111] text-[9px] text-white/55"
    >
      {/* Browser bar */}
      <div className="flex items-center gap-2 px-3 py-2">
        <span className="flex shrink-0 gap-1">
          {["#ff5f57", "#febc2e", "#28c840"].map((color) => (
            <span className="size-1.5 rounded-full" key={color} style={{ background: color }} />
          ))}
        </span>
        <span className="flex-1 rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[9px] text-white/55">kolafoods.com</span>
      </div>

      <div className="flex-1 px-3.5 pt-2.5">
        {/* Shop header */}
        <div className="flex items-center gap-3">
          <span className="text-[10.5px] font-semibold tracking-tight text-white/90">Kola Foods</span>
          <span>Shop</span>
          <span>Delivery</span>
          <span>Help</span>
        </div>
        <p className="mt-5 text-[14px] leading-[1.15] font-medium tracking-tight text-white/90">
          Fresh groceries, delivered today.
        </p>

        {/* Products */}
        <div className="mt-4 grid grid-cols-3 gap-1.5">
          {PRODUCTS.map((product) => (
            <div className="rounded-lg bg-white/[0.06] p-1.5" key={product.name}>
              <svg
                className="mx-auto my-1 h-9 w-10 text-white/50"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.3"
                viewBox="0 0 40 36"
              >
                {FOODS[product.food]}
              </svg>
              <p className="mt-1 truncate text-white/65">{product.name}</p>
              <p className="font-medium text-white/90">{product.price}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Chat() {
  return (
    <div className="flex h-full w-[15.5rem] flex-col overflow-hidden rounded-2xl bg-white text-[11.5px] ring-1 ring-black/10">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <AgentOrb className="size-6" seed={ORB_SEED} />
        <div className="leading-tight">
          <p className="font-medium">Kola Help</p>
          <p className="text-[10px] text-black/45">Usually replies instantly</p>
        </div>
      </div>
      <div className="flex-1 space-y-2.5 overflow-hidden px-3 pt-1">
        <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-tr-[4px] bg-black px-2.5 py-1.5 leading-snug text-white">
          Where is my refund for order #4821?
        </p>
        <div className="space-y-1.5">
          <p className="leading-snug">
            Refunds go back to your card within 5 working days of approval. Yours was approved on Monday, so expect
            it by Saturday.
          </p>
          <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.05] px-2 py-0.5 text-[10px] text-black/55">
            <HugeiconsIcon color="currentColor" icon={Book02Icon} size={11} strokeWidth={1.8} />
            Refund policy
          </span>
        </div>
        <button
          className="flex w-full items-center justify-center gap-1.5 rounded-full bg-black/[0.05] py-1.5 font-medium transition-colors hover:bg-black/[0.09]"
          type="button"
        >
          <HugeiconsIcon color="currentColor" icon={UserSwitchIcon} size={13} strokeWidth={1.8} />
          Talk to a person
        </button>
      </div>
      <div className="p-2.5">
        <div className="flex items-center justify-between rounded-full bg-black/[0.04] py-1 pr-1 pl-3 text-black/35">
          Ask a question
          <span className="flex size-6 items-center justify-center rounded-full bg-black text-white">
            <HugeiconsIcon color="currentColor" icon={ArrowUp02Icon} size={12} strokeWidth={2} />
          </span>
        </div>
      </div>
    </div>
  );
}

export function WebsiteWidgetMock() {
  // Closed by default, like a real site: visitors open it from the launcher.
  const [open, setOpen] = useState(false);
  return (
    <div className="relative h-full w-full">
      <Site />
      <div className="absolute top-3 right-3 bottom-3 flex flex-col items-end gap-2.5">
        <div
          className={`min-h-0 flex-1 origin-bottom-right transition-[opacity,transform] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none ${open ? "translate-y-0 scale-100 opacity-100" : "pointer-events-none translate-y-2 scale-[.97] opacity-0"}`}
        >
          <Chat />
        </div>
        {/* The launcher hugs its label. Opening, the label slides shut, the pill closes into a
            circle, and the orb gives way to a spinning-in close mark. White in both states so
            it reads on the dark page. Closing reverses it. */}
        <button
          aria-expanded={open}
          aria-label={open ? "Close chat" : "Ask Kola"}
          className={`inline-flex h-9 items-center rounded-full p-1.5 text-[12.5px] font-medium ring-1 ring-black/10 bg-white text-black`}
          onClick={() => setOpen((value) => !value)}
          type="button"
        >
          <span className="relative size-6 shrink-0">
            <span
              className={`absolute inset-0 transition-[opacity,transform] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none ${open ? "scale-50 opacity-0" : "scale-100 opacity-100"}`}
            >
              <AgentOrb className="size-6" seed={ORB_SEED} />
            </span>
            <span
              aria-hidden
              className={`absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none ${open ? "rotate-0 scale-100 opacity-100" : "-rotate-90 scale-50 opacity-0"}`}
            >
              <HugeiconsIcon color="currentColor" icon={Cancel01Icon} size={15} strokeWidth={2} />
            </span>
          </span>
          <span
            className={`grid transition-[grid-template-columns] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none ${open ? "grid-cols-[0fr]" : "grid-cols-[1fr]"}`}
          >
            <span className="overflow-hidden">
              <span className={`block px-2 whitespace-nowrap transition-opacity duration-200 ${open ? "opacity-0" : "opacity-100"}`}>
                Ask Kola
              </span>
            </span>
          </span>
        </button>
      </div>
    </div>
  );
}
