import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/encryption", async (real) => ({ ...(await real<Record<string, unknown>>()), encryptApiKey: (value: string) => `e:${value}`, decryptApiKey: (value: string) => value.slice(2) }));
const tokenRequest = vi.fn();
vi.mock("@/lib/embedded/mcp-oauth", () => ({ tokenRequest }));
const { remoteAccessToken, RemoteSignedOut } = await import("@/lib/tensor-remote-connectors");

type Row = Record<string, unknown>;
let row: Row;
/** The one connection, as the database keeps it: an update applies only when its conditions hold. */
const admin = {
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...row } }) }) }),
    update: (patch: Row) => {
      const conditions: [string, unknown][] = [];
      const query = {
        eq: (name: string, value: unknown) => (conditions.push([name, value]), query),
        then: (ok: (value: unknown) => void) => {
          if (conditions.every(([name, value]) => row[name] === value)) Object.assign(row, patch);
          ok({ error: null });
        },
      };
      return query;
    },
  }),
} as never;
const refused = (status: number, oauthError?: string) => Object.assign(new Error("no"), { status, oauthError });

describe("renewing an app's sign-in", () => {
  beforeEach(() => {
    tokenRequest.mockReset();
    row = {
      id: "c", status: "active", encrypted_access_ref: "e:old", encrypted_refresh_ref: "e:r1", expires_at: new Date(0).toISOString(),
      metadata: { remote: { url: "https://app.example/mcp", resource: "r", token_endpoint: "https://app.example/token", client_id: "id", client_secret_encrypted: null, redirect_uri: "x" } },
    };
  });

  it("stays signed in when the app is only down or slow", async () => {
    for (const error of [new Error("timed out"), refused(503)]) {
      tokenRequest.mockRejectedValueOnce(error);
      await expect(remoteAccessToken(admin, "c", "o")).rejects.not.toBeInstanceOf(RemoteSignedOut);
      expect(row.status).toBe("active");
    }
    tokenRequest.mockResolvedValueOnce({ access_token: "new", refresh_token: "r2", expires_in: 3600 });
    expect(await remoteAccessToken(admin, "c", "o")).toBe("new");
    expect(row.encrypted_refresh_ref).toBe("e:r2");
  });

  it("renews once when several things need it together", async () => {
    tokenRequest.mockImplementation(async () => (await new Promise((done) => setTimeout(done, 10)), { access_token: "new", refresh_token: "r2" }));
    expect(await Promise.all([1, 2, 3].map(() => remoteAccessToken(admin, "c", "o")))).toEqual(["new", "new", "new"]);
    expect(tokenRequest).toHaveBeenCalledTimes(1);
  });

  it("uses what another server got when that one renewed it first", async () => {
    tokenRequest.mockImplementationOnce(async () => {
      Object.assign(row, { encrypted_access_ref: "e:theirs", encrypted_refresh_ref: "e:r2" });
      throw refused(400, "invalid_grant");
    });
    expect(await remoteAccessToken(admin, "c", "o")).toBe("theirs");
    expect(row.status).toBe("active");
  });

  it("asks them to sign in again when the app really ended it", async () => {
    tokenRequest.mockRejectedValueOnce(refused(400, "invalid_grant"));
    await expect(remoteAccessToken(admin, "c", "o")).rejects.toBeInstanceOf(RemoteSignedOut);
    expect(row.status).toBe("expired");
  });
});
