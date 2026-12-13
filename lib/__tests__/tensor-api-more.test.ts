import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { domainJson, normalizeDomain, type DomainRow } from "@/lib/tensor-api-domains";
import { normalizeExternalId, normalizeUploadPath, readUploadList, summarizeApiUsage, type UsageRow } from "@/lib/tensor-api";

describe("a project's own domains", () => {
  it("keeps hostnames and refuses what cannot be one", () => {
    expect(normalizeDomain("WWW.Bakery.com")).toBe("www.bakery.com");
    expect(normalizeDomain("https://shop.bakery.co.uk/menu")).toBe("shop.bakery.co.uk");
    expect(normalizeDomain("bakery.com.")).toBe("bakery.com");
    for (const bad of ["localhost", "10.0.0.1", "-bad.com", "a..com", "x.cencori.app", "cencori.com", "y.tensorade.app", 42, ""]) {
      expect(normalizeDomain(bad)).toBeNull();
    }
    expect(normalizeDomain("shop.sites.example", ["sites.example"])).toBeNull();
  });

  it("says what to set: a CNAME for a subdomain, the edge's addresses for a bare domain", () => {
    const row = { domain: "www.bakery.com", status: "pending", error: null, created_at: "", verified_at: null } as unknown as DomainRow;
    expect(domainJson(row).dns).toEqual({ type: "CNAME", name: "www.bakery.com", value: "domains.cencori.app" });
    expect(domainJson({ ...row, domain: "bakery.com" }).dns.type).toBe("A");
  });
});

describe("files sent in", () => {
  it("keeps paths inside the project", () => {
    expect(normalizeUploadPath("images/logo.png")).toBe("images/logo.png");
    expect(normalizeUploadPath("./images//logo.png")).toBe("images/logo.png");
    for (const bad of ["/etc/passwd", "../x", "a/../../x", ".env", "public/.git/config", "node_modules/x.js", "", 3]) {
      expect(normalizeUploadPath(bad)).toBeNull();
    }
  });

  it("reads files given as data, under uploads/ unless a path is given", async () => {
    const files = await readUploadList([
      { name: "logo.png", data_base64: Buffer.from("png").toString("base64") },
      { path: "public/hero.jpg", data_base64: Buffer.from("jpg").toString("base64") },
    ]);
    expect(files.map((file) => file.path)).toEqual(["uploads/logo.png", "public/hero.jpg"]);
    expect(files[0].bytes.toString()).toBe("png");
    await expect(readUploadList([{ path: "../x", data_base64: "" }])).rejects.toMatchObject({ code: "bad_path" });
    await expect(readUploadList([{ name: "x.png" }])).rejects.toMatchObject({ code: "bad_file" });
    await expect(readUploadList([{ url: "http://169.254.169.254/latest" }])).rejects.toMatchObject({ code: "fetch_failed" });
  });
});

describe("usage", () => {
  it("keeps the partner's own id short and plain", () => {
    expect(normalizeExternalId(" user_42 ")).toBe("user_42");
    expect(normalizeExternalId("x".repeat(201))).toBeNull();
    expect(normalizeExternalId("a\nb")).toBeNull();
    expect(normalizeExternalId(7)).toBeNull();
  });

  it("sums turns and disks by key, project and the partner's own id", async () => {
    const tasks = [
      { id: "p1", project_name: "Bakery", api_external_id: "cust-1" },
      { id: "p2", project_name: "Florist", api_external_id: "cust-1" },
      { id: "p3", project_name: "Garage", api_external_id: null },
    ];
    const admin = {
      from: () => {
        let ids: string[] = [];
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: (_: string, values: string[]) => ((ids = values), chain),
          then: (resolve: (value: unknown) => void) => resolve({ data: tasks.filter((task) => ids.includes(task.id)), error: null }),
        };
        return chain;
      },
    } as never;
    const rows: UsageRow[] = [
      { task_id: "p1", api_key_id: "k1", kind: "turns", units: 3, cost_microusd: 1_500_000 },
      { task_id: "p1", api_key_id: "k1", kind: "disk", units: 30, cost_microusd: 492_780 },
      { task_id: "p2", api_key_id: "k2", kind: "turns", units: 1, cost_microusd: 250_000 },
      { task_id: "p3", api_key_id: "k2", kind: "turns", units: 2, cost_microusd: 100_000 },
    ];
    const byKey = await summarizeApiUsage(admin, "u", rows, "key");
    expect(byKey).toEqual([
      expect.objectContaining({ key_id: "k1", projects: 1, turns: 3, cost_usd: 1.99278, disk_cost_usd: 0.49278 }),
      expect.objectContaining({ key_id: "k2", projects: 2, turns: 3, cost_usd: 0.35 }),
    ]);
    const byCustomer = await summarizeApiUsage(admin, "u", rows, "external_id");
    expect(byCustomer.map((group) => [group.external_id, group.projects])).toEqual([["cust-1", 2], [null, 1]]);
    const byProject = await summarizeApiUsage(admin, "u", rows, "project");
    expect(byProject[0]).toMatchObject({ project_id: "p1", name: "Bakery", external_id: "cust-1" });
  });
});
