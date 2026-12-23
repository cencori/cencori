import { createHash, createHmac } from "node:crypto";
import type { FlyResult, TensorCloudConfig } from "@/lib/tensor-cloud";

/*
 * Shared machines for published apps, on Agent37.
 *
 * Agent37's smallest machine is sixteen times what a published app needs, so apps live many to a
 * machine, each sealed in its own container with its own disk and limits. The manager that does
 * that, and starts an app when someone visits, is cloud/apps-host in the Tensor repo; this asks it
 * for things. A deployment on one records the shared machine as its machine_id, so that machine
 * must never be destroyed for one app: an app is removed from it.
 *
 * Which machines there are is asked of Agent37, and how full each is of the machine itself, so
 * there is no list here that could be wrong.
 */

const API = "https://api.agent37.com/v1";
const PREFIX = "z37";
const PORT = 8080;
/** The template cloud/apps-host/build.sh publishes. */
const TEMPLATE = "tensor-apps";

/**
 * One machine, in Europe, where the gateway is. 14 apps is what holds a smaller plan's app under a
 * dollar a month on a full one; twenty small ones ran on it at once in 1.7 GB when this was sized.
 * An app's disk is promised its size but takes only what it uses; the rest is Docker's.
 */
export const APP_HOST = {
  region: "eu",
  cpu: 2,
  memory: 4,
  diskGb: 20,
  promisedGb: 17,
  apps: 14,
  /** What Agent37 asks a month: the machine if it never slept, and its disk by the gigabyte. */
  monthlyUsd: 11.32,
  diskUsdPerGb: 0.08,
} as const;

type Instance = { id: string; status: string; template?: string | null };

export function hostToken(sandboxTokenSecret: string): string {
  return createHmac("sha256", sandboxTokenSecret).update("apps-host").digest("base64url");
}
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export type AppOnHost = { task: string; diskGb: number; imported: { ok: boolean; error?: string; files?: number } | null };

export class AppHosts {
  readonly #apiKey: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;

  constructor(config: Pick<TensorCloudConfig, "agent37" | "sandboxTokenSecret">, fetcher: typeof fetch = fetch) {
    if (!config.agent37) throw new Error("Agent37 is not set up here.");
    this.#apiKey = config.agent37.apiKey;
    this.#token = hostToken(config.sandboxTokenSecret);
    this.#fetch = fetcher;
  }

  async #ask<T>(url: string, init: RequestInit, timeoutMs: number): Promise<FlyResult<T>> {
    try {
      const response = await this.#fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const text = await response.text();
      if (!response.ok) return { ok: false, status: response.status, error: text.slice(0, 300) };
      return { ok: true, value: (text ? JSON.parse(text) : null) as T };
    } catch (error) {
      return { ok: false, status: 0, error: error instanceof Error ? error.message : "unreachable" };
    }
  }

  #api<T>(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<FlyResult<T>> {
    return this.#ask<T>(
      `${API}${path}`,
      {
        method,
        headers: { authorization: `Bearer ${this.#apiKey}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      timeoutMs,
    );
  }

  /** Asks a machine's manager. A sleeping machine wakes for it. */
  #host<T>(machineId: string, method: string, path: string, body?: unknown, timeoutMs = 90_000): Promise<FlyResult<T>> {
    return this.#ask<T>(
      `https://${machineId.slice(PREFIX.length)}-${PORT}.agent37.app/_host${path}`,
      {
        method,
        headers: {
          "x-agent37-key": this.#apiKey,
          authorization: `Bearer ${this.#token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      timeoutMs,
    );
  }

  /** Every shared machine there is, or null when Agent37 could not say. */
  async #all(): Promise<string[] | null> {
    const listed = await this.#api<{ data: Instance[] }>("GET", "/instances");
    if (!listed.ok || !Array.isArray(listed.value?.data)) return null;
    return listed.value.data
      .filter((one) => one.template === TEMPLATE && !["deleting", "deleted", "failed"].includes(one.status))
      .map((one) => `${PREFIX}${one.id}`);
  }

  async #make(): Promise<FlyResult<string>> {
    const created = await this.#api<Instance>(
      "POST",
      "/instances",
      {
        template: TEMPLATE,
        type: "vm",
        region: APP_HOST.region,
        resources: { cpu: APP_HOST.cpu, memory: APP_HOST.memory, disk: APP_HOST.diskGb },
        mount_path: "/data",
        name: "tensor-apps",
        env: { HOST_TOKEN_SHA256: sha256(this.#token), HOST_MAX_APPS: String(APP_HOST.apps), HOST_DISK_GB: String(APP_HOST.promisedGb) },
        // Asleep when nobody visits any of its apps, and woken by the next visitor.
        auto_sleep: true,
        idle_timeout_seconds: 300,
      },
      180_000,
    );
    if (!created.ok) return created;
    const machineId = `${PREFIX}${created.value.id}`;
    // Its manager answers once Docker is up and the apps' image is in.
    for (let attempt = 0; attempt < 40; attempt++) {
      const status = await this.#host(machineId, "GET", "/status", undefined, 10_000);
      if (status.ok) return { ok: true, value: machineId };
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    await this.#api("DELETE", `/instances/${created.value.id}`);
    return { ok: false, status: 504, error: "The new shared machine did not start." };
  }

  /** Makes sure an app has its place on the machine it is recorded on. */
  keep(machineId: string, app: { taskId: string; tokenSha256: string; diskGb: number; importToken?: string }): Promise<FlyResult<unknown>> {
    return this.#host(machineId, "PUT", `/apps/${app.taskId}`, {
      tokenSha256: app.tokenSha256,
      diskGb: app.diskGb,
      ...(app.importToken ? { importSha256: sha256(app.importToken) } : {}),
    });
  }

  /** Finds an app a place: on the first machine with room, or on a new one. Says which. */
  async place(app: { taskId: string; tokenSha256: string; diskGb: number; importToken?: string }): Promise<FlyResult<string>> {
    const machines = await this.#all();
    // Not knowing is no reason to make another machine.
    if (!machines) return { ok: false, status: 503, error: "Agent37 could not list the shared machines." };
    let trouble: FlyResult<never> | null = null;
    for (const machineId of machines) {
      const placed = await this.keep(machineId, app);
      if (placed.ok) return { ok: true, value: machineId };
      if (placed.status !== 409) trouble = placed;
    }
    // A machine that is there but not answering is trouble, not a full house.
    if (trouble) return trouble;
    const made = await this.#make();
    if (!made.ok) return made;
    const placed = await this.keep(made.value, app);
    return placed.ok ? made : placed;
  }

  read(machineId: string, taskId: string): Promise<FlyResult<AppOnHost>> {
    return this.#host(machineId, "GET", `/apps/${taskId}`, undefined, 30_000);
  }

  /** Takes an app off its machine, with its data. Not being there is what was asked for. */
  remove(machineId: string, taskId: string): Promise<FlyResult<unknown>> {
    return this.#host(machineId, "DELETE", `/apps/${taskId}`);
  }

  /** A link that opens this machine's manager for a few minutes, for one that holds no key. */
  async link(machineId: string, seconds: number): Promise<FlyResult<string>> {
    const signed = await this.#api<{ url: string }>("POST", `/instances/${machineId.slice(PREFIX.length)}/signed-url`, { port: PORT, ttl_seconds: seconds });
    return signed.ok ? { ok: true, value: signed.value.url } : signed;
  }
}
