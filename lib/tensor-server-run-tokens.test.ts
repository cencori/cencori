import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const SECRET = "x".repeat(48);
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/tensor-cloud", async (real) => ({ ...(await real<typeof import("@/lib/tensor-cloud")>()), readTensorCloudConfig: () => ({ taskTokenSecret: SECRET }) }));

const cloud = await import("@/lib/tensor-cloud");
const { authenticateTensorInferenceRequest } = await import("@/lib/tensor-cloud-tasks");

/**
 * Every pass this server gives its own turns must also be good for the model call the turn makes.
 * Check-ins had one that was not, and every one of them failed.
 */
describe("a turn run inside the server", () => {
  it("names every kind of pass where model calls are let in", async () => {
    const { readFileSync } = await import("fs");
    const [made, letIn] = ["lib/tensor-cloud.ts", "lib/tensor-cloud-tasks.ts"].map((file) => readFileSync(file, "utf8"));
    const kinds = [...made!.matchAll(/export const ((?:SCHEDULE|CHANNEL|GROUP|BACKGROUND|CHECK_IN)_TOKEN_PREFIX)/g)].map((one) => one[1]!);
    expect(kinds).toHaveLength(5);
    for (const kind of kinds) expect(letIn).toContain(`bearer.startsWith(${kind})`);
    for (const check of made!.matchAll(/export function (verify(?:Schedule|Channel|Group|Background|CheckIn)Token)\(/g)) expect(letIn).toContain(`${check[1]}(authorization, config.taskTokenSecret)`);
  });

  it("lets a check-in make its model call, as the person it is for", async () => {
    for (const kind of ["hello", "morning", "learn", "later"] as const) {
      const pass = `Bearer ${cloud.signCheckInToken({ userId: "u", chatId: "c", kind }, SECRET)}`;
      expect(cloud.verifyCheckInToken(pass, SECRET)).toEqual({ userId: "u", chatId: "c", kind });
      expect(await authenticateTensorInferenceRequest(pass)).toMatchObject({ user: { id: "u" } });
    }
    expect(await authenticateTensorInferenceRequest(`Bearer ${cloud.signCheckInToken({ userId: "u", chatId: "c", kind: "learn" }, "y".repeat(48))}`)).toBeNull();
  });
});
