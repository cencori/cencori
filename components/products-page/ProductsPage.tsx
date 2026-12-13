import Link from "next/link";
import {
    Activity01Icon,
    Agreement01Icon,
    AiBrain01Icon,
    Analytics01Icon,
    ApiIcon,
    ArrowUpRight01Icon,
    Book02Icon,
    Brain02Icon,
    BrowserIcon,
    Calendar03Icon,
    ChartLineData01Icon,
    CheckmarkBadge01Icon,
    CodeIcon,
    Coins01Icon,
    DashboardSpeed01Icon,
    DashboardSquare01Icon,
    Database01Icon,
    Download01Icon,
    Exchange01Icon,
    File01Icon,
    FlashIcon,
    GiftIcon,
    GitForkIcon,
    Globe02Icon,
    GridIcon,
    Idea01Icon,
    Image01Icon,
    ImageAdd01Icon,
    Invoice01Icon,
    Key01Icon,
    Layers01Icon,
    Layout01Icon,
    Mail01Icon,
    McpServerIcon,
    Message01Icon,
    Mic01Icon,
    MoneyExchange01Icon,
    MoneyReceive01Icon,
    Notification03Icon,
    PlugSocketIcon,
    RepeatIcon,
    Robot01Icon,
    Route01Icon,
    Search01Icon,
    Share08Icon,
    Shield01Icon,
    ShoppingBag01Icon,
    SourceCodeIcon,
    SquareLock01Icon,
    TestTube01Icon,
    UserCheck01Icon,
    UserGroupIcon,
    VolumeHighIcon,
    WhatsappIcon,
    Wifi01Icon,
    WorkflowSquare01Icon,
    Wrench01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { cn } from "@/lib/utils";
import { Reveal } from "@/components/cost-control-page/CostControlMotion";

/*
 * /products: everything Cencori does, as cards. Unofficial: not in the nav or
 * the sitemap, and not indexed. It exists so people stop thinking Cencori is
 * only a model API. Only what is live goes here (checked against app/api,
 * lib and content/docs, 2026-12-13); each card links to a page
 * or docs page that exists. Same look as /cost-control.
 */

const INK = "text-[#1D242D]";

type Product = { name: string; line: string; href: string; icon: typeof ApiIcon; external?: boolean };
type Group = { id: string; title: string; line: string; products: Product[] };

const GROUPS: Group[] = [
    {
        id: "models",
        title: "Models",
        line: "Every major model behind one Cencori API key, and everything around a call.",
        products: [
            { name: "Models", line: "Every major model through one Cencori API key.", href: "/ai-gateway", icon: AiBrain01Icon },
            { name: "Model catalog", line: "Every model we carry, what it can do and what it costs.", href: "/ai-gateway/models", icon: Layers01Icon },
            { name: "Free models", line: "Models you can call at no cost, to build and test with.", href: "/pricing", icon: GiftIcon },
            { name: "Chat Completions", line: "The OpenAI-compatible API, so existing code just works.", href: "/docs/api/chat", icon: Message01Icon },
            { name: "Responses API", line: "One call with web search, file search and code execution built in.", href: "/docs/api/responses", icon: WorkflowSquare01Icon },
            { name: "Universal proxy", line: "Point any OpenAI-compatible client at Cencori by changing the base URL.", href: "/docs/ai/universal-proxy", icon: Exchange01Icon },
            { name: "Failover", line: "When a provider goes down, the call moves to another.", href: "/docs/ai/failover", icon: Route01Icon },
            { name: "Caching", line: "Repeat and similar requests answered from cache, for less.", href: "/docs/platform/ai-gateway/caching", icon: FlashIcon },
            { name: "Rate limiting", line: "Limits per key and per project, so one client can't starve the rest.", href: "/docs/platform/ai-gateway/rate-limiting", icon: DashboardSpeed01Icon },
            { name: "Structured output", line: "Answers that match the JSON schema you give.", href: "/docs/ai/structured-output", icon: CodeIcon },
            { name: "Tool calling", line: "Let a model call your functions, on every provider.", href: "/docs/ai/tool-calling", icon: Wrench01Icon },
            { name: "Streaming", line: "Tokens as they're made, the same way on every model.", href: "/docs/ai/streaming", icon: Activity01Icon },
            { name: "Playground", line: "Try any model in the console before you write code.", href: "/docs/platform/ai-gateway/playground", icon: TestTube01Icon },
            { name: "Your own keys", line: "Use your own provider accounts through Cencori.", href: "/docs/platform/byok", icon: Key01Icon },
            { name: "Judgments", line: "Decision models that answer yes or no, a choice or a score, with probabilities.", href: "/docs/api/judgments", icon: CheckmarkBadge01Icon },
        ],
    },
    {
        id: "media",
        title: "Images, voice and the web",
        line: "More than text, through the same key.",
        products: [
            { name: "Vision", line: "Describe, classify and read text from images.", href: "/docs/api/vision", icon: Image01Icon },
            { name: "Documents", line: "Extract, query and summarize PDFs. Extraction itself is free.", href: "/docs/api/documents", icon: File01Icon },
            { name: "Image generation", line: "Make images from a prompt on several image models.", href: "/docs/api/images", icon: ImageAdd01Icon },
            { name: "Text to speech", line: "Natural voices, including Yoruba, Hausa, Igbo and Amharic.", href: "/docs/api/voice", icon: VolumeHighIcon },
            { name: "Speech to text", line: "Transcribe audio across several speech providers.", href: "/docs/api/voice", icon: Mic01Icon },
            { name: "Embeddings", line: "Vectors for search, matching and recommendations.", href: "/docs/api/embeddings", icon: GridIcon },
            { name: "Moderation", line: "Check text for harmful content before you use it.", href: "/docs/api/moderation", icon: Shield01Icon },
            { name: "Web search", line: "Search the web from your code or let an agent do it.", href: "/docs/api/web", icon: Search01Icon },
            { name: "Fetch, crawl and extract", line: "Read pages, crawl sites and pull out what you need.", href: "/docs/api/web", icon: Globe02Icon },
        ],
    },
    {
        id: "memory",
        title: "Memory and knowledge",
        line: "What your users and agents should remember, and what they should know.",
        products: [
            { name: "Memory", line: "Long-term memory for your users and agents.", href: "/memory", icon: Brain02Icon },
            { name: "Memory graph", line: "The people, places and things a user mentions, and how they connect.", href: "/docs/memory", icon: Share08Icon },
            { name: "Knowledge", line: "Give an agent your documents and website so it answers from your facts.", href: "/docs/agents/knowledge", icon: Book02Icon },
            { name: "Skills", line: "Your organization's know-how, reviewed and published to agents.", href: "/docs/embedded-agents/skills", icon: Idea01Icon },
        ],
    },
    {
        id: "agents",
        title: "Agents for developers",
        line: "Build agents in code, run them on Cencori, and put them in your product.",
        products: [
            { name: "Agents SDK", line: "Write agents in code and run them on Cencori.", href: "/docs/agents-sdk/overview", icon: SourceCodeIcon },
            { name: "Agent API", line: "Runs, stored agents and approvals over HTTP.", href: "/docs/agents-api/overview", icon: ApiIcon },
            { name: "Sessions", line: "Runs that survive crashes, pause for approval and resume where they stopped.", href: "/docs/api/sessions", icon: RepeatIcon },
            { name: "Stored agents", line: "Save an agent's setup once and run it by name.", href: "/docs/agents-api/stored-agents", icon: Database01Icon },
            { name: "Agent UI", line: "Drop-in React chat for your product.", href: "/docs/agent-ui/overview", icon: DashboardSquare01Icon },
            { name: "Widgets", line: "Agents that show real interface in the chat, not just text.", href: "/docs/agent-ui/widgets", icon: Layout01Icon },
            { name: "Embedded Agents", line: "Give each of your customers their own agent, inside your product.", href: "/docs/embedded-agents/overview", icon: UserGroupIcon },
            { name: "Connected apps", line: "Thousands of apps an agent can use, signed in and run by Cencori.", href: "/docs/embedded-agents/managed-connectors", icon: PlugSocketIcon },
            { name: "Your MCP servers", line: "Register your own MCP servers as tools, with signed user identity.", href: "/docs/embedded-agents/remote-mcp-servers", icon: McpServerIcon },
            { name: "Subagents", line: "Hand work to other agents, each with its own spend and call limits.", href: "/docs/embedded-agents/runs-delegation", icon: GitForkIcon },
            { name: "Human approval", line: "Pause a run until a person says yes.", href: "/docs/embedded-agents/actions-approvals", icon: UserCheck01Icon },
            { name: "Browser access", line: "Talk to an agent straight from the browser with short-lived tokens.", href: "/docs/agents-api/browser-access", icon: BrowserIcon },
            { name: "Agent webhooks", line: "Hear about runs, approvals and pauses as they happen.", href: "/docs/embedded-agents/webhooks", icon: Notification03Icon },
        ],
    },
    {
        id: "business",
        title: "Agents for businesses",
        line: "An agent for a shop, a clinic or a restaurant, built in the console with no code.",
        products: [
            { name: "Agent builder", line: "Build an agent in the console, give it knowledge and tools, publish it.", href: "/docs/agents/overview", icon: Robot01Icon },
            { name: "On WhatsApp", line: "Connect your WhatsApp Business number. The agent replies, voice notes included.", href: "/docs/agents/whatsapp", icon: WhatsappIcon },
            { name: "On your website", line: "One script tag, any site builder, or a link you can share.", href: "/docs/agents/website", icon: Globe02Icon },
            { name: "Payments and products", line: "The agent sells from your product list and sends payment links, paid to you.", href: "/docs/agents/payments-and-products", icon: ShoppingBag01Icon },
            { name: "Owner alerts", line: "An email when the agent takes a booking, an order or a payment.", href: "/docs/agents/owner-alerts", icon: Mail01Icon },
            { name: "Business plans", line: "One monthly price in naira, counted in conversations.", href: "/docs/agents/plans", icon: Calendar03Icon },
        ],
    },
    {
        id: "control",
        title: "Control",
        line: "Know what your AI does and what it costs, and stop it when it should stop.",
        products: [
            { name: "Cost Control", line: "Spend limits for your organization, each project, each customer and every call.", href: "/cost-control", icon: Coins01Icon },
            { name: "Observability", line: "Traces for every call and every agent step.", href: "/docs/observability", icon: Activity01Icon },
            { name: "OpenTelemetry", line: "Send traces from your own app and see them next to ours.", href: "/docs/observability/opentelemetry", icon: ChartLineData01Icon },
            { name: "Logs and analytics", line: "Every request, its cost and latency, by model, key and day.", href: "/docs/guides/analytics", icon: Analytics01Icon },
            { name: "Security", line: "Redact personal data and catch prompt injection before it reaches a model.", href: "/security", icon: Shield01Icon },
            { name: "PII protection", line: "Find and redact names, numbers and cards in prompts and answers.", href: "/docs/security/pii-detection", icon: SquareLock01Icon },
            { name: "Network allowlists", line: "Accept requests only from the IP ranges you list.", href: "/docs/platform/project-settings", icon: Wifi01Icon },
            { name: "Audit logs", line: "Who changed what in your organization, and when.", href: "/docs/platform/audit-logs", icon: File01Icon },
            { name: "Teams and roles", line: "Invite your team and decide who can change what.", href: "/docs/platform/organizations", icon: UserGroupIcon },
            { name: "Webhooks", line: "Signed events for budgets, usage and requests.", href: "/docs/platform/project-settings", icon: Notification03Icon },
        ],
    },
    {
        id: "scan",
        title: "Scan",
        line: "Security for the code you ship, not just the prompts you send.",
        products: [
            { name: "Cencori Scan", line: "Find secrets, exposed routes and vulnerabilities, and fix them with AI.", href: "/scan", icon: Search01Icon },
            { name: "Pull request checks", line: "Every pull request scanned through our GitHub App.", href: "/docs/security/scan", icon: GitForkIcon },
        ],
    },
    {
        id: "earn",
        title: "Earn",
        line: "Turn what you build into revenue, in the currency you use.",
        products: [
            { name: "Charge your customers", line: "Plans, quotas, usage and invoices for your own users.", href: "/docs/platform/monetization", icon: Invoice01Icon },
            { name: "Payouts", line: "What your customers pay goes to your account through Stripe Connect.", href: "/docs/platform/monetization", icon: MoneyReceive01Icon },
            { name: "Local currency", line: "Pay for Cencori in your own currency, starting with naira.", href: "/pricing", icon: MoneyExchange01Icon },
            { name: "Usage export", line: "Your usage as CSV, through the API, or in the FinOps FOCUS format.", href: "/docs/platform/usage-export", icon: Download01Icon },
            { name: "CostGraph", line: "Send your AI spend to CostGraph alongside the rest of your cloud.", href: "/docs/integrations/costgraph", icon: ChartLineData01Icon },
            { name: "Partner Network", line: "Build, resell or refer Cencori, and earn with us.", href: "/partners", icon: Agreement01Icon },
        ],
    },
    {
        id: "build",
        title: "Build with",
        line: "Use Cencori from the language and tools you already have.",
        products: [
            { name: "TypeScript SDK", line: "The cencori package, for Node and the browser.", href: "/docs/ai/sdk", icon: SourceCodeIcon },
            { name: "Python SDK", line: "Sync and async clients.", href: "/docs/ai/python-sdk", icon: SourceCodeIcon },
            { name: "Go SDK", line: "For Go services.", href: "/docs/ai/go-sdk", icon: SourceCodeIcon },
            { name: "PHP and Rust SDKs", line: "For PHP apps and Rust services.", href: "/docs/ai/sdk", icon: SourceCodeIcon },
            { name: "MCP server", line: "Run Cencori from Claude, Cursor or any MCP client, with 61 tools.", href: "/docs/mcp", icon: McpServerIcon },
            { name: "Sign in with Cencori", line: "OAuth apps that act on a Cencori account with its owner's permission.", href: "/docs/oauth", icon: Key01Icon },
            { name: "Vercel AI SDK", line: "A first-party provider for the Vercel AI SDK.", href: "/docs/ai/vercel-sdk", icon: PlugSocketIcon },
            { name: "LangChain and TanStack", line: "Use Cencori inside the frameworks you already run.", href: "/docs/integrations/langchain", icon: PlugSocketIcon },
            { name: "Agent frameworks", line: "CrewAI, AutoGen, LangGraph and more on Cencori models.", href: "/docs/integrations/agent-frameworks", icon: PlugSocketIcon },
            { name: "Supabase, Neon and Firebase", line: "Add AI to the backend you already have.", href: "/docs/integrations/supabase", icon: Database01Icon },
            { name: "Zapier, Make and n8n", line: "AI in no-code workflows.", href: "/docs/integrations/automation", icon: WorkflowSquare01Icon },
            { name: "Academy", line: "Learn to build with AI, step by step.", href: "/academy", icon: Book02Icon },
        ],
    },
    {
        id: "products",
        title: "Products",
        line: "What we build on our own infrastructure.",
        products: [
            { name: "Tensor", line: "The agent that builds software.", href: "https://www.tensorade.app", icon: Robot01Icon, external: true },
            { name: "Tensor API", line: "Have Tensor build, change and publish websites from your own product.", href: "/docs/tensor/overview", icon: ApiIcon },
        ],
    },
];

function ProductCard({ product }: { product: Product }) {
    const body = (
        <>
            <HugeiconsIcon className="text-[#1D242D]/45 transition-colors duration-200 group-hover:text-[#1D242D]" color="currentColor" icon={product.icon} size={20} strokeWidth={1.5} />
            <div className="mt-10">
                <h3 className={cn("text-[16px] font-medium tracking-[-0.01em]", INK)}>{product.name}</h3>
                <p className="mt-1.5 text-[14px] leading-relaxed text-[#1D242D]/55">{product.line}</p>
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
    return product.external ? (
        <a className={className} href={product.href} rel="noreferrer" target="_blank">
            {body}
        </a>
    ) : (
        <Link className={className} href={product.href}>
            {body}
        </Link>
    );
}

export function ProductsPage() {
    const count = GROUPS.reduce((total, group) => total + group.products.length, 0);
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
                                {group.products.map((product) => (
                                    <li key={product.name}>
                                        <ProductCard product={product} />
                                    </li>
                                ))}
                                {/* Fill the last row so the grid reads as one block. */}
                                {Array.from({ length: (3 - (group.products.length % 3)) % 3 }).map((_, filler) => (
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
