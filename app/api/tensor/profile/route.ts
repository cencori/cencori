import { NextRequest, NextResponse } from "next/server";
import { adminUsers } from "@/lib/auth/admin-users";
import { eraseTensorData } from "@/lib/tensor-erase";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import {
  cleanName,
  cleanTensorAvatar,
  cleanTensorName,
  profileJson,
  readProfileRow,
  validateUsername,
  writeProfile,
} from "@/lib/tensor-profile";

/** Deleting an account waits for its projects' computers to be removed. */
export const maxDuration = 300;

/**
 * The desktop's view of who you are.
 *
 * Separate from /api/user/profile because that one authenticates a browser session from a cookie,
 * and Tensor has no cookies -- it holds a bearer token. Same table, same rules, different door.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Your Cencori session is invalid." },
      { headers: noStoreHeaders(), status: 401 },
    );
  }
  const row = await readProfileRow(session.admin, session.user.id);
  return NextResponse.json(
    { profile: profileJson(row, session.user) },
    { headers: noStoreHeaders() },
  );
}

export async function PATCH(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Your Cencori session is invalid." },
      { headers: noStoreHeaders(), status: 401 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "That profile change is invalid." },
      { headers: noStoreHeaders(), status: 400 },
    );
  }

  // Only what was sent. An absent key means "leave it", which is not the same as null, which means
  // "clear it" -- the desktop saves one field at a time and must not blank the others.
  const patch: Record<string, string | null> = {};
  if ("firstName" in body) patch.first_name = cleanName(body.firstName);
  if ("lastName" in body) patch.last_name = cleanName(body.lastName);
  if ("username" in body) {
    const username = validateUsername(body.username);
    if (!username.ok) {
      return NextResponse.json(
        { error: username.reason },
        { headers: noStoreHeaders(), status: 400 },
      );
    }
    patch.username = username.value;
  }

  if ("voice" in body) {
    const { tensorVoice } = await import("@/lib/tensor-voices");
    const voice = body.voice === null ? null : tensorVoice(body.voice);
    if (body.voice !== null && !voice) {
      return NextResponse.json(
        { error: "That is not one of Tensor's voices." },
        { headers: noStoreHeaders(), status: 400 },
      );
    }
    patch.tensor_voice = voice?.key ?? null;
  }

  if ("tensorName" in body) {
    const name = cleanTensorName(body.tensorName);
    if (name === undefined) {
      return NextResponse.json(
        { error: "A name for Tensor is up to 24 letters, numbers and spaces." },
        { headers: noStoreHeaders(), status: 400 },
      );
    }
    patch.tensor_name = name;
  }
  if ("tensorAvatar" in body) {
    const avatar = body.tensorAvatar === null ? null : cleanTensorAvatar(body.tensorAvatar);
    if (body.tensorAvatar !== null && !avatar) {
      return NextResponse.json(
        { error: "That face could not be read." },
        { headers: noStoreHeaders(), status: 400 },
      );
    }
    patch.tensor_avatar = avatar ? JSON.stringify(avatar) : null;
  }

  const written = await writeProfile(session.admin, session.user.id, patch);
  if (written.error) {
    return NextResponse.json(
      { error: written.error },
      { headers: noStoreHeaders(), status: written.error.includes("taken") ? 409 : 400 },
    );
  }

  const row = await readProfileRow(session.admin, session.user.id);
  return NextResponse.json(
    { profile: profileJson(row, session.user) },
    { headers: noStoreHeaders() },
  );
}

/**
 * Deleting the account, from the phone (App Store guideline 5.1.1(v): an app that makes accounts
 * must let them be deleted in the app). The same as /api/user/profile's DELETE, which the web's
 * profile page calls, but through the bearer token Tensor holds instead of a cookie.
 */
export async function DELETE(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Your Cencori session is invalid." },
      { headers: noStoreHeaders(), status: 401 },
    );
  }

  // Their chats, memory, projects and apps first: were the login gone and this not, nobody could ask again.
  try {
    await eraseTensorData(session.admin as never, session.user.id);
  } catch (error) {
    console.error("[Tensor Erase] Deleting an account's data failed", error instanceof Error ? error.message : "unknown");
    return NextResponse.json(
      { error: "Your account couldn't be deleted. Try again." },
      { headers: noStoreHeaders(), status: 503 },
    );
  }
  await session.admin.from("user_profiles").delete().eq("id", session.user.id);
  const { error } = await adminUsers.deleteUser(session.user.id);
  if (error) {
    console.error("Error deleting user:", error);
    return NextResponse.json(
      { error: "Your account couldn't be deleted. Try again." },
      { headers: noStoreHeaders(), status: 500 },
    );
  }
  return NextResponse.json({ success: true }, { headers: noStoreHeaders() });
}
