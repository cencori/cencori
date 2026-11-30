import type { Metadata } from "next";
import { AgentsHero } from "@/components/agents-page/AgentsHero";
import { AgentsCta } from "@/components/agents-page/AgentsCta";
import { AgentsFaq } from "@/components/agents-page/AgentsFaq";
import { AgentsFeatures } from "@/components/agents-page/AgentsFeatures";
import { AgentsFrameworks } from "@/components/agents-page/AgentsFrameworks";
import { AgentsInfrastructure } from "@/components/agents-page/AgentsInfrastructure";
import { AgentsIntegrations } from "@/components/agents-page/AgentsIntegrations";
import { AgentsNews } from "@/components/agents-page/AgentsNews";
import { AgentsStory } from "@/components/agents-page/AgentsStory";
import { AgentsWays } from "@/components/agents-page/AgentsWays";

const title = "Agent Infrastructure | Everything an agent needs in production";
const description =
  "Models, runtime, memory, tools, control, observability and billing for agents. Build in the console, with the Agents SDK, Agent UI or the Agent API, or bring your own framework.";

export const metadata: Metadata = {
  title,
  description,
  // Its own canonical: the root layout's points at the homepage, which would mark this page a duplicate.
  alternates: { canonical: "https://cencori.com/agents" },
  openGraph: {
    title: "Cencori Agent Infrastructure",
    description,
    url: "https://cencori.com/agents",
    siteName: "Cencori",
    type: "website",
    images: ["/agents/og"],
  },
  twitter: { card: "summary_large_image", title: "Cencori Agent Infrastructure", description, images: ["/agents/og"] },
};

export default function AgentsPage() {
  return (
    <div className="bg-background font-inter text-foreground">
      <AgentsHero />
      <AgentsWays />
      <AgentsFeatures />
      <AgentsStory />
      <AgentsIntegrations />
      <AgentsInfrastructure />
      <AgentsFrameworks />
      <AgentsNews />
      <AgentsFaq />
      <AgentsCta />
    </div>
  );
}
