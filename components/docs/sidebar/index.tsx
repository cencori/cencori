import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
} from "@/components/docs/ui/sidebar";
import { DocsSearch } from "./docs-search";
import { source } from "@/lib/source";
import { NavMain } from "./nav-main";
import { Logo } from "@/components/logo";
import Link from "next/link";
import * as React from "react";

export function DocsSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  // The root meta.json splits the docs into groups with "---Label---"
  // separators; each group renders under its label.
  const groups: { label: string; nodes: (typeof source.pageTree.children)[number][] }[] = [];
  for (const node of source.pageTree.children) {
    if (node.type === "separator") {
      groups.push({ label: String(node.name ?? ""), nodes: [] });
      continue;
    }
    if (groups.length === 0) groups.push({ label: "Documentation", nodes: [] });
    groups[groups.length - 1].nodes.push(node);
  }

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader className="p-4 pt-6">
        <Link
          href="/"
          aria-label="Cencori home"
          className="z-10 flex items-center gap-2"
        >
          <Logo variant="wordmark" className="h-4 w-auto shrink-0" />
          <span className="font-inter text-xl font-medium normal-case tracking-tight">
            Docs
          </span>
        </Link>
      </SidebarHeader>
      <DocsSearch />
      <SidebarContent className="select-none pt-2 pb-14">
        {groups.map((group) => (
          <NavMain key={group.label} label={group.label} nodes={group.nodes} />
        ))}
      </SidebarContent>
    </Sidebar>
  );
}
