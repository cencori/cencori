import type { Metadata } from "next";
import { AgentsHero } from "@/components/agents-page/AgentsHero";
import { AgentsLayers, AgentsWays, AgentsWhy } from "@/components/agents-page/AgentsSections";
import { DevelopersCTA } from "@/components/developers/DevelopersCTA";

const title = "Agent Infrastructure | Everything an agent needs in production";
const description =
  "Models, runtime, memory, tools, control, observability and billing for agents. Build in the console, with the Agents SDK, Agent UI or the Agent API, or bring your own framework.";

export const metadata: Metadata = {
  title,
  description,
  openGraph: { title: "Cencori Agent Infrastructure", description, url: "https://cencori.com/agents", siteName: "Cencori", type: "website" },
  twitter: { card: "summary_large_image", title: "Cencori Agent Infrastructure", description },
};

export default function AgentsPage() {
  return (
    <main>
      <AgentsHero />
      <AgentsWays />
      <AgentsLayers />
      <AgentsWhy />
      <DevelopersCTA />
    </main>
  );
}
