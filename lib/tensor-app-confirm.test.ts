import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-cloud", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  readTensorCloudConfig: () => ({ taskTokenSecret: "test-secret-test-secret-test-secret" }),
}));

const { openAppPending, sealAppPending } = await import("./tensor-actions");
const { asksFirst, runTensorTool } = await import("./tensor-connectors");
const { mcpClientMetadata, mcpClientMetadataUrl, registerMcpClient } = await import("./embedded/mcp-oauth");
const { GET: clientDocument } = await import("@/app/api/mcp/oauth/client/route");

const pending = { connection: "c1", action: "confirm_checkout", input: { checkout_id: "k1", confirmed: true }, chat: "chat1", after: "m1", exp: Date.now() + 60_000 };

describe("an app action that waits for their yes", () => {
  it("is sealed so it can't be changed", () => {
    const token = sealAppPending(pending)!;
    expect(openAppPending(token)).toEqual(pending);
    const [body, signature] = token.split(".");
    const changed = Buffer.from(JSON.stringify({ ...pending, input: { checkout_id: "other", confirmed: true } })).toString("base64url");
    expect(openAppPending(`${changed}.${signature}`)).toBeNull();
    expect(openAppPending(`${body}.x${signature}`)).toBeNull();
    expect(openAppPending("nonsense")).toBeNull();
  });

  it("is refused anywhere it isn't approved, before anything is called", async () => {
    const rpc = vi.fn();
    const tool = {
      name: "chowdeck__confirm_checkout",
      operation: { name: "confirm_checkout", method: "POST", path: "", pathParams: [] },
      connection: { id: "c1", slug: "chowdeck", name: "Chowdeck", asksFirst: ["confirm_checkout"], remote: { url: "https://api.chowdeck.com/mcp", organizationId: "o1" } },
    } as unknown as Parameters<typeof runTensorTool>[2];
    expect(asksFirst(tool)).toBe(true);
    const ran = await runTensorTool({ rpc } as unknown as Parameters<typeof runTensorTool>[0], "u1", tool, {});
    expect(ran.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    const reading = { ...tool, operation: { ...tool.operation, name: "search_restaurants" } } as typeof tool;
    expect(asksFirst(reading)).toBe(false);
  });
});

describe("Cencori's client document", () => {
  it("is used as the client ID where a server registers no one but reads documents", async () => {
    const server = { issuer: "https://api.chowdeck.com", authorizationEndpoint: "a", tokenEndpoint: "t", registrationEndpoint: null, clientIdMetadata: true, scopes: [] };
    await expect(registerMcpClient(server, "https://cencori.com/api/tensor/connectors/callback")).resolves.toEqual({
      clientId: "https://cencori.com/api/mcp/oauth/client",
      clientSecret: null,
    });
    expect(mcpClientMetadataUrl("http://localhost:3000/api/mcp/oauth/callback")).toBeNull();
    await expect(registerMcpClient({ ...server, clientIdMetadata: false }, "https://cencori.com/x")).rejects.toThrow();
  });

  it("names itself and lists that site's callbacks", async () => {
    const doc = mcpClientMetadata("https://console.cencori.com");
    expect(doc.client_id).toBe("https://console.cencori.com/api/mcp/oauth/client");
    expect(doc.redirect_uris).toEqual(["https://console.cencori.com/api/tensor/connectors/callback", "https://console.cencori.com/api/mcp/oauth/callback"]);
    const response = clientDocument(new NextRequest("http://0.0.0.0:3000/api/mcp/oauth/client", { headers: { "x-forwarded-host": "cencori.com" } }));
    expect(response.status).toBe(200);
    expect((await response.json()).client_id).toBe("https://cencori.com/api/mcp/oauth/client");
    const local = clientDocument(new NextRequest("http://localhost:3000/api/mcp/oauth/client", { headers: { host: "localhost:3000" } }));
    expect(local.status).toBe(404);
  });
});
