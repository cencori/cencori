import { describe, expect, it } from "vitest";
import { AGENT37_DISK, flyState, isAgent37Machine, SandboxMachines } from "@/lib/tensor-agent37";
import { readTensorCloudConfig, sandboxMachineRequest, type TensorCloudConfig } from "@/lib/tensor-cloud";

const secret = (n: number) => String(n).repeat(40);
const env = {
  TENSOR_CLOUD_FLY_API_TOKEN: "fly-token",
  TENSOR_CLOUD_SANDBOX_IMAGE: "registry.fly.io/tensor-sandbox:test",
  TENSOR_CLOUD_GATEWAY_URL: "wss://gateway.example",
  TENSOR_CLOUD_TICKET_SECRET: secret(1),
  TENSOR_CLOUD_SANDBOX_TOKEN_SECRET: secret(2),
  TENSOR_CLOUD_TASK_TOKEN_SECRET: secret(3),
};

function recorder(answers: Record<string, unknown>) {
  const calls: { method: string; url: string; body: unknown; authorization: string | null }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    calls.push({
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      authorization: headers.get("authorization"),
    });
    const key = `${init.method} ${new URL(url).pathname}`;
    const answer = answers[key] ?? {};
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

describe("Tensor computers on Agent37", () => {
  it("is off unless its key is set, and then names who moves", () => {
    expect(readTensorCloudConfig(env)?.agent37).toBeNull();
    const config = readTensorCloudConfig({ ...env, TENSOR_AGENT37_API_KEY: "sk_live_x", TENSOR_AGENT37_USERS: "a, b" });
    expect(config?.agent37).toMatchObject({ template: "tensor-sandbox", region: "eu", users: ["a", "b"] });
    expect(readTensorCloudConfig({ ...env, TENSOR_AGENT37_API_KEY: "k", TENSOR_AGENT37_USERS: "all" })?.agent37?.users).toBe("all");
  });

  it("reads its states as Fly's", () => {
    expect(flyState("running")).toBe("started");
    expect(flyState("sleeping")).toBe("stopped");
    expect(flyState("waking")).toBe("starting");
    expect(flyState("deleted")).toBe("destroyed");
  });

  it("makes a moved person's computer on Agent37, and leaves everyone else's on Fly", async () => {
    const config = readTensorCloudConfig({ ...env, TENSOR_AGENT37_API_KEY: "sk_live_x", TENSOR_AGENT37_USERS: "mover" }) as TensorCloudConfig;
    const { calls, fetcher } = recorder({ "POST /v1/instances": { id: "abc123def4", status: "running", region: "eu" } });

    const mover = new SandboxMachines(config, "mover", fetcher);
    expect(mover.onAgent37).toBe(true);
    const volume = await mover.createVolume("task-1");
    expect(volume).toEqual({ ok: true, value: { id: AGENT37_DISK, region: "eu" } });
    const created = await mover.create(
      sandboxMachineRequest(
        { taskId: "00000000-0000-0000-0000-000000000001", userId: "mover", volumeId: AGENT37_DISK, repositoryUrl: null, repositoryRef: null },
        config,
      ),
    );
    expect(created).toEqual({ ok: true, value: { id: "z37abc123def4", state: "started", region: "eu" } });
    expect(isAgent37Machine("z37abc123def4")).toBe(true);
    const sent = calls[0]!;
    expect(sent.url).toBe("https://api.agent37.com/v1/instances");
    expect(sent.authorization).toBe("Bearer sk_live_x");
    expect(sent.body).toMatchObject({
      template: "tensor-sandbox",
      type: "vm",
      region: "eu",
      mount_path: "/data",
      auto_sleep: false,
      resources: { cpu: 2, memory: 4, disk: 5 },
      env: { TENSOR_SLEEP_URL: "https://cencori.com/api/tensor/cloud/sandbox/sleep" },
    });
    expect((sent.body as { env: Record<string, string> }).env.CENCORI_TOKEN).toBeTruthy();

    // Its disk goes with it: there is no volume to remove.
    expect(await mover.destroyVolume(AGENT37_DISK)).toEqual({ ok: true, value: null });

    const stayer = new SandboxMachines(config, "stayer", fetcher);
    expect(stayer.onAgent37).toBe(false);
  });

  it("asks each machine of the place it is: sleep for Agent37's, Fly's own calls for Fly's", async () => {
    const config = readTensorCloudConfig({ ...env, TENSOR_AGENT37_API_KEY: "sk_live_x" }) as TensorCloudConfig;
    const { calls, fetcher } = recorder({ "GET /v1/instances/abc123def4": { id: "abc123def4", status: "sleeping", region: "eu" } });
    const machines = new SandboxMachines(config, null, fetcher);

    await machines.stop("z37abc123def4");
    expect(calls.at(-1)).toMatchObject({ method: "POST", url: "https://api.agent37.com/v1/instances/abc123def4/sleep" });
    expect(await machines.get("z37abc123def4")).toEqual({ ok: true, value: { id: "z37abc123def4", state: "stopped", region: "eu" } });
    await machines.start("z37abc123def4");
    expect(calls.at(-1)).toMatchObject({ method: "POST", url: "https://api.agent37.com/v1/instances/abc123def4/start" });

    await machines.stop("0123456789abcd");
    expect(calls.at(-1)?.url).toBe("https://api.machines.dev/v1/apps/tensor-sandbox/machines/0123456789abcd/stop");
  });
});
