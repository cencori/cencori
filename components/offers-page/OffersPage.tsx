import Link from "next/link";
import {
    Activity01Icon,
    AiBrain01Icon,
    ApiIcon,
    ArrowUpRight01Icon,
    Brain02Icon,
    ChartLineData01Icon,
    Coins01Icon,
    DashboardSquare01Icon,
    Globe02Icon,
    Image01Icon,
    Invoice01Icon,
    Key01Icon,
    Agreement01Icon,
    McpServerIcon,
    Mic01Icon,
    MoneyExchange01Icon,
    PlugSocketIcon,
    Robot01Icon,
    Route01Icon,
    Search01Icon,
    Shield01Icon,
    SourceCodeIcon,
    UserCheck01Icon,
    UserGroupIcon,
    WhatsappIcon,
    File01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { cn } from "@/lib/utils";
import { Reveal } from "@/components/cost-control-page/CostControlMotion";

/*
 * /offers: everything Cencori does, as cards. Unofficial: not in the nav or
 * the sitemap, and not indexed. It exists so people stop thinking Cencori is
 * only a model API. Only what is live goes here; each card links to a page
 * or docs page that exists. Same look as /cost-control.
 */

const INK = "text-[#1D242D]";

type Offer = { name: string; line: string; href: string; icon: typeof ApiIcon; external?: boolean };
type Group = { id: string; title: string; line: string; offers: Offer[] };

const GROUPS: Group[] = [
    {
        id: "models",
        title: "Models",
        line: "Every major model, and everything around a model call.",
        offers: [
            { name: "Models", line: "Every major model through one Cencori API key.", href: "/ai-gateway", icon: AiBrain01Icon },
            { name: "Failover", line: "When a provider goes down, the call moves to another.", href: "/docs/ai/failover", icon: Route01Icon },
            { name: "Vision and documents", line: "Read images and PDFs, and generate images.", href: "/docs/api/vision", icon: Image01Icon },
            { name: "Voice", line: "Speech to text and text to speech, including Yoruba, Hausa, Igbo and Amharic.", href: "/docs/api/voice", icon: Mic01Icon },
            { name: "Web", line: "Search, fetch, crawl and extract the web from your code.", href: "/docs/api/web", icon: Globe02Icon },
            { name: "Memory", line: "Long-term memory for your users and agents, with a graph of what they know.", href: "/memory", icon: Brain02Icon },
        ],
    },
    {
        id: "agents",
        title: "Agents",
        line: "Build agents, run them, and put them in front of people.",
        offers: [
            { name: "Agents SDK", line: "Write agents in code and run them on Cencori.", href: "/docs/agents-sdk/overview", icon: SourceCodeIcon },
            { name: "Agent API", line: "Runs, sessions, stored agents and approvals over HTTP.", href: "/docs/agents-api/overview", icon: ApiIcon },
            { name: "Agent UI", line: "Drop-in React chat that shows real interface, not just text.", href: "/docs/agent-ui/overview", icon: DashboardSquare01Icon },
            { name: "Embedded Agents", line: "Give each of your customers their own agent, inside your product.", href: "/docs/embedded-agents/overview", icon: UserGroupIcon },
            { name: "WhatsApp and your website", line: "Put an agent on a WhatsApp number or a chat on your site.", href: "/agents", icon: WhatsappIcon },
            { name: "Human approval", line: "Pause a run until a person says yes.", href: "/docs/embedded-agents/actions-approvals", icon: UserCheck01Icon },
        ],
    },
    {
        id: "control",
        title: "Control",
        line: "Know what your AI does and what it costs, and stop it when it should stop.",
        offers: [
            { name: "Cost Control", line: "Spend limits for your organization, each project, each customer and every call.", href: "/cost-control", icon: Coins01Icon },
            { name: "Observability", line: "Traces for every call and agent step. Send your own with OpenTelemetry.", href: "/docs/observability", icon: Activity01Icon },
            { name: "Security", line: "Redact personal data and catch prompt injection before it reaches a model.", href: "/security", icon: Shield01Icon },
            { name: "Scan", line: "Find secrets, exposed routes and vulnerabilities in your code, and fix them.", href: "/scan", icon: Search01Icon },
            { name: "Audit logs", line: "Who changed what in your organization, and when.", href: "/docs/platform/audit-logs", icon: File01Icon },
        ],
    },
    {
        id: "earn",
        title: "Earn",
        line: "Turn what you build into revenue.",
        offers: [
            { name: "Charge your customers", line: "Plans, usage and invoices for your own users, paid out through Stripe.", href: "/docs/platform/monetization", icon: Invoice01Icon },
            { name: "Local currency", line: "Pay for Cencori in your own currency, starting with naira.", href: "/pricing", icon: MoneyExchange01Icon },
            { name: "FinOps export", line: "Send your AI spend to CostGraph or any FOCUS tool.", href: "/docs/integrations/costgraph", icon: ChartLineData01Icon },
            { name: "Partner Network", line: "Build, resell or refer Cencori, and earn with us.", href: "/partners", icon: Agreement01Icon },
        ],
    },
    {
        id: "build",
        title: "Build with",
        line: "Use Cencori from the language and tools you already have.",
        offers: [
            { name: "SDKs", line: "TypeScript, Python, Go, PHP and Rust.", href: "/docs/ai/sdk", icon: SourceCodeIcon },
            { name: "MCP server", line: "Run Cencori from Claude, Cursor or any MCP client, with 61 tools.", href: "/docs/mcp", icon: McpServerIcon },
            { name: "Integrations", line: "Vercel AI SDK, LangChain, TanStack, Supabase, Neon and more.", href: "/docs/integrations/vercel-ai-sdk", icon: PlugSocketIcon },
            { name: "Your own keys", line: "Use your own provider accounts through Cencori.", href: "/docs/platform/byok", icon: Key01Icon },
        ],
    },
    {
        id: "products",
        title: "Products",
        line: "What we build on our own infrastructure.",
        offers: [
            { name: "Tensor", line: "The agent that builds software, with an API to build your users' websites.", href: "https://www.tensorade.app", icon: Robot01Icon, external: true },
        ],
    },
];

function OfferCard({ offer }: { offer: Offer }) {
    const body = (
        <>
            <HugeiconsIcon className="text-[#1D242D]/45 transition-colors duration-200 group-hover:text-[#1D242D]" color="currentColor" icon={offer.icon} size={20} strokeWidth={1.5} />
            <div className="mt-10">
                <h3 className={cn("text-[16px] font-medium tracking-[-0.01em]", INK)}>{offer.name}</h3>
                <p className="mt-1.5 text-[14px] leading-relaxed text-[#1D242D]/55">{offer.line}</p>
            </div>
            <HugeiconsIcon
                className="absolute top-6 right-6 text-[#1D242D]/0 transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-[#1D242D]/60"
                color="currentColor"
                icon={ArrowUpRight01Icon}
                size={16}
                strokeWidth={1.6}
            />
        </>
    );
    const className = "group relative flex h-full min-h-[200px] flex-col bg-white p-6 transition-colors duration-200 hover:bg-[#FAFAF8] sm:p-7";
    return offer.external ? (
        <a className={className} href={offer.href} rel="noreferrer" target="_blank">
            {body}
        </a>
    ) : (
        <Link className={className} href={offer.href}>
            {body}
        </Link>
    );
}

export function OffersPage() {
    const count = GROUPS.reduce((total, group) => total + group.offers.length, 0);
    return (
        <div className="bg-white font-inter text-foreground">
            <section className="px-4 pt-28 pb-20 sm:px-9 sm:pt-36 sm:pb-28">
                <div className="mx-auto max-w-[1180px]">
                    <p className="text-[13px] text-[#1D242D]/50">{count} things Cencori does today</p>
                    <h1 className={cn("mt-5 max-w-4xl text-[44px] leading-[1.04] font-light tracking-[-0.045em] text-balance sm:text-6xl lg:text-[76px]", INK)}>
                        More than one API.
                    </h1>
                    <p className="mt-6 max-w-xl text-base leading-relaxed text-[#1D242D]/55 sm:text-[17px]">
                        Models, agents, memory, cost control and the tools to charge for what you build. Use one piece or all of them.
                    </p>
                    <nav className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-[14px]">
                        {GROUPS.map((group) => (
                            <a key={group.id} className="text-[#1D242D]/55 transition-colors hover:text-[#1D242D]" href={`#${group.id}`}>
                                {group.title}
                            </a>
                        ))}
                    </nav>
                </div>
            </section>

            {GROUPS.map((group, index) => (
                <section key={group.id} className="scroll-mt-24 px-4 pb-24 sm:px-9 sm:pb-32" id={group.id}>
                    <div className="mx-auto max-w-[1180px]">
                        <Reveal className="mb-10 grid gap-3 border-t border-[#1D242D]/[0.08] pt-8 lg:grid-cols-[0.85fr_1.15fr] lg:gap-16">
                            <div className="flex items-baseline gap-5">
                                <span className="text-[13px] text-[#1D242D]/35 tabular-nums">{String(index + 1).padStart(2, "0")}</span>
                                <h2 className={cn("text-[32px] leading-[1.08] font-light tracking-[-0.035em] sm:text-[40px]", INK)}>{group.title}</h2>
                            </div>
                            <p className="max-w-md text-[15px] leading-relaxed text-[#1D242D]/55 lg:pt-3">{group.line}</p>
                        </Reveal>
                        <Reveal>
                            <ul className="grid gap-px overflow-hidden rounded-2xl bg-[#1D242D]/[0.07] ring-1 ring-[#1D242D]/[0.07] sm:grid-cols-2 lg:grid-cols-3">
                                {group.offers.map((offer) => (
                                    <li key={offer.name}>
                                        <OfferCard offer={offer} />
                                    </li>
                                ))}
                                {/* Fill the last row so the grid reads as one block. */}
                                {Array.from({ length: (3 - (group.offers.length % 3)) % 3 }).map((_, filler) => (
                                    <li key={`filler-${filler}`} aria-hidden className="hidden bg-white lg:block" />
                                ))}
                            </ul>
                        </Reveal>
                    </div>
                </section>
            ))}

            <section className="px-4 pb-16 sm:px-9 sm:pb-24">
                <Reveal className="mx-auto max-w-[1180px]">
                    <div className="flex min-h-[300px] flex-col items-start justify-end gap-8 rounded-2xl bg-black p-8 text-white sm:p-12 lg:flex-row lg:items-end lg:justify-between lg:p-14">
                        <div>
                            <h2 className="max-w-xl text-[36px] leading-[1.06] font-light tracking-[-0.04em] text-balance sm:text-[48px]">Start with one. Add the rest when you need them.</h2>
                            <p className="mt-4 max-w-md text-[15px] leading-relaxed text-white/60">One account and one API key for all of it.</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                            <Link className="inline-flex h-10 items-center rounded-full bg-white px-5 text-sm font-medium text-[#1D242D] transition-colors hover:bg-white/85" href={getConsoleUrl("/signup")}>
                                Start building
                            </Link>
                            <Link className="text-sm font-medium text-white/80 transition-colors hover:text-white" href="/contact">
                                Talk to us
                            </Link>
                        </div>
                    </div>
                </Reveal>
            </section>
        </div>
    );
}
