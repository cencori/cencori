"use client";

import type { ReactNode } from "react";
import { useMarketingPath } from "@/components/marketing/useMarketingPath";
import { MarketingFooter } from "@/components/marketing/MarketingFooter";
import { MarketingNav } from "@/components/nav/MarketingNav";
import { isLightMarketingPath } from "@/components/marketing/lightRoutes";

export function MarketingShell({ children }: { children: ReactNode }) {
  const pathname = useMarketingPath();
  const isDevelopers =
    pathname === "/developers" ||
    pathname?.startsWith("/developers/") ||
    pathname === "/ai-gateway";

  const isLight = isLightMarketingPath(pathname);

  return (
    <div
      className={`${isLight ? "editorial-light" : "editorial-dark"} ${
        isLight
          ? "marketing-theme"
          : isDevelopers
          ? "developers-theme [--border:#4a4a4a]"
          : "marketing-theme [--border:#b8b8b8] dark:[--border:#4a4a4a]"
      } flex min-h-screen flex-col bg-background text-foreground`}
    >
      <MarketingNav />
      <main className="flex-1">{children}</main>
      <MarketingFooter />
    </div>
  );
}
