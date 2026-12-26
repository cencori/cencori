import { describe, expect, it } from "vitest";
import type { TracePart } from "@/lib/tensor-chats";
import { approvedConfirm, isPlainYes } from "./tensor-plain-yes";

describe("a plain yes", () => {
  it("is known however it is said", () => {
    for (const yes of ["yes", "yes.", "Yes please", "do it.", "Yes, send it", "yes go ahead", "ok send", "👍", "👍🏾", "sure, thanks"]) expect(isPlainYes(yes), yes).toBe(true);
  });
  it("is not anything more, or less", () => {
    for (const no of ["", "no", "yes but change it to hello", "don't send it", "not now", "yes?", "wait", "yes, and tell Ada too", "ok what does it say", "now", "send it to Ada"]) expect(isPlainYes(no), no).toBe(false);
  });
});

describe("what a yes is for", () => {
  const asked = (confirm: string) => ({ type: "action", name: "tensor_do", input: { action: "inbox.reply", confirm }, status: "done" }) as unknown as TracePart;
  const before = { role: "assistant", id: "m" };
  it("is the one thing just asked about", () => {
    expect(approvedConfirm("yes.", before, new Map([["m", [asked("a")]]]))).toEqual({ tool: "tensor_do", confirm: "a" });
    expect(approvedConfirm("yes", before, new Map([["m", [{ ...asked("b"), name: "use_app" } as TracePart]]]))).toEqual({ tool: "use_app", confirm: "b" });
    expect(approvedConfirm("make it warmer", before, new Map([["m", [asked("a")]]]))).toBeNull();
    expect(approvedConfirm("yes", before, new Map([["m", [asked("a"), asked("b")]]]))).toBeNull();
    expect(approvedConfirm("yes", before, new Map([["older", [asked("a")]]]))).toBeNull();
    expect(approvedConfirm("yes", { role: "user", id: "m" }, new Map([["m", [asked("a")]]]))).toBeNull();
  });
});
