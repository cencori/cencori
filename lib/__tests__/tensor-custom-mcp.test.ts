import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const lookup = vi.fn();
vi.mock("node:dns/promises", () => {
  const mocked = { lookup: (...args: unknown[]) => lookup(...args) };
  return { ...mocked, default: mocked };
});
vi.mock("@/lib/encryption", () => ({
  encryptApiKey: (value: string) => `sealed:${Buffer.from(value).toString("base64")}`,
  decryptApiKey: (value: string) => Buffer.from(value.replace(/^sealed:/, ""), "base64").toString(),
}));
const discoverMcpTools = vi.fn();
vi.mock("@/lib/embedded/mcp", () => ({ discoverMcpTools: (...args: unknown[]) => discoverMcpTools(...args), callMcpTool: vi.fn() }));
const prepareRemoteSignIn = vi.fn();
vi.mock("@/lib/tensor-remote-connectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tensor-remote-connectors")>();
  return { ...actual, prepareRemoteSignIn: (...args: unknown[]) => prepareRemoteSignIn(...args) };
});

import {
  addCustomMcp,
  checkCustomMcpUrl,
  cleanCustomMcpName,
  CUSTOM_MCP_LIMIT,
  customOf,
  normalizeCustomMcpUrl,
  parseCustomMcpAuth,
} from "@/lib/tensor-custom-mcp";
import { remoteStateOf } from "@/lib/tensor-remote-connectors";
import { servedTools, type ServedConnection } from "@/lib/connectors/mcp-endpoint";
import { findConnection } from "@/lib/tensor-chat-apps";

/** A stand-in for the admin client: the rows each table answers with, and what was inserted. */
function fakeAdmin(tables: { tool_connections?: unknown[]; connectors?: unknown[] } = {}) {
  const inserted: Array<Record<string, unknown>> = [];
  const from = (table: string) => {
    const rows = (tables as Record<string, unknown[] | undefined>)[table] ?? [];
    const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "is", "like", "neq", "ilike", "order", "update"]) query[method] = () => query;
    query.limit = () => Promise.resolve({ data: rows, error: null });
    query.maybeSingle = () => Promise.resolve({ data: rows[0] ?? null, error: null });
    query.insert = (row: Record<string, unknown>) => {
      inserted.push(row);
      return { select: () => ({ single: () => Promise.resolve({ data: { id: "00000000-0000-4000-8000-000000000001" }, error: null }) }) };
    };
    return query;
  };
  return { admin: { from } as never, inserted };
}

const home = { projectId: "project", organizationId: "org" };
const publicAddress = () => lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);

beforeEach(() => {
  lookup.mockReset();
  discoverMcpTools.mockReset();
  prepareRemoteSignIn.mockReset();
});

describe("a custom MCP server's address", () => {
  it("keeps public https addresses, without their fragment", () => {
    expect(normalizeCustomMcpUrl(" https://mcp.example.com/mcp#top ")).toBe("https://mcp.example.com/mcp");
    expect(normalizeCustomMcpUrl("https://93.184.216.34/mcp")).toBe("https://93.184.216.34/mcp");
  });

  it("refuses anything but a public https address", () => {
    for (const bad of [
      "http://mcp.example.com/mcp",
      "https://localhost/mcp",
      "https://127.0.0.1/mcp",
      "https://2130706433/mcp",
      "https://10.0.0.5/mcp",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/mcp",
      "https://[fd00::1]/mcp",
      "https://user:pass@mcp.example.com/mcp",
      "https://db.internal/mcp",
      "https://printer.local/mcp",
      "https://intranet/mcp",
      "ftp://mcp.example.com",
      "not a url",
      42,
      "",
    ]) {
      expect(normalizeCustomMcpUrl(bad)).toBeNull();
    }
  });

  it("refuses a name that resolves to a private address", async () => {
    lookup.mockResolvedValue([{ address: "10.1.2.3", family: 4 }]);
    await expect(checkCustomMcpUrl("https://sneaky.example.com/mcp")).rejects.toMatchObject({ status: 400 });
    lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }, { address: "::ffff:127.0.0.1", family: 6 }]);
    await expect(checkCustomMcpUrl("https://sneaky.example.com/mcp")).rejects.toMatchObject({ status: 400 });
    publicAddress();
    await expect(checkCustomMcpUrl("https://mcp.example.com/mcp")).resolves.toBe("https://mcp.example.com/mcp");
  });
});

describe("a custom MCP server's name and key", () => {
  it("names it plainly, or after its host", () => {
    expect(cleanCustomMcpName("  Our   CRM <script>  ", "https://mcp.acme.com/mcp")).toBe("Our CRM script");
    expect(cleanCustomMcpName("", "https://mcp.acme.com/mcp")).toBe("acme.com");
    expect(cleanCustomMcpName("x".repeat(200), "https://acme.com").length).toBe(60);
  });

  it("sends a token as a bearer token, or a header as given", () => {
    expect(parseCustomMcpAuth({})).toEqual({ kind: "none" });
    expect(parseCustomMcpAuth({ token: "abc123" })).toEqual({ kind: "header", name: "Authorization", value: "Bearer abc123" });
    expect(parseCustomMcpAuth({ token: "Bearer abc123" })).toEqual({ kind: "header", name: "Authorization", value: "Bearer abc123" });
    expect(parseCustomMcpAuth({ header_name: "X-Api-Key", header_value: "k" })).toEqual({ kind: "header", name: "X-Api-Key", value: "k" });
  });

  it("refuses headers that would change the request, and values that could split it", () => {
    for (const name of ["Host", "Content-Length", "Cookie", "Mcp-Session-Id", "Transfer-Encoding", "Bad Header", "X:Y"]) {
      expect(() => parseCustomMcpAuth({ header_name: name, header_value: "v" })).toThrow();
    }
    expect(() => parseCustomMcpAuth({ header_name: "X-Api-Key", header_value: "a\r\nHost: evil" })).toThrow();
    expect(() => parseCustomMcpAuth({ token: "a\nb" })).toThrow();
    expect(() => parseCustomMcpAuth({ token: "t", header_name: "X-Key", header_value: "v" })).toThrow();
    expect(() => parseCustomMcpAuth({ header_name: "X-Key" })).toThrow();
  });
});

describe("adding a custom MCP server", () => {
  it("checks a key by listing tools with it, and keeps the key sealed", async () => {
    publicAddress();
    discoverMcpTools.mockResolvedValue({ tools: [{ name: "a" }, { name: "b" }], transport: "modern" });
    const { admin, inserted } = fakeAdmin();
    const added = await addCustomMcp(admin, home, "user-1", {
      url: "https://mcp.acme.com/mcp",
      name: "Acme",
      auth: { kind: "header", name: "X-Api-Key", value: "secret-key" },
      returnUrl: null,
    });
    expect(added).toMatchObject({ status: "active", name: "Acme", tools: 2, authorizeUrl: null });
    expect(added.slug).toMatch(/^custom-[0-9a-f]{8}$/);
    expect(discoverMcpTools).toHaveBeenCalledWith({ url: "https://mcp.acme.com/mcp", headers: { "X-Api-Key": "secret-key" } });
    const row = inserted[0]!;
    expect(row).toMatchObject({ owner_type: "user", external_user_id: "user-1", connector_id: null, status: "active", key_hint: "mcp.acme.com" });
    expect(JSON.stringify(row)).not.toContain("secret-key");
    expect(remoteStateOf(row.metadata)?.url).toBe("https://mcp.acme.com/mcp");
    expect(customOf(row.metadata)).toEqual({ name: "Acme", auth: "header", header_name: "X-Api-Key" });
  });

  it("says when the server refuses the key", async () => {
    publicAddress();
    discoverMcpTools.mockRejectedValue(Object.assign(new Error("401"), { httpStatus: 401 }));
    const { admin, inserted } = fakeAdmin();
    await expect(addCustomMcp(admin, home, "u", { url: "https://mcp.acme.com/mcp", auth: { kind: "header", name: "Authorization", value: "Bearer x" }, returnUrl: null }))
      .rejects.toMatchObject({ status: 400, message: "The server refused that key." });
    expect(inserted).toHaveLength(0);
  });

  it("uses a server that needs nothing as it is", async () => {
    publicAddress();
    discoverMcpTools.mockResolvedValue({ tools: [{ name: "x" }], transport: "modern" });
    const { admin, inserted } = fakeAdmin();
    const added = await addCustomMcp(admin, home, "u", { url: "https://open.example.com/mcp", auth: { kind: "none" }, returnUrl: null });
    expect(added).toMatchObject({ status: "active", name: "open.example.com", tools: 1 });
    expect(customOf(inserted[0]!.metadata)?.auth).toBe("none");
  });

  it("signs in when the server asks for it, and is pending until it comes back", async () => {
    publicAddress();
    discoverMcpTools.mockRejectedValue(Object.assign(new Error("401"), { httpStatus: 401 }));
    prepareRemoteSignIn.mockImplementation(async (opts: { url: string; custom: unknown }) => ({
      remote: { url: opts.url, resource: opts.url, token_endpoint: "https://auth.acme.com/token", client_id: "c", client_secret_encrypted: null, redirect_uri: "r", custom: opts.custom },
      discovery: { resource: opts.url, server: { authorizationEndpoint: "https://auth.acme.com/authorize", tokenEndpoint: "https://auth.acme.com/token" } },
      authorizeUrl: (id: string) => `https://auth.acme.com/authorize?state=${id}`,
    }));
    const { admin, inserted } = fakeAdmin();
    const added = await addCustomMcp(admin, home, "u", { url: "https://mcp.acme.com/mcp", name: "Acme", auth: { kind: "none" }, returnUrl: "https://tensorade.app/connected/connections/chat" });
    expect(added.status).toBe("pending");
    expect(added.authorizeUrl).toBe("https://auth.acme.com/authorize?state=00000000-0000-4000-8000-000000000001");
    expect(inserted[0]).toMatchObject({ status: "pending" });
    expect(customOf(inserted[0]!.metadata)).toEqual({ name: "Acme", auth: "oauth" });
  });

  it("will not sign in over plain http", async () => {
    publicAddress();
    discoverMcpTools.mockRejectedValue(Object.assign(new Error("401"), { httpStatus: 401 }));
    prepareRemoteSignIn.mockResolvedValue({
      remote: {},
      discovery: { resource: "", server: { authorizationEndpoint: "http://auth.acme.com/authorize", tokenEndpoint: "https://auth.acme.com/token" } },
      authorizeUrl: () => "",
    });
    const { admin } = fakeAdmin();
    await expect(addCustomMcp(admin, home, "u", { url: "https://mcp.acme.com/mcp", auth: { kind: "none" }, returnUrl: null })).rejects.toMatchObject({ status: 400 });
  });

  it("asks for a key when the server refuses and offers no sign-in", async () => {
    publicAddress();
    discoverMcpTools.mockRejectedValue(Object.assign(new Error("401"), { httpStatus: 401 }));
    prepareRemoteSignIn.mockRejectedValue(new Error("mcp.acme.com sign-in could not be found."));
    const { admin } = fakeAdmin();
    await expect(addCustomMcp(admin, home, "u", { url: "https://mcp.acme.com/mcp", auth: { kind: "none" }, returnUrl: null }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining("needs a key") });
  });

  it("holds each person to their limit, and to one of each server", async () => {
    publicAddress();
    const full = Array.from({ length: CUSTOM_MCP_LIMIT }, (_, i) => ({ id: `${i}`, status: "active", metadata: { remote: { url: `https://s${i}.example.com/mcp`, token_endpoint: "", client_id: "", custom: { name: `s${i}`, auth: "none" } } } }));
    await expect(addCustomMcp(fakeAdmin({ tool_connections: full }).admin, home, "u", { url: "https://new.example.com/mcp", auth: { kind: "none" }, returnUrl: null }))
      .rejects.toMatchObject({ status: 409 });
    await expect(addCustomMcp(fakeAdmin({ tool_connections: full.slice(0, 1) }).admin, home, "u", { url: "https://s0.example.com/mcp", auth: { kind: "none" }, returnUrl: null }))
      .rejects.toMatchObject({ status: 409, message: "That server is already added." });
    expect(discoverMcpTools).not.toHaveBeenCalled();
  });

  it("names it apart from a catalog app of the same name", async () => {
    publicAddress();
    discoverMcpTools.mockResolvedValue({ tools: [], transport: "modern" });
    const added = await addCustomMcp(fakeAdmin({ connectors: [{ slug: "gmail" }] }).admin, home, "u", { url: "https://mail.example.com/mcp", name: "Gmail", auth: { kind: "none" }, returnUrl: null });
    expect(added.name).toBe("Gmail (MCP)");
  });

  it("never reaches a private address", async () => {
    lookup.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    const { admin } = fakeAdmin();
    await expect(addCustomMcp(admin, home, "u", { url: "https://metadata.example.com/mcp", auth: { kind: "none" }, returnUrl: null })).rejects.toMatchObject({ status: 400 });
    expect(discoverMcpTools).not.toHaveBeenCalled();
  });
});

describe("a custom server's tools", () => {
  const connection = (slug: string, name: string, tools: string[]): ServedConnection => ({
    id: `${slug}-id`, slug, name, owner: {} as never, state: { toolkit: slug, account_id: null }, version: null,
    operations: tools.map((tool) => ({ name: tool, method: "POST", path: "", pathParams: [], parameters: { type: "object", properties: {} } })),
  });

  it("are named under its own slug, never a catalog app's", () => {
    const tools = servedTools([connection("gmail", "Gmail", ["send_email"]), connection("custom-0a1b2c3d", "Gmail (MCP)", ["send_email"])]);
    expect(tools.map((tool) => tool.name)).toEqual(["gmail__send_email", "custom-0a1b2c3d__send_email"]);
  });

  it("do not stand in for a catalog app with the same name", () => {
    const catalog = connection("gmail", "Gmail", ["send_email"]);
    const custom = connection("custom-0a1b2c3d", "Gmail", ["send_email"]);
    expect(findConnection([catalog, custom], "Gmail")).toBe(catalog);
    expect(findConnection([catalog, custom], "custom-0a1b2c3d")).toBe(custom);
  });
});
