import { Cross, OUTER_CROSSES } from "./iso";

/* Questions buyers ask before they start. Prices and limits match the pricing
   page (components/landing/Pricing.tsx, lib/billing/plans.ts). */

const FAQS: { q: string; a: string }[] = [
  {
    q: "How much does it cost?",
    a: "Start free with one agent and pay only for the models it uses. Pro is $20 a month (₦20,000) for 10 agents, memory and traces. Enterprise plans have custom limits.",
  },
  {
    q: "Do I need to write code?",
    a: "No. Describe the job in the console, add your knowledge and tools, and publish. When you want more control, build in code with the Agent API or the TypeScript SDK.",
  },
  {
    q: "Can I keep the framework I already use?",
    a: "Yes. Use one piece or all of them: run your agents' models, memory or controls through Cencori and keep the rest of your stack as it is.",
  },
  {
    q: "Which models can my agent use?",
    a: "Over 100 models from OpenAI, Anthropic, Google, Mistral and others, through one API. Switch any time, and calls fall back to another model if a provider fails.",
  },
  {
    q: "Where can customers talk to my agent?",
    a: "On your website, through a share link, on WhatsApp, inside your own app, or anywhere you call the API.",
  },
  {
    q: "What happens when the agent can't help?",
    a: "It hands the conversation to a person on your team. Sensitive actions can also wait for a person to approve them first.",
  },
  {
    q: "Can I charge my own customers for their usage?",
    a: "Yes. Usage is metered for each of your customers, so you can bill them with your own prices, quotas and invoices.",
  },
  {
    q: "Can I pay in naira?",
    a: "Yes. You can buy credits in naira, and Pro is priced at ₦20,000 a month.",
  },
];

const FAQ_SCHEMA = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQS.map((faq) => ({
    "@type": "Question",
    name: faq.q,
    acceptedAnswer: { "@type": "Answer", text: faq.a },
  })),
};

export function AgentsFaq() {
  // No bottom padding: the closing call to action continues this frame directly below.
  return (
    <section className="px-4 sm:px-9">
      {/* Joined to the news above: its bottom edge and corner crosses are our top. */}
      <div className="relative mx-auto max-w-7xl border border-t-0 border-black/10">
        {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
          <Cross key={`${x}-${y}`} x={x} y={y} />
        ))}
        <div className="border-b border-black/10 px-6 py-10 sm:px-8 sm:py-12">
          <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] text-balance sm:text-4xl">
            Questions, answered.
          </h2>
        </div>

        {/* The same questions as structured data, so search and AI answer engines can quote them. */}
        <script
          dangerouslySetInnerHTML={{ __html: JSON.stringify(FAQ_SCHEMA).replace(/</g, "\\u003c") }}
          type="application/ld+json"
        />
        <div className="divide-y divide-black/10">
          {FAQS.map((faq) => (
            <details className="group px-6 sm:px-8" key={faq.q}>
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-[17px] font-medium tracking-tight [&::-webkit-details-marker]:hidden">
                {faq.q}
                <span
                  aria-hidden
                  className="relative size-3.5 shrink-0 text-black/50 transition-transform duration-200 group-open:rotate-45"
                >
                  <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-current" />
                  <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-current" />
                </span>
              </summary>
              <p className="max-w-3xl pb-6 text-[15px] leading-relaxed text-black/60">{faq.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
