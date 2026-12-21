import "server-only";

import {
  FlyMachines,
  SANDBOX_GUEST,
  SANDBOX_VOLUME_GB,
  type FlyMachine,
  type FlyResult,
  type FlyVolume,
  type Agent37Config,
  type TensorCloudConfig,
  type sandboxMachineRequest,
  type siteMachineRequest,
} from "@/lib/tensor-cloud";

/*
 * Tensor's computers on Agent37 (agent37.com), beside the ones on Fly.
 *
 * Why: a computer on Agent37 sleeps with its memory kept and wakes in about a second, where a
 * stopped Fly machine boots cold in about a minute; and it costs about half as much. Measured
 * 2026-12-07 from Lagos: a create 1.3 s, a wake 1.1-1.2 s, a WebSocket through its port URL 0.7 s.
 *
 * Both kinds live side by side while computers move. A machine id says where it is: Agent37's are
 * stored with the "z37" prefix (z is not a hex digit, so no Fly id, 14 hex characters, starts so).
 * The gateway reads the same prefix to know how to reach it (cloud/gateway in the Tensor repo).
 *
 * An Agent37 instance carries its own disk, mounted where the image keeps a task's files (/data),
 * so it has no separate volume: AGENT37_DISK stands in for one wherever a task records a volume.
 */

const PREFIX = "z37";
/** Stands in for a volume: an Agent37 instance's disk comes with it and goes with it. */
export const AGENT37_DISK = "agent37-disk";

export function isAgent37Machine(machineId: string | null | undefined): boolean {
  return typeof machineId === "string" && machineId.startsWith(PREFIX);
}

const API = "https://api.agent37.com/v1";

type Instance = { id: string; status: string; region: string; template_revision?: number | string | null };

/**
 * The first revision of the tensor-sandbox template whose computers have today's screen: a real
 * desktop with its folders and file manager, the size of whoever watches (cloud/sandbox/screen).
 * A computer made from an earlier one moves to a new one when its screen is opened.
 */
export const SCREEN_SINCE_REVISION = 4;

/** Agent37's states in Fly's words, which is what the rest of Tensor Cloud reads. */
export function flyState(status: string): string {
  switch (status) {
    case "running":
      return "started";
    case "provisioning":
    case "starting":
    case "restarting":
    case "updating":
    case "waking":
      return "starting";
    case "stopping":
      return "stopping";
    // Asleep, its memory kept: off as far as a running slot is concerned, and woken by a start.
    case "sleeping":
    case "stopped":
      return "stopped";
    case "deleting":
    case "deleted":
      return "destroyed";
    default:
      return status;
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Agent37Machines {
  readonly #config: Agent37Config;
  readonly #fetch: typeof fetch;

  constructor(config: Agent37Config, fetcher: typeof fetch = fetch) {
    this.#config = config;
    this.#fetch = fetcher;
  }

  async #call<T>(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<FlyResult<T>> {
    let response: Response;
    try {
      response = await this.#fetch(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.#config.apiKey}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return { ok: false, status: 0, error: error instanceof Error ? error.message : "unreachable" };
    }
    const text = await response.text().catch(() => "");
    if (!response.ok) return { ok: false, status: response.status, error: text.slice(0, 300) };
    try {
      return { ok: true, value: (text ? JSON.parse(text) : null) as T };
    } catch {
      return { ok: false, status: response.status, error: "Agent37 returned an unreadable response." };
    }
  }

  /** A call Agent37 can refuse for a few seconds while a sleep is being written (409 try_again). */
  async #retrying<T>(method: string, path: string): Promise<FlyResult<T>> {
    let result = await this.#call<T>(method, path);
    for (let attempt = 0; attempt < 8 && !result.ok && result.status === 409 && /try_again/.test(result.error); attempt++) {
      await pause(1_000 + attempt * 1_000);
      result = await this.#call<T>(method, path);
    }
    return result;
  }

  static #machine(instance: Instance): FlyMachine {
    return { id: `${PREFIX}${instance.id}`, state: flyState(instance.status), region: instance.region };
  }

  static #id(machineId: string): string {
    return encodeURIComponent(machineId.slice(PREFIX.length));
  }

  async create(request: ReturnType<typeof sandboxMachineRequest>): Promise<FlyResult<FlyMachine>> {
    const { config } = request;
    const created = await this.#call<Instance>(
      "POST",
      "/instances",
      {
        template: this.#config.template,
        // A full Linux machine: its own kernel, so the runtime's command sandbox (bubblewrap) works.
        type: "vm",
        region: this.#config.region,
        resources: { cpu: SANDBOX_GUEST.cpus, memory: SANDBOX_GUEST.memory_mb / 1024, disk: SANDBOX_VOLUME_GB },
        // Where the image keeps the task's files, so they are on the instance's disk.
        mount_path: "/data",
        name: request.name,
        metadata: config.metadata,
        env: { ...config.env, TENSOR_SLEEP_URL: this.#config.sleepUrl },
        // The sandbox decides when it is idle (its watchdog knows a quiet command is still work)
        // and asks to sleep; Agent37's own timer counts only traffic to it.
        auto_sleep: false,
      },
      // Creating returns once the machine is running, which takes a second or two, longer on a
      // host that has to fetch the image first.
      180_000,
    );
    return created.ok ? { ok: true, value: Agent37Machines.#machine(created.value) } : created;
  }

  async get(machineId: string): Promise<FlyResult<FlyMachine>> {
    const found = await this.#call<Instance>("GET", `/instances/${Agent37Machines.#id(machineId)}`);
    return found.ok ? { ok: true, value: Agent37Machines.#machine(found.value) } : found;
  }

  /** The template revision it was made from: a computer keeps it for life. */
  async revision(machineId: string): Promise<FlyResult<number | null>> {
    const found = await this.#call<Instance>("GET", `/instances/${Agent37Machines.#id(machineId)}`);
    if (!found.ok) return found;
    const revision = Number(found.value.template_revision);
    return { ok: true, value: Number.isFinite(revision) ? revision : null };
  }

  /** Starts a stopped machine, or wakes a sleeping one with its memory as it was. */
  start(machineId: string): Promise<FlyResult<unknown>> {
    return this.#retrying("POST", `/instances/${Agent37Machines.#id(machineId)}/start`);
  }

  /**
   * Puts it to sleep: memory and running processes kept, billed for its disk alone, back in about
   * a second. Already asleep or stopped is not a failure.
   */
  async stop(machineId: string): Promise<FlyResult<unknown>> {
    const slept = await this.#retrying("POST", `/instances/${Agent37Machines.#id(machineId)}/sleep`);
    if (!slept.ok && slept.status === 400) {
      const found = await this.get(machineId);
      if (found.ok && found.value.state === "stopped") return { ok: true, value: null };
    }
    return slept;
  }

  /** Agent37 has no wait call: asked every half second, up to Fly's own limit of 30 seconds. */
  async waitFor(machineId: string, state: "started" | "stopped"): Promise<FlyResult<unknown>> {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const found = await this.get(machineId);
      if (found.ok && found.value.state === state) return { ok: true, value: null };
      if (!found.ok && found.status === 404) return found;
      if (Date.now() > deadline) return { ok: false, status: 408, error: `Not ${state} after 30 seconds.` };
      await pause(500);
    }
  }

  destroy(machineId: string): Promise<FlyResult<unknown>> {
    return this.#call("DELETE", `/instances/${Agent37Machines.#id(machineId)}`);
  }
}

/**
 * Tensor's computers wherever they are: each machine is asked of the place it lives, and a new
 * one is made on Agent37 for whoever is moved there (Agent37Config.users), on Fly for everyone else.
 * It answers to the same calls as FlyMachines, so everything that used that uses this instead.
 */
export class SandboxMachines {
  readonly #fly: FlyMachines;
  readonly #agent37: Agent37Machines | null;
  readonly #region: string;
  /** Whether a new computer is made on Agent37. */
  readonly onAgent37: boolean;

  constructor(config: TensorCloudConfig, userId?: string | null, fetcher: typeof fetch = fetch) {
    this.#fly = new FlyMachines(config, fetcher);
    const agent37 = config.agent37 ?? null;
    this.#agent37 = agent37 ? new Agent37Machines(agent37, fetcher) : null;
    this.#region = agent37?.region ?? "";
    this.onAgent37 = Boolean(
      agent37 && userId && (agent37.users === "all" || agent37.users.includes(userId)),
    );
  }

  #of(machineId: string): Pick<FlyMachines, "get" | "start" | "stop" | "waitFor" | "destroy"> {
    if (!isAgent37Machine(machineId)) return this.#fly;
    if (!this.#agent37) throw new Error("This computer is on Agent37, which is not set up here.");
    return this.#agent37;
  }

  createVolume(taskId: string): Promise<FlyResult<FlyVolume>> {
    if (this.onAgent37) return Promise.resolve({ ok: true, value: { id: AGENT37_DISK, region: this.#region } });
    return this.#fly.createVolume(taskId);
  }

  createSiteVolume(taskId: string, sizeGb: number): Promise<FlyResult<FlyVolume>> {
    return this.#fly.createSiteVolume(taskId, sizeGb);
  }

  destroyVolume(volumeId: string): Promise<FlyResult<unknown>> {
    if (volumeId === AGENT37_DISK) return Promise.resolve({ ok: true, value: null });
    return this.#fly.destroyVolume(volumeId);
  }

  create(
    request: ReturnType<typeof sandboxMachineRequest> | ReturnType<typeof siteMachineRequest>,
  ): Promise<FlyResult<FlyMachine>> {
    const onDisk = request.config.mounts.some((mount) => mount.volume === AGENT37_DISK);
    if (onDisk && this.#agent37) return this.#agent37.create(request as ReturnType<typeof sandboxMachineRequest>);
    return this.#fly.create(request);
  }

  get(machineId: string): Promise<FlyResult<FlyMachine>> {
    return this.#of(machineId).get(machineId);
  }

  /** Moving to another image is Fly's: an Agent37 computer keeps the template it was made from. */
  update(machineId: string, request: { config: unknown; skipLaunch?: boolean }): Promise<FlyResult<FlyMachine>> {
    if (isAgent37Machine(machineId)) return this.get(machineId);
    return this.#fly.update(machineId, request);
  }

  start(machineId: string): Promise<FlyResult<unknown>> {
    return this.#of(machineId).start(machineId);
  }

  stop(machineId: string): Promise<FlyResult<unknown>> {
    return this.#of(machineId).stop(machineId);
  }

  waitFor(machineId: string, state: "started" | "stopped"): Promise<FlyResult<unknown>> {
    return this.#of(machineId).waitFor(machineId, state);
  }

  destroy(machineId: string): Promise<FlyResult<unknown>> {
    return this.#of(machineId).destroy(machineId);
  }
}
