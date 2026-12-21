import { describe, expect, it } from "vitest";
import { mainHostConsolePath } from "@/lib/console/routing";

describe("mainHostConsolePath", () => {
  it("sends console pages on the main host to the same console page", () => {
    expect(mainHostConsolePath("/home")).toBe("/home");
    expect(mainHostConsolePath("/logs")).toBe("/logs");
    expect(mainHostConsolePath("/billing/")).toBe("/billing");
    expect(mainHostConsolePath("/settings/api")).toBe("/settings/api");
  });

  it("straightens a console name read as an organization", () => {
    expect(mainHostConsolePath("/home/~/projects")).toBe("/projects");
    expect(mainHostConsolePath("/home/~")).toBe("/home");
  });

  it("leaves marketing pages and everything else on the main site", () => {
    for (const p of ["/", "/security", "/memory", "/agents", "/ai-gateway", "/cost-control", "/pricing", "/docs/x", "/api/v1/models", "/my-org/~/projects", "/tensor"]) {
      expect(mainHostConsolePath(p)).toBeNull();
    }
  });
});
