"use client";

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/docs/ui/sidebar";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ChevronRight } from "lucide-react";
import { getNavItemIcon } from "./nav-icons";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";
import type { source } from "@/lib/source";
import { cn } from "@/lib/utils";
import { useMemo } from "react";
import Link from "next/link";

// Cencori docs surface every page in the sidebar.
const EXCLUDED_PAGES: string[] = [];

const SIDEBAR_NAME_OVERRIDES: Record<string, string> = {
    ai: 'AI',
    api: 'API',
};

function formatSidebarName(name: string): string {
    const lower = name.toLowerCase();
    if (SIDEBAR_NAME_OVERRIDES[lower]) return SIDEBAR_NAME_OVERRIDES[lower];
    // A title from meta.json or a page is already written out; only a bare folder name needs dressing.
    if (name !== lower) return name;
    return name.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function TreeIndicator({
  activeTrigger,
  hasActiveChild,
}: {
  activeTrigger: ActiveTriggerProps;
  hasActiveChild: boolean;
}) {
  const activeIndex = activeTrigger.index;

  return (
    <svg
      className={cn(
        "text-muted pointer-events-none absolute z-10 ml-1.25 flex h-full w-5! duration-200",
      )}
    >
      <ellipse
        className="text-path"
        cx="50%"
        cy="calc(100% - 15px)"
        rx="2"
        ry="2"
        fill="currentColor"
      />
      <rect
        className="text-path"
        x="9.5"
        y="0"
        width="1"
        height="calc(100% - 15px)"
        fill="currentColor"
      />
      {hasActiveChild && (
        <>
          <motion.line
            key="line-1"
            className="text-primary"
            x1="50%"
            y1="0"
            x2="50%"
            stroke="currentColor"
            strokeWidth="1"
            initial={{
              y2: 0,
              opacity: 0,
            }}
            animate={{
              y2: activeIndex === 0 ? 11 : activeIndex * 29.5 + 11,
              opacity: 1,
            }}
            transition={{
              type: "spring",
              stiffness: 200 - activeIndex * 10,
              damping: 20,
            }}
          />
          <motion.rect
            className="text-primary"
            key="rect-1"
            x="32.10%"
            width="7"
            height="7"
            rx="1"
            fill="currentColor"
            style={{
              rotate: 45,
              transformOrigin: "center",
              transformBox: "fill-box",
            }}
            initial={{
              y: 0,
              opacity: 0,
            }}
            animate={{
              y: activeIndex === 0 ? 11 : activeIndex * 29.5 + 11,
              opacity: 1,
            }}
            transition={{
              type: "spring",
              stiffness: 200 - activeIndex * 10,
              damping: 20,
            }}
          />
        </>
      )}
    </svg>
  );
}

interface ActiveTriggerProps {
  url: string;
  index: number;
  id?: string;
}

type TreeNode = (typeof source.pageTree.children)[number];
type FolderNode = Extract<TreeNode, { type: "folder" }>;
type PageNode = Extract<TreeNode, { type: "page" }>;

/** A folder's pages in order: its own page first, then its pages and any nested folder's pages. */
function folderPages(folder: FolderNode): PageNode[] {
  const pages: PageNode[] = folder.index ? [folder.index] : [];
  for (const child of folder.children) {
    if (child.type === "page") pages.push(child);
    else if (child.type === "folder") pages.push(...folderPages(child));
  }
  return pages.filter((page) => !EXCLUDED_PAGES.includes(page.url));
}

/** The folder's directory, from the url of its first page: picks its icon. */
function folderKey(folder: FolderNode, pages: PageNode[]): string {
  const segments = pages[0]?.url.split("/").filter(Boolean) ?? [];
  return segments[segments.length - 2] ?? String(folder.name);
}

/** One group of the docs sidebar: a label, then its pages and folders. */
export function NavMain({
  label,
  nodes,
}: {
  label: string;
  nodes: TreeNode[];
}) {
  const pathname = usePathname();
  const { isMobile, setOpenMobile } = useSidebar();

  const handleLinkClick = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  // Derive activeTrigger from pathname - automatically resets when navigating away
  const activeTrigger = useMemo<ActiveTriggerProps>(() => {
    for (const item of nodes) {
      if (item.type !== "folder") continue;
      const pages = folderPages(item);
      const index = pages.findIndex((page) => page.url === pathname);
      if (index >= 0) return { url: pathname, index, id: pages[index].$id };
    }
    return { url: "", index: -1 };
  }, [pathname, nodes]);

  const pageLink = (page: PageNode, name: string, iconKey: string, key: string | undefined) => {
    const isActive = page.url === pathname;
    return (
      <SidebarMenuItem key={key ?? page.url}>
        {isActive && (
          <motion.span
            layoutId="sidebar-pill"
            className="absolute inset-0 rounded-md bg-sidebar-accent"
            transition={{ type: "spring", stiffness: 350, damping: 30 }}
          />
        )}
        <SidebarMenuButton
          className={cn(
            "relative z-10 data-[active=true]:bg-transparent",
            !isActive &&
              "text-muted-foreground/90 dark:text-muted-foreground/80 hover:text-primary dark:hover:text-primary",
          )}
          isActive={isActive}
          asChild
        >
          <Link href={page.url} onClick={handleLinkClick}>
            {getNavItemIcon(iconKey)}
            <span>{name}</span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  return (
    <SidebarGroup>
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      <SidebarMenu>
        {nodes.map((item) => {
          if (item.type === "page") {
            if (EXCLUDED_PAGES.includes(item.url)) return null;
            return pageLink(item, String(item.name), item.url.split("/").pop() ?? "", item.$id);
          }
          if (item.type !== "folder") return null;

          const visibleChildren = folderPages(item);
          if (visibleChildren.length === 0) return null;
          const iconKey = folderKey(item, visibleChildren);
          const folderName = formatSidebarName(String(item.name));

          // A folder with a single page links straight to it.
          if (visibleChildren.length === 1) {
            return pageLink(visibleChildren[0], folderName, iconKey, item.$id);
          }

          const hasActiveChild = visibleChildren.some(
            (child) => child.url === activeTrigger.url,
          );

          return (
            <Collapsible
              key={item.$id}
              asChild
              className="group/collapsible"
              defaultOpen={hasActiveChild}
            >
              <SidebarMenuItem>
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton
                    className={
                      !hasActiveChild
                        ? "text-muted-foreground/90 dark:text-muted-foreground/80 hover:text-primary dark:hover:text-primary"
                        : ""
                    }
                    isActive={hasActiveChild}
                  >
                    {getNavItemIcon(iconKey)}
                    <span>{folderName}</span>
                    <ChevronRight
                      className={cn(
                        "ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90",
                        !hasActiveChild ? "opacity-60" : "opacity-100",
                      )}
                    />
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <SidebarMenuSub>
                    <TreeIndicator
                      activeTrigger={activeTrigger}
                      hasActiveChild={hasActiveChild}
                      key={item.$id}
                    />
                    {visibleChildren.map((subItem) => {
                      const isActive = activeTrigger.url === subItem.url;
                      // The folder's own page reads as its overview.
                      const name = subItem.name === item.name || subItem === item.index ? "Overview" : subItem.name;

                      return (
                        <SidebarMenuSubItem
                          key={subItem.$id ?? subItem.url}
                          className={cn("relative flex w-full")}
                        >
                          {isActive && (
                            <motion.span
                              layoutId="sidebar-pill"
                              className="absolute inset-0 rounded-md bg-sidebar-accent"
                              transition={{ type: "spring", stiffness: 350, damping: 30 }}
                            />
                          )}
                          <SidebarMenuSubButton
                            isActive={isActive}
                            className={cn(
                              "relative z-10 w-full pl-8 data-[active=true]:bg-transparent",
                              !isActive &&
                                "text-muted-foreground/90 dark:text-muted-foreground/80 hover:text-primary dark:hover:text-primary",
                            )}
                            asChild
                          >
                            <Link href={subItem.url} onClick={handleLinkClick}>
                              <span>{name}</span>
                            </Link>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      );
                    })}
                  </SidebarMenuSub>
                </CollapsibleContent>
              </SidebarMenuItem>
            </Collapsible>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
