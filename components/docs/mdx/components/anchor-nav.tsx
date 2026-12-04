"use client";

import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** A dropdown that jumps to a section further down the page. */
export function AnchorNav({ items, label = "Jump to an industry" }: { items: { id: string; label: string }[]; label?: string }) {
  const jump = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    history.replaceState(null, "", `#${id}`);
  };
  return (
    <div className="not-prose mt-8">
      <DropdownMenu>
        <DropdownMenuTrigger className="inline-flex h-9 items-center gap-2 rounded-md bg-foreground/[0.06] px-3 text-[13px] text-foreground outline-none transition-colors duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-foreground/[0.1] data-[state=open]:bg-foreground/[0.1]">
          {label}
          <HugeiconsIcon icon={ArrowDown01Icon} className="h-3.5 w-3.5 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[240px]">
          {items.map((item) => (
            <DropdownMenuItem key={item.id} onSelect={() => jump(item.id)} className="text-[13px]">
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
