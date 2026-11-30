import { Cross, OUTER_CROSSES } from "./iso";

/* The layers under every agent, listed in a bordered grid (four across, two rows)
   that shares its lines with the frame, like the sections above. */

type Status = "Live" | "Beta" | "Coming";

const LAYERS: { name: string; body: string; status: Status }[] = [
  { name: "Models", body: "One API to 100+ models, with fallback, caching and one bill.", status: "Live" },
  { name: "Runtime", body: "Durable sessions, tool calls, handoffs and versioned agents.", status: "Live" },
  { name: "Knowledge and memory", body: "Knowledge bases, web search, and memory of each user.", status: "Live" },
  { name: "Tools and channels", body: "MCP servers, app connections, your website, links and WhatsApp.", status: "Live" },
  { name: "Trust and control", body: "Approvals, PII protection, guardrails and an audit ledger.", status: "Live" },
  { name: "Observability", body: "A trace of every run, with cost and timing for each step.", status: "Beta" },
  { name: "Billing", body: "Charge your own users for their AI usage, with quotas and invoices.", status: "Live" },
  { name: "Hosting", body: "Run your agent's code on Cencori, on a schedule or on events.", status: "Coming" },
];

// Where the four columns meet the heading row and the bottom edge (desktop).
const QUARTER_CROSSES: [x: string, y: string][] = ["25%", "50%", "75%"].flatMap((x): [string, string][] => [
  [x, "0%"],
  [x, "100%"],
]);

export function AgentsInfrastructure() {
  // No bottom padding: the frameworks continue this frame directly below.
  return (
    <section className="px-4 sm:px-9">
      {/* Joined to the integrations above: their bottom edge and corner crosses are our top. */}
      <div className="relative mx-auto max-w-7xl border border-t-0 border-black/10">
        {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
          <Cross key={`${x}-${y}`} x={x} y={y} />
        ))}
        <div className="border-b border-black/10 px-6 py-10 sm:px-8 sm:py-12">
          <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] text-balance sm:text-4xl">
            Everything an agent needs in production.
          </h2>
        </div>

        <div className="relative">
          {QUARTER_CROSSES.map(([x, y]) => (
            <Cross desktopOnly key={`${x}-${y}`} x={x} y={y} />
          ))}
          <ul className="grid grid-cols-1 gap-px bg-black/10 sm:grid-cols-2 lg:grid-cols-4">
            {LAYERS.map((layer) => (
              <li className="bg-white p-6 sm:p-8" key={layer.name}>
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-lg font-medium tracking-tight">{layer.name}</h3>
                  {layer.status !== "Live" ? (
                    <span className="font-mono text-[11px] tracking-wide text-black/40 uppercase">{layer.status}</span>
                  ) : null}
                </div>
                <p className="mt-2 line-clamp-2 min-h-[3.25em] text-[15px] leading-relaxed text-black/60">{layer.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
