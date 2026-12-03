"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { HugeiconsIcon } from "@hugeicons/react";
import DashboardCircleIcon from "@hugeicons/core-free-icons/DashboardCircleIcon";
import UserSettings01Icon from "@hugeicons/core-free-icons/UserSettings01Icon";
import LeftToRightListDashIcon from "@hugeicons/core-free-icons/LeftToRightListDashIcon";
import UserMultipleIcon from "@hugeicons/core-free-icons/UserMultipleIcon";
import Settings02Icon from "@hugeicons/core-free-icons/Settings02Icon";
import Folder02Icon from "@hugeicons/core-free-icons/Folder02Icon";
import Wrench01Icon from "@hugeicons/core-free-icons/Wrench01Icon";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { agentIdFromPath, useAgentsBasePath, type Workspace } from "@/components/agents/studio";

/**
 * Whether the open agent's project has customers of its own, made through the
 * API (not the built-in website and WhatsApp visitors, "widget:…"/"whatsapp:…").
 * Read from the workspace the agent pages already loaded.
 */
function useHasApiCustomers(agentId: string | null): boolean {
    const queryClient = useQueryClient();
    const cache = queryClient.getQueryCache();
    return useSyncExternalStore(
        (onChange) => cache.subscribe(onChange),
        () => {
            if (!agentId) return false;
            for (const [, workspace] of queryClient.getQueriesData<Workspace>({ queryKey: ["embedded-agent-studio"] })) {
                if (!workspace?.agents?.some((agent) => agent.id === agentId)) continue;
                return workspace.tenants.some((tenant) => !/^(widget|whatsapp):/.test(tenant.external_id));
            }
            return false;
        },
        () => false,
    );
}

/** The sidebar while one agent is open: back to the agents list, then its sections. */
export function AgentSubnav() {
    const pathname = usePathname() ?? "";
    const basePath = useAgentsBasePath();
    const agentId = agentIdFromPath(pathname);
    const hasApiCustomers = useHasApiCustomers(agentId);
    if (!agentId) return null;

    const agentHref = `${basePath}/${encodeURIComponent(agentId)}`;
    const items = [
        { href: agentHref, label: "Overview", icon: DashboardCircleIcon, exact: true },
        { href: `${agentHref}/configure`, label: "Agent", icon: UserSettings01Icon },
        { href: `${agentHref}/knowledge`, label: "Knowledge", icon: Folder02Icon },
        { href: `${agentHref}/tools`, label: "Tools", icon: Wrench01Icon },
        { href: `${agentHref}/runs`, label: "Runs", icon: LeftToRightListDashIcon },
        // Only for projects that add their own customers through the API; otherwise it lists just the built-in website/WhatsApp visitors.
        ...(hasApiCustomers || pathname.startsWith(`${agentHref}/customers`) ? [{ href: `${agentHref}/customers`, label: "Customers", icon: UserMultipleIcon }] : []),
        { href: `${agentHref}/settings`, label: "Settings", icon: Settings02Icon },
    ];

    return (
        <>
            <SidebarMenuItem>
                <SidebarMenuButton asChild size="sm" className="gap-1 text-muted-foreground">
                    <Link href={basePath}>
                        <ChevronLeft className="!h-5 !w-5" />
                        <span className="text-sm">All agents</span>
                    </Link>
                </SidebarMenuButton>
            </SidebarMenuItem>
            {items.map((item) => (
                <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                        asChild
                        size="sm"
                        tooltip={item.label}
                        isActive={item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`)}
                    >
                        <Link href={item.href} prefetch>
                            <HugeiconsIcon icon={item.icon} className="!h-5 !w-5" />
                            <span className="text-sm">{item.label}</span>
                        </Link>
                    </SidebarMenuButton>
                </SidebarMenuItem>
            ))}
        </>
    );
}
