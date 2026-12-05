import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Pictures Tensor makes for what it builds: a flyer for an event, a banner, a product shot. In a
 * project's chat, make_image starts one in the background (it takes longer than a tool call may)
 * through Tensor's own inference route, so it is checked against the plan and billed like the turn;
 * image_ready gives its address once it is made, and Tensor fetches it into the project.
 */

const TABLE = "tensor_images";
const SIZES = { square: "1024x1024", portrait: "1024x1536", landscape: "1536x1024" } as const;
export type Shape = keyof typeof SIZES;

export async function startImage(
  admin: Admin,
  input: { userId: string; taskId: string; prompt: string; shape: Shape },
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const prompt = input.prompt.trim().slice(0, 4000);
  if (prompt.length < 10) return { ok: false, message: "Describe the picture: what it shows, its words, colours and style." };
  // Only ones still really being made: a server that went away leaves "making" behind.
  const { count } = await admin
    .from(TABLE)
    .select("id", { count: "exact", head: true })
    .eq("task_id", input.taskId)
    .eq("status", "making")
    .gt("created_at", new Date(Date.now() - 10 * 60_000).toISOString());
  if ((count ?? 0) >= 3) return { ok: false, message: "Three pictures are already being made here; wait for them first." };
  const { data, error } = await admin.from(TABLE).insert({ task_id: input.taskId, user_id: input.userId, prompt, shape: input.shape }).select("id").single();
  if (error || !data) return { ok: false, message: "It could not be started just now." };
  const id = data.id as string;
  void make(admin, { ...input, prompt, id }).catch((failure) => console.error("[Tensor Images] Making failed", failure));
  return { ok: true, id };
}

async function make(admin: Admin, input: { id: string; userId: string; taskId: string; prompt: string; shape: Shape }): Promise<void> {
  const finish = (patch: Record<string, unknown>) => admin.from(TABLE).update({ ...patch, finished_at: new Date().toISOString() }).eq("id", input.id);
  try {
    const [{ readTensorCloudConfig, signTaskToken }, { NextRequest }, inference, files] = await Promise.all([
      import("@/lib/tensor-cloud"),
      import("next/server"),
      import("@/app/api/tensor/inference/v1/[...path]/route"),
      import("@/lib/storage/files"),
    ]);
    const cloud = readTensorCloudConfig();
    if (!cloud) throw new Error("Tensor is not configured to make pictures.");
    // As the project's own computer would ask: the task's credential, during its turn, on its plan.
    const token = signTaskToken({ userId: input.userId, taskId: input.taskId }, cloud.taskTokenSecret);
    const response = await inference.POST(
      new NextRequest("http://localhost/api/tensor/inference/v1/images/generations", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-image-2", prompt: input.prompt, size: SIZES[input.shape], quality: "medium", responseFormat: "b64_json" }),
      }),
      { params: Promise.resolve({ path: ["images", "generations"] }) },
    );
    const body = (await response.json().catch(() => null)) as { images?: Array<{ b64_json?: string; url?: string }>; error?: unknown; message?: string } | null;
    if (!response.ok || !body?.images?.length) {
      const said = typeof body?.error === "object" && body?.error ? (body.error as { message?: string }).message : body?.message;
      throw new Error(said || `The picture could not be made (${response.status}).`);
    }
    const image = body.images[0]!;
    let bytes: Uint8Array;
    if (image.b64_json) bytes = Uint8Array.from(Buffer.from(image.b64_json, "base64"));
    else if (image.url) bytes = new Uint8Array(await (await fetch(image.url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
    else throw new Error("The picture came back empty.");
    const key = `${input.taskId}/${input.id}.png`;
    const stored = await files.putFile("tensor-images", key, bytes, "image/png");
    if (stored.error) throw new Error(stored.error);
    await finish({ status: "ready", url: files.fileUrl("tensor-images", key) });
  } catch (error) {
    await finish({ status: "failed", error: error instanceof Error ? error.message.slice(0, 300) : "It could not be made." });
  }
}

export async function imageStatus(admin: Admin, taskId: string, id: string): Promise<{ status: string; url: string | null; error: string | null } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await admin.from(TABLE).select("status, url, error, created_at").eq("id", id).eq("task_id", taskId).maybeSingle();
  if (!data) return null;
  // Made by a server that went away: not coming.
  if (data.status === "making" && Date.now() - Date.parse(data.created_at as string) > 10 * 60_000) return { status: "failed", url: null, error: "It stopped partway. Try again." };
  return { status: data.status as string, url: (data.url as string | null) ?? null, error: (data.error as string | null) ?? null };
}
