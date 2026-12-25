import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { keepPicture, keepWhatItShows } from "@/lib/tensor-seen-pictures";
import { describeImage, IMAGE_DATA_URL, VISION_MODEL } from "@/lib/tensor-vision";

// POST { image: data URL }: one picture, as it is attached in a composer (lib/tensor-seen-pictures.ts).
// Kept and looked at now; the message that carries it names its key. What looking costs is on
// their allowance, as an answer's is: a small turn of its own, as none is open yet.

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const MAX_IMAGE_CHARS = 7_000_000;
/** How long one look may take. A second is tried when the first fails. */
const LOOK_MS = 30_000;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

export async function POST(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  const session = await authenticateTensorDataRequest(authorization);
  if (!session || !authorization) return json({ error: "Your Cencori session is invalid." }, 401);
  const image = ((await request.json().catch(() => null)) as { image?: unknown } | null)?.image;
  if (typeof image !== "string") return json({ error: "Send a picture." }, 400);
  if (image.length > MAX_IMAGE_CHARS) return json({ error: "This picture is too large." }, 413);
  if (!IMAGE_DATA_URL.test(image)) return json({ error: "This kind of picture can't be read. Use a PNG, JPEG, GIF or WebP." }, 415);

  const { admin, user } = session;
  const turnKey = randomUUID();
  const { data: reservation, error: reserveError } = await admin.rpc("basecode_reserve_turn", {
    p_user_id: user.id,
    p_client_turn_key: turnKey,
    p_model: VISION_MODEL,
    p_kind: "chat",
  });
  if (reserveError) {
    console.error("[Tensor Pictures] Reserving a look failed", reserveError);
    return json({ error: "This picture couldn't be looked at. Try again." }, 503);
  }
  const reserved = reservation as { allowed?: boolean; reason?: string } | null;
  if (!reserved?.allowed) {
    return json({ error: "You have used your allowance for now. Add credits to keep going.", code: reserved?.reason ?? "usage_limit" }, 429);
  }

  try {
    const origin = new URL(request.url).origin;
    const look = () => describeImage(authorization, origin, image, { timeoutMs: LOOK_MS, turnKey });
    const [kept, shows] = await Promise.all([keepPicture(user.id, image), look().then((seen) => seen ?? look())]);
    if (!shows) {
      console.error("[Tensor Pictures] A picture could not be looked at, twice");
      return json({ error: "This picture couldn't be looked at. Try again." }, 502);
    }
    await keepWhatItShows(kept.key, shows);
    return json({ picture: { ...kept, shows } });
  } catch (error) {
    console.error("[Tensor Pictures] Keeping a picture failed", error instanceof Error ? error.message : error);
    return json({ error: "This picture couldn't be saved. Try again." }, 502);
  } finally {
    const { error } = await admin.rpc("basecode_finish_turn", { p_user_id: user.id, p_client_turn_key: turnKey, p_runtime_turn_id: null });
    if (error) console.error("[Tensor Pictures] Finishing a look failed", error);
  }
}
