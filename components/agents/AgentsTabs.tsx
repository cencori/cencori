"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAgentsBasePath } from "@/components/agents/studio";
import { cn } from "@/lib/utils";

/** Agents | Vault, under the Agents heading. */
export function AgentsTabs() {
    const basePath = useAgentsBasePath();
    const pathname = usePathname() ?? "";
    const onVault = pathname.startsWith(`${basePath}/vault`);
    const tabs = [
        { href: basePath, label: "Agents", active: !onVault },
        { href: `${basePath}/vault`, label: "Vault", active: onVault },
    ];
    return (
        <nav aria-label="Agents" className="mb-6 flex gap-5 border-b border-border/60">
            {tabs.map((tab) => (
                <Link
                    key={tab.href}
                    href={tab.href}
                    aria-current={tab.active ? "page" : undefined}
                    className={cn(
                        "-mb-px border-b-2 pb-2 text-sm transition-colors",
                        tab.active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                >
                    {tab.label}
                </Link>
            ))}
        </nav>
    );
}
