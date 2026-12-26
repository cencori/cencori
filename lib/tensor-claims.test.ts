import { afterEach, describe, expect, it, vi } from "vitest";
import type { TracePart } from "@/lib/tensor-chats";
import { claimGate, hasActed, isFalseClaim, soundsDone } from "./tensor-claims";

const run = (text: string, size = 3) => {
  const gate = claimGate();
  let shown = "";
  for (let i = 0; i < text.length; i += size) shown += gate.feed(text.slice(i, i + size));
  const rest = gate.end();
  return { shown: shown + (rest ?? ""), held: rest === null ? gate.held() : null };
};
const step = (name: string, input: Record<string, string> = {}, status = "done") => ({ type: "action", name, input, status }) as unknown as TracePart;

describe("words that sound done", () => {
  it("are noticed", () => {
    for (const one of ["Sent. Roy's got your \"Hi Roy\".", "Done, it's disconnected. Here's your fresh link:", "I've just sent it", "All set, the password is changed", "Your 9am reminder has been cancelled.", "Booked. Lunch at 1.", "Yes, I’ve deleted it", "Ok, sent to Ada."]) expect(soundsDone(one), one).toBe(true);
  });
  it("are not found in ordinary talk", () => {
    for (const one of ["Hey! What's up?", "I can send it if you like.", "Lagos is the largest city in Nigeria.", "Want me to cancel it?", "Say yes and it goes out.", "Four people are waiting, two that matter."]) expect(soundsDone(one), one).toBe(false);
  });
});

describe("the gate", () => {
  it("never lets a claim out, however it streams", () => {
    for (const size of [1, 3, 17, 400]) {
      expect(run("Sent. Roy's got your hi.", size)).toEqual({ shown: "", held: "Sent. Roy's got your hi." });
      expect(run("Let me see. I've sent it.", size).shown).not.toContain("sent");
    }
  });
  it("lets everything else through whole", () => {
    const long = "The sun rises in the east and warms the land. ".repeat(40);
    for (const text of ["Hey!", long]) expect(run(text)).toEqual({ shown: text, held: null });
  });
  it("shows it all, once, when the claim was true", () => {
    const gate = claimGate();
    const before = gate.feed("Yes, I've sent it.");
    expect(before + gate.release() + gate.feed(" Anything else?") + gate.end()).toBe("Yes, I've sent it. Anything else?");
  });
});

describe("having done something", () => {
  it("is not looking, asking or failing", () => {
    const read = step("use_app", { app: "Gmail" });
    for (const parts of [[], [step("tensor_actions")], [step("tensor_do", { action: "inbox.catch_up" })], [step("tensor_do", { action: "inbox.reply", confirm: "a.b" })], [step("tensor_do", { action: "inbox.reply" }, "failed")], [read]]) expect(hasActed(parts, new Set([read]))).toBe(false);
    for (const one of [step("tensor_do", { action: "inbox.reply" }), step("tensor_do", { action: "inbox.disconnect" }), step("use_app", { app: "Gmail" }), step("write_document")]) expect(hasActed([one], new Set())).toBe(true);
  });
});

describe("the check", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (content: string) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }))));
  const asked = [{ role: "system" as const, content: "" }, { role: "user" as const, content: "yes\n\n[Tensor's note: in your previous answer you asked them before doing inbox.reply in Tensor]" }];
  it("says what the model says", async () => {
    process.env.CENCORI_COPILOT_API_KEY = "k";
    answer("FALSE");
    expect(await isFalseClaim(asked, "Sent.")).toBe(true);
    answer("OK");
    expect(await isFalseClaim(asked, "Sent.")).toBe(false);
  });
  it("without an answer, trusts no claim after a yes that was not carried out", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect(await isFalseClaim(asked, "Sent.")).toBe(true);
    expect(await isFalseClaim([asked[0], { role: "user", content: "shorten this" }], "Done: short.")).toBe(false);
  });
});
