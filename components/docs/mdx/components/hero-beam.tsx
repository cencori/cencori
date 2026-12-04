"use client";

import { BorderBeam } from "border-beam";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";

/**
 * The colourful animated border used on the developers hero, around the docs
 * home's hero. It follows the docs' light/dark toggle, not the OS setting.
 */
export function HeroBeam({ children, className }: { children: React.ReactNode; className?: string }) {
  const { resolvedTheme } = useTheme();
  // The theme is only known after mount; until then, draw for dark like the
  // rest of the site's first paint.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <BorderBeam
      borderRadius={16}
      colorVariant="colorful"
      size="md"
      strength={0.59}
      theme={mounted && resolvedTheme === "light" ? "light" : "dark"}
      className={className}
    >
      {children}
    </BorderBeam>
  );
}
