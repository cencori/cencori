"use client";

import {
  HouseIcon,
  AddMagicIcon,
  SquareAddonIcon,
  BookIcon,
  ShapesIcon,
  InfoIcon,
  ChartConfigIcon,
  BarChartIcon,
} from "@/assets/icons";

type IconComponent = React.FC<{ width?: string | number; height?: string | number; className?: string }>;

const ICON_MAP: Record<string, IconComponent> = {
  // Pages
  "get-started": HouseIcon,
  overview: HouseIcon,
  introduction: HouseIcon,
  "quick-start": AddMagicIcon,
  installation: SquareAddonIcon,
  "first-request": AddMagicIcon,
  "existing-product": SquareAddonIcon,
  console: ShapesIcon,
  "core-architecture": InfoIcon,
  // Models
  "ai-gateway": ChartConfigIcon,
  byok: SquareAddonIcon,
  // Agents
  agents: ShapesIcon,
  "embedded-agents": ChartConfigIcon,
  "agent-frameworks": SquareAddonIcon,
  // Memory
  memory: BookIcon,
  dashboard: BarChartIcon,
  // Billing
  monetization: BarChartIcon,
  billing: ChartConfigIcon,
  credits: AddMagicIcon,
  "usage-export": SquareAddonIcon,
  // Observability and Security
  observability: BarChartIcon,
  "audit-logs": BookIcon,
  // Reference
  mcp: SquareAddonIcon,
  oauth: InfoIcon,
  // Folders
  ai: BarChartIcon,
  "agents-api": ChartConfigIcon,
  "agents-sdk": SquareAddonIcon,
  "agent-ui": ShapesIcon,
  api: ChartConfigIcon,
  "getting-started": BookIcon,
  guides: BookIcon,
  hackathons: AddMagicIcon,
  integrations: SquareAddonIcon,
  platform: ShapesIcon,
  security: InfoIcon,
};

export function getNavItemIcon(key: string, className = "size-4 shrink-0") {
  const norm = key.toLowerCase().replace(/\s+/g, "-");
  const Icon = ICON_MAP[norm] ?? BookIcon;
  return <Icon className={className} />;
}
