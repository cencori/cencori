import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { authenticateTensorDataRequest, isUuid, readThreadUsageEntries } from "@/lib/tensor-data";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { invalidateTensorAccess } from "@/lib/config-cache";
import { finishTensorTurn, reserveTensorTurn } from "@/lib/tensor-turn-reservation";
import { readTask } from "@/lib/tensor-cloud-tasks";

type TurnBillingBody = {
  action?: unknown;
  clientTurnKey?: unknown;
  model?: unknown;
  runtimeTurnId?: unknown;
  threadId?: unknown;
  threadTokens?: unknown;
  /** The project the turn is in, when it is one: a team's project bills its owner. */
  taskId?: unknown;
};

export async function POST(request: NextRequest) {
  // The app calls this before every turn with its bearer token, so it takes the cached check the
  // inference proxy uses; a browser session (cookie) still goes the full way.
  const authorization = request.headers.get("authorization");
  const session = authorization?.startsWith("Bearer ")
    ? await authenticateTensorDataRequest(authorization)
    : await authenticateTensorBillingRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Your Cencori session is invalid." },
      { headers: noStoreHeaders(), status: 401 },
    );
  }

  let body: TurnBillingBody;
  try {
    body = (await request.json()) as TurnBillingBody;
  } catch {
    return NextResponse.json(
      { error: "The Tensor usage request is invalid." },
      { headers: noStoreHeaders(), status: 400 },
    );
  }
  /**
   * Release the leases a previous run of the app left behind.
   *
   * A reservation is held for two hours and closed by the turn that opened it. A process that dies
   * first — a crash, a force quit, a developer killing the app — closes nothing, and the key is a
   * per-turn UUID held only in that process's memory, so nothing can ever close it again. The next
   * launch then meets its own abandoned lease as a concurrency limit and the user is locked out
   * until the two hours elapse, with no action available to them that helps.
   *
   * A freshly started app has no turn in flight by definition, which is the one moment this can be
   * said safely. It is called there and nowhere else.
   *
   * Answered before the turn-key guard below, because this action carries no turn key — it is
   * closing keys that no longer exist anywhere.
   */
  if (body.action === "release-stale") {
    // The inference proxy caches an allowed check per user; a closed lease must not outlive it.
    await invalidateTensorAccess(session.user.id);
    const { data: account } = await session.admin
      .from("basecode_billing_accounts")
      .select("id")
      .eq("user_id", session.user.id)
      .maybeSingle();
    if (!account?.id) {
      return NextResponse.json({ released: 0 }, { headers: noStoreHeaders() });
    }

    const { data: released, error } = await session.admin
      .from("basecode_turn_reservations")
      .update({ status: "released", completed_at: new Date().toISOString() })
      .eq("account_id", account.id)
      .in("status", ["reserved", "running"])
      .select("id");
    if (error) {
      console.error("[Tensor Billing] Releasing stale reservations failed", error);
      return NextResponse.json(
        { error: "Tensor could not release the previous reservations." },
        { headers: noStoreHeaders(), status: 503 },
      );
    }
    return NextResponse.json(
      { released: released?.length ?? 0 },
      { headers: noStoreHeaders() },
    );
  }

  if (!isUuid(body.clientTurnKey)) {
    return NextResponse.json(
      { error: "The Tensor turn key is invalid." },
      { headers: noStoreHeaders(), status: 400 },
    );
  }

  // A turn in a team's project is the team owner's to pay for: the project's machine makes its
  // model calls as the owner, and they are counted against the owner's open reservation
  // (lib/tensor-teams.ts). Given a project the caller may open, the turn is reserved there.
  let payer = session.user.id;
  if (typeof body.taskId === "string" && body.taskId) {
    const task = await readTask(session.admin, session.user.id, body.taskId).catch(() => null);
    if (task) payer = task.user_id;
  }

  if (body.action === "reserve") {
    const model = typeof body.model === "string" ? body.model.slice(0, 160) : null;
    let result;
    try {
      result = await reserveTensorTurn(session.admin, payer, body.clientTurnKey, model);
    } catch (error) {
      console.error("[Tensor Billing] Turn reservation failed", error);
      return NextResponse.json(
        { error: "Tensor could not reserve usage for this turn." },
        { headers: noStoreHeaders(), status: 503 },
      );
    }
    return NextResponse.json(result, {
      headers: noStoreHeaders(),
      status: result.allowed ? 200 : result.reason === "concurrency_limit" ? 409 : 429,
    });
  }

  if (body.action === "finish") {
    const runtimeTurnId =
      typeof body.runtimeTurnId === "string" ? body.runtimeTurnId.slice(0, 200) : null;
    let finished: boolean;
    try {
      finished = await finishTensorTurn(session.admin, payer, body.clientTurnKey, runtimeTurnId);
    } catch (error) {
      console.error("[Tensor Billing] Turn finalization failed", error);
      return NextResponse.json(
        { error: "Tensor could not finish the usage reservation." },
        { headers: noStoreHeaders(), status: 503 },
      );
    }
    // The count is the *thread's* running total, not this turn's own spend, so it is stored as a
    // replace against the thread rather than summed across the thread's turns. Recorded after the
    // lease closes and never allowed to fail it: a turn must release its reservation either way.
    const [usage] = readThreadUsageEntries([
      { threadId: body.threadId, tokens: body.threadTokens, updatedAt: Date.now() },
    ]);
    if (usage) {
      const { error: usageError } = await session.admin.rpc("basecode_record_thread_usage", {
        p_user_id: payer,
        p_threads: [usage],
      });
      if (usageError) {
        console.error("[Tensor Billing] Thread usage could not be recorded", usageError);
      }
    }

    return NextResponse.json({ finished }, { headers: noStoreHeaders() });
  }

  return NextResponse.json(
    { error: "The Tensor usage action is invalid." },
    { headers: noStoreHeaders(), status: 400 },
  );
}
