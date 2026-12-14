import Image from "next/image";
import Link from "next/link";
import { ArrowRight01Icon, ArrowUpRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getConsoleUrl } from "@/lib/auth-redirect";
import { Cross, OUTER_CROSSES } from "@/components/agents-page/iso";

/*
 * /products: everything Cencori does, in the /agents page's frame: one
 * bordered column of sections joined edge to edge, crosses where the lines
 * meet, and a grid of plain cells. Unofficial: not in the nav or the
 * sitemap, and not indexed. Only what is live goes here (checked against
 * app/api, lib and content/docs, 2026-12-13); each cell links to a page or
 * docs page that exists.
 */

type Product = { name: string; line: string; href: string; external?: boolean };
type Group = { id: string; title: string; products: Product[] };

const GROUPS: Group[] = [
    {
        id: "models",
        title: "Models",
        products: [
            { name: "Models", line: "Every major model through one Cencori API key.", href: "/ai-gateway" },
            { name: "Model catalog", line: "Every model we carry, what it can do and what it costs.", href: "/ai-gateway/models" },
            { name: "Free models", line: "Models you can call at no cost, to build and test with.", href: "/pricing" },
            { name: "Chat Completions", line: "The OpenAI-compatible API, so existing code just works.", href: "/docs/api/chat" },
            { name: "Responses API", line: "One call with web search, file search and code execution built in.", href: "/docs/api/responses" },
            { name: "Universal proxy", line: "Point any OpenAI-compatible client at Cencori by changing the base URL.", href: "/docs/ai/universal-proxy" },
            { name: "Failover", line: "When a provider goes down, the call moves to another.", href: "/docs/ai/failover" },
            { name: "Caching", line: "Repeat and similar requests answered from cache, for less.", href: "/docs/platform/ai-gateway/caching" },
            { name: "Rate limiting", line: "Limits per key and per project, so one client can't starve the rest.", href: "/docs/platform/ai-gateway/rate-limiting" },
            { name: "Structured output", line: "Answers that match the JSON schema you give.", href: "/docs/ai/structured-output" },
            { name: "Tool calling", line: "Let a model call your functions, on every provider.", href: "/docs/ai/tool-calling" },
            { name: "Streaming", line: "Tokens as they're made, the same way on every model.", href: "/docs/ai/streaming" },
            { name: "Playground", line: "Try any model in the console before you write code.", href: "/docs/platform/ai-gateway/playground" },
            { name: "Your own keys", line: "Use your own provider accounts through Cencori.", href: "/docs/platform/byok" },
            { name: "Judgments", line: "Decision models that answer yes or no, a choice or a score, with probabilities.", href: "/docs/api/judgments" },
        ],
    },
    {
        id: "media",
        title: "Images, voice and the web",
        products: [
            { name: "Vision", line: "Describe, classify and read text from images.", href: "/docs/api/vision" },
            { name: "Documents", line: "Extract, query and summarize PDFs. Extraction itself is free.", href: "/docs/api/documents" },
            { name: "Image generation", line: "Make images from a prompt on several image models.", href: "/docs/api/images" },
            { name: "Text to speech", line: "Natural voices, including Yoruba, Hausa, Igbo and Amharic.", href: "/docs/api/voice" },
            { name: "Speech to text", line: "Transcribe audio across several speech providers.", href: "/docs/api/voice" },
            { name: "Embeddings", line: "Vectors for search, matching and recommendations.", href: "/docs/api/embeddings" },
            { name: "Moderation", line: "Check text for harmful content before you use it.", href: "/docs/api/moderation" },
            { name: "Web search", line: "Search the web from your code or let an agent do it.", href: "/docs/api/web" },
            { name: "Fetch, crawl and extract", line: "Read pages, crawl sites and pull out what you need.", href: "/docs/api/web" },
        ],
    },
    {
        id: "memory",
        title: "Memory and knowledge",
        products: [
            { name: "Memory", line: "Long-term memory for your users and agents.", href: "/memory" },
            { name: "Memory graph", line: "The people, places and things a user mentions, and how they connect.", href: "/docs/memory" },
            { name: "Knowledge", line: "Give an agent your documents and website so it answers from your facts.", href: "/docs/agents/knowledge" },
            { name: "Skills", line: "Your organization's know-how, reviewed and published to agents.", href: "/docs/embedded-agents/skills" },
        ],
    },
    {
        id: "agents",
        title: "Agents for developers",
        products: [
            { name: "Agents SDK", line: "Write agents in code and run them on Cencori.", href: "/docs/agents-sdk/overview" },
            { name: "Agent API", line: "Runs, stored agents and approvals over HTTP.", href: "/docs/agents-api/overview" },
            { name: "Sessions", line: "Runs that survive crashes, pause for approval and resume where they stopped.", href: "/docs/api/sessions" },
            { name: "Stored agents", line: "Save an agent's setup once and run it by name.", href: "/docs/agents-api/stored-agents" },
            { name: "Agent UI", line: "Drop-in React chat for your product.", href: "/docs/agent-ui/overview" },
            { name: "Widgets", line: "Agents that show real interface in the chat, not just text.", href: "/docs/agent-ui/widgets" },
            { name: "Embedded Agents", line: "Give each of your customers their own agent, inside your product.", href: "/docs/embedded-agents/overview" },
            { name: "Connected apps", line: "Thousands of apps an agent can use, signed in and run by Cencori.", href: "/docs/embedded-agents/managed-connectors" },
            { name: "Your MCP servers", line: "Register your own MCP servers as tools, with signed user identity.", href: "/docs/embedded-agents/remote-mcp-servers" },
            { name: "Subagents", line: "Hand work to other agents, each with its own spend and call limits.", href: "/docs/embedded-agents/runs-delegation" },
            { name: "Human approval", line: "Pause a run until a person says yes.", href: "/docs/embedded-agents/actions-approvals" },
            { name: "Browser access", line: "Talk to an agent straight from the browser with short-lived tokens.", href: "/docs/agents-api/browser-access" },
            { name: "Agent webhooks", line: "Hear about runs, approvals and pauses as they happen.", href: "/docs/embedded-agents/webhooks" },
        ],
    },
    {
        id: "business",
        title: "Agents for businesses",
        products: [
            { name: "Agent builder", line: "Build an agent in the console, give it knowledge and tools, publish it.", href: "/docs/agents/overview" },
            { name: "On WhatsApp", line: "Connect your WhatsApp Business number. The agent replies, voice notes included.", href: "/docs/agents/whatsapp" },
            { name: "On your website", line: "One script tag, any site builder, or a link you can share.", href: "/docs/agents/website" },
            { name: "Payments and products", line: "The agent sells from your product list and sends payment links, paid to you.", href: "/docs/agents/payments-and-products" },
            { name: "Owner alerts", line: "An email when the agent takes a booking, an order or a payment.", href: "/docs/agents/owner-alerts" },
            { name: "Business plans", line: "One monthly price in naira, counted in conversations.", href: "/docs/agents/plans" },
        ],
    },
    {
        id: "control",
        title: "Control",
        products: [
            { name: "Cost Control", line: "Spend limits for your organization, each project, each customer and every call.", href: "/cost-control" },
            { name: "Observability", line: "Traces for every call and every agent step.", href: "/docs/observability" },
            { name: "OpenTelemetry", line: "Send traces from your own app and see them next to ours.", href: "/docs/observability/opentelemetry" },
            { name: "Logs and analytics", line: "Every request, its cost and latency, by model, key and day.", href: "/docs/guides/analytics" },
            { name: "Security", line: "Redact personal data and catch prompt injection before it reaches a model.", href: "/security" },
            { name: "PII protection", line: "Find and redact names, numbers and cards in prompts and answers.", href: "/docs/security/pii-detection" },
            { name: "Network allowlists", line: "Accept requests only from the IP ranges you list.", href: "/docs/platform/project-settings" },
            { name: "Audit logs", line: "Who changed what in your organization, and when.", href: "/docs/platform/audit-logs" },
            { name: "Teams and roles", line: "Invite your team and decide who can change what.", href: "/docs/platform/organizations" },
            { name: "Webhooks", line: "Signed events for budgets, usage and requests.", href: "/docs/platform/project-settings" },
        ],
    },
    {
        id: "scan",
        title: "Scan",
        products: [
            { name: "Cencori Scan", line: "Find secrets, exposed routes and vulnerabilities, and fix them with AI.", href: "/scan" },
            { name: "Pull request checks", line: "Every pull request scanned through our GitHub App.", href: "/docs/security/scan" },
        ],
    },
    {
        id: "earn",
        title: "Earn",
        products: [
            { name: "Charge your customers", line: "Plans, quotas, usage and invoices for your own users.", href: "/docs/platform/monetization" },
            { name: "Payouts", line: "What your customers pay goes to your account through Stripe Connect.", href: "/docs/platform/monetization" },
            { name: "Local currency", line: "Pay for Cencori in your own currency, starting with naira.", href: "/pricing" },
            { name: "Usage export", line: "Your usage as CSV, through the API, or in the FinOps FOCUS format.", href: "/docs/platform/usage-export" },
            { name: "CostGraph", line: "Send your AI spend to CostGraph alongside the rest of your cloud.", href: "/docs/integrations/costgraph" },
            { name: "Partner Network", line: "Build, resell or refer Cencori, and earn with us.", href: "/partners" },
        ],
    },
    {
        id: "build",
        title: "Build with",
        products: [
            { name: "TypeScript SDK", line: "The cencori package, for Node and the browser.", href: "/docs/ai/sdk" },
            { name: "Python SDK", line: "Sync and async clients.", href: "/docs/ai/python-sdk" },
            { name: "Go SDK", line: "For Go services.", href: "/docs/ai/go-sdk" },
            { name: "PHP and Rust SDKs", line: "For PHP apps and Rust services.", href: "/docs/ai/sdk" },
            { name: "MCP server", line: "Run Cencori from Claude, Cursor or any MCP client, with 61 tools.", href: "/docs/mcp" },
            { name: "Sign in with Cencori", line: "OAuth apps that act on a Cencori account with its owner's permission.", href: "/docs/oauth" },
            { name: "Vercel AI SDK", line: "A first-party provider for the Vercel AI SDK.", href: "/docs/ai/vercel-sdk" },
            { name: "LangChain and TanStack", line: "Use Cencori inside the frameworks you already run.", href: "/docs/integrations/langchain" },
            { name: "Agent frameworks", line: "CrewAI, AutoGen, LangGraph and more on Cencori models.", href: "/docs/integrations/agent-frameworks" },
            { name: "Supabase, Neon and Firebase", line: "Add AI to the backend you already have.", href: "/docs/integrations/supabase" },
            { name: "Zapier, Make and n8n", line: "AI in no-code workflows.", href: "/docs/integrations/automation" },
            { name: "Academy", line: "Learn to build with AI, step by step.", href: "/academy" },
        ],
    },
    {
        id: "products",
        title: "Built on Cencori",
        products: [
            { name: "Tensor", line: "The agent that builds software.", href: "https://www.tensorade.app", external: true },
            { name: "Tensor API", line: "Have Tensor build, change and publish websites from your own product.", href: "/docs/tensor/overview" },
        ],
    },
];

const TOTAL = GROUPS.reduce((total, group) => total + group.products.length, 0);

// Where the four columns meet the heading row and the bottom edge (desktop).
const QUARTER_CROSSES: [x: string, y: string][] = ["25%", "50%", "75%"].flatMap((x): [string, string][] => [
    [x, "0%"],
    [x, "100%"],
]);

function ProductCell({ product }: { product: Product }) {
    const body = (
        <>
            <div className="flex items-start justify-between gap-3">
                <h3 className="text-[17px] font-medium tracking-tight">{product.name}</h3>
                <HugeiconsIcon
                    className="mt-1 shrink-0 text-black/0 transition-all duration-200 group-hover:translate-x-0.5 group-hover:text-black/60"
                    color="currentColor"
                    icon={product.external ? ArrowUpRight01Icon : ArrowRight01Icon}
                    size={15}
                    strokeWidth={1.8}
                />
            </div>
            <p className="mt-2 line-clamp-2 text-[15px] leading-relaxed text-black/55">{product.line}</p>
        </>
    );
    const className = "group block h-full bg-white p-6 transition-colors duration-200 hover:bg-[#fafafa] sm:p-8";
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

function GroupSection({ group, first }: { group: Group; first: boolean }) {
    const count = group.products.length;
    const lgFill = (4 - (count % 4)) % 4;
    const smFill = count % 2;
    return (
        <section className="scroll-mt-24 px-4 sm:px-9" id={group.id}>
            {/* Each group shares its top edge with the one above; the first draws its own. */}
            <div className={`relative mx-auto max-w-7xl border border-black/10 ${first ? "" : "border-t-0"}`}>
                {OUTER_CROSSES.filter(([, y]) => first || y !== "0%").map(([x, y]) => (
                    <Cross key={`${x}-${y}`} x={x} y={y} />
                ))}
                <div className="flex items-baseline justify-between gap-6 border-b border-black/10 px-6 py-8 sm:px-8 sm:py-10">
                    <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] sm:text-4xl">{group.title}</h2>
                    <span className="font-mono text-[12px] text-black/40 tabular-nums">{String(count).padStart(2, "0")}</span>
                </div>
                <div className="relative">
                    {QUARTER_CROSSES.map(([x, y]) => (
                        <Cross desktopOnly key={`${x}-${y}`} x={x} y={y} />
                    ))}
                    <ul className="grid grid-cols-1 gap-px bg-black/10 sm:grid-cols-2 lg:grid-cols-4">
                        {group.products.map((product) => (
                            <li key={product.name}>
                                <ProductCell product={product} />
                            </li>
                        ))}
                        {/* Empty cells close the last row, so no grey shows through. */}
                        {Array.from({ length: lgFill }).map((_, i) => (
                            <li aria-hidden className={`bg-white ${i === 0 && smFill ? "hidden sm:block" : "hidden lg:block"}`} key={`fill-${i}`} />
                        ))}
                    </ul>
                </div>
            </div>
        </section>
    );
}

export function ProductsPage() {
    return (
        <div className="bg-background font-inter text-foreground">
            <section className="px-4 pt-20 pb-24 sm:px-9 sm:pt-28 sm:pb-32">
                <div className="mx-auto grid max-w-7xl gap-8 lg:grid-cols-[1.4fr_1fr] lg:gap-x-16">
                    <h1 className="text-4xl leading-[1.05] font-medium tracking-[-0.04em] text-balance sm:text-5xl lg:text-6xl">
                        Everything Cencori does.
                    </h1>
                    <p className="max-w-md text-base leading-relaxed text-black/60 sm:text-lg lg:self-end">
                        {TOTAL} products, one API key. Use one or all of them.
                    </p>
                </div>
            </section>

            {GROUPS.map((group, index) => (
                <GroupSection first={index === 0} group={group} key={group.id} />
            ))}

            <section className="px-4 pb-24 sm:px-9 sm:pb-32">
                {/* Joined to the last group: its bottom edge and corner crosses are our top. */}
                <div className="relative mx-auto max-w-7xl border border-t-0 border-black/10">
                    {OUTER_CROSSES.filter(([, y]) => y !== "0%").map(([x, y]) => (
                        <Cross key={`${x}-${y}`} x={x} y={y} />
                    ))}
                    <div className="relative -mx-px -mt-px -mb-px grid min-h-[22rem] content-end gap-8 overflow-hidden px-6 pt-24 pb-8 text-white sm:px-8 sm:pb-10 lg:min-h-[28rem] lg:grid-cols-[1.4fr_1fr] lg:items-end lg:gap-x-16">
                        {/* Photo: Ines M on Pexels, the /agents page's closing image. */}
                        <Image alt="" className="object-cover" fill sizes="(min-width: 1280px) 1280px, 100vw" src="/brand/agents-cta.jpg" />
                        <h2 className="relative text-4xl leading-[1.05] font-medium tracking-[-0.04em] text-balance sm:text-5xl">
                            Start with one.
                        </h2>
                        <div className="relative flex flex-wrap items-center gap-3 lg:justify-end">
                            <Link
                                className="group inline-flex h-11 items-center gap-1.5 rounded-full bg-white pr-4 pl-5 text-sm font-medium text-black transition-colors hover:bg-white/85"
                                href={getConsoleUrl("/signup")}
                            >
                                Start building
                                <HugeiconsIcon
                                    className="transition-transform duration-200 group-hover:translate-x-0.5"
                                    color="currentColor"
                                    icon={ArrowRight01Icon}
                                    size={16}
                                    strokeWidth={1.8}
                                />
                            </Link>
                            <Link
                                className="inline-flex h-11 items-center rounded-full border border-white/30 px-5 text-sm font-medium transition-colors hover:border-white/70"
                                href="/contact"
                            >
                                Talk to us
                            </Link>
                        </div>
                    </div>
                </div>
            </section>
        </div>
    );
}
