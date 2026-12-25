import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/encryption", async (real) => ({ ...(await real<Record<string, unknown>>()), decryptApiKey: (value: string) => value }));
const discoverMcpTools = vi.fn();
vi.mock("@/lib/embedded/mcp", () => ({ discoverMcpTools }));
const { keptOperations, remoteOperations, toolCacheForget } = await import("@/lib/tensor-remote-connectors");

let kept: unknown;
const row = { id: "c", status: "active", metadata: { remote: { url: "https://app.example/mcp", token_endpoint: "", client_id: "", custom: { name: "Shop", auth: "none" } } } };
const admin = {
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row }) }) }),
    update: (patch: { tool_snapshot?: unknown }) => ({ eq: async () => void (kept = patch.tool_snapshot) }),
  }),
} as never;
const list = (snapshot?: unknown) => remoteOperations(admin, "c", "o", "https://app.example/mcp", snapshot);

describe("what an app can do", () => {
  beforeEach(() => {
    toolCacheForget("c");
    kept = undefined;
    discoverMcpTools.mockReset().mockResolvedValue({ tools: [{ name: "search" }] });
  });

  it("is asked for once, and kept with the connection", async () => {
    const [one, two] = await Promise.all([list(), list()]);
    expect(one.map((tool) => tool.name)).toEqual(["search"]);
    expect(two).toEqual(one);
    expect(discoverMcpTools).toHaveBeenCalledTimes(1);
    expect(keptOperations(kept)).toEqual(one);
  });

  it("answers from the last listing at once, however slow the app is, and asks again behind it", async () => {
    const before = [{ name: "old", method: "GET", path: "", pathParams: [], parameters: {} }];
    let answer: (value: unknown) => void = () => {};
    discoverMcpTools.mockReturnValue(new Promise((done) => (answer = done)));
    expect(await list({ at: new Date().toISOString(), operations: before })).toEqual(before);
    await vi.waitFor(() => expect(discoverMcpTools).toHaveBeenCalledTimes(1));
    answer({ tools: [{ name: "new" }] });
    await vi.waitFor(async () => expect((await list()).map((tool) => tool.name)).toEqual(["new"]));
  });

  it("does not start from one too old, or with only a count", () => {
    expect(keptOperations({ at: new Date(0).toISOString(), operations: [{ name: "a" }] })).toBeNull();
    expect(keptOperations({ at: new Date().toISOString(), count: 3 })).toBeNull();
  });
});
