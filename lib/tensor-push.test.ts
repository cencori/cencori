import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { expoReceipts, sendExpo } from "@/lib/studio/push";
import { faceUrl, faceUrlFor, pushBody } from "@/lib/tensor-push";

describe("what a notification shows of a message", () => {
  it("is its plain start, one line, without Markdown or quotes", () => {
    expect(pushBody("> your question\n\n**Done.** The site is up at [marlow](https://x.y).")).toBe("Done. The site is up at marlow.");
    expect(pushBody("a ".repeat(200)).length).toBeLessThanOrEqual(160);
    expect(pushBody("```\ncode\n```")).toBe("");
  });

  it("knows a bot's face as a picture: its chosen one, its starting one, or Tensor's", () => {
    expect(faceUrlFor({ id: "b1", kind: "bot", avatar: { person: "Woman", tone: "Medium-Dark", background: "#ffd6a5" } })).toBe(
      "https://www.tensorade.app/api/face/avatar?person=Woman&tone=Medium-Dark&bg=%23ffd6a5",
    );
    expect(faceUrlFor({ id: "b2", kind: "bot", avatar: null })).toBe("https://www.tensorade.app/api/face/avatar?seed=b2");
    expect(faceUrlFor({ id: "t", kind: "tensor", avatar: null })).toBe("https://www.tensorade.app/api/face/avatar?tensor=1");
  });

  it("sends the one chat's notifications with the face they gave Tensor, or its own", async () => {
    const admin = (tensor_avatar: unknown) => {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { tensor_avatar } }) };
      return { from: vi.fn(() => query) };
    };
    const chosen = admin('{"person":"Robot","tone":"Default","background":"#c4b5f2"}');
    expect(await faceUrl(chosen, "u", null)).toBe("https://www.tensorade.app/api/face/avatar?person=Robot&tone=Default&bg=%23c4b5f2");
    expect(chosen.from).toHaveBeenCalledWith("user_profiles");
    expect(await faceUrl(admin(null), "u", null)).toBe("https://www.tensorade.app/api/face/avatar?tensor=1");
  });
});

describe("whether a notification reached the phone", () => {
  const phone = (token: string) => ({ kind: "expo" as const, token, user_id: "u", created_at: "" });
  const message = { title: "Tensor", body: "Morning", url: "tensor://chat/c" };

  it("hands on what Expo took, drops a phone that is gone, and never logs its token", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetcher = vi.fn(async () =>
      Response.json({ data: [{ status: "ok", id: "r1" }, { status: "error", message: "ExponentPushToken[b] is not registered", details: { error: "DeviceNotRegistered" } }] }),
    ) as unknown as typeof fetch;
    const taken = vi.fn();
    expect(await sendExpo([phone("ExponentPushToken[a]"), phone("ExponentPushToken[b]")], message, fetcher, taken)).toEqual(["ExponentPushToken[b]"]);
    expect(taken).toHaveBeenCalledWith(["r1"]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("ExponentPushToken");
    logged.mockRestore();
  });

  it("reads why one did not arrive", async () => {
    const fetcher = (async () => Response.json({ data: { r1: { status: "ok" }, r2: { status: "error", details: { error: "InvalidCredentials" } } } })) as typeof fetch;
    expect(await expoReceipts(["r1", "r2"], fetcher)).toEqual({ delivered: 1, errors: ["InvalidCredentials"] });
    expect(await expoReceipts(["r1"], (async () => new Response("", { status: 500 })) as typeof fetch)).toBeNull();
  });
});
