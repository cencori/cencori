import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { botInstructions, botJson, cleanAbilities, cleanAvatar, type Bot } from "@/lib/tensor-bots";

const base: Bot = {
  id: "b1",
  user_id: "u1",
  kind: "bot",
  name: "Amanda",
  role: "front desk at Thehouze",
  personality: "warm, brief, never uses emoji",
  avatar_url: null,
  avatar: null,
  greeting: null,
  abilities: ["customers", "money"],
  task_id: "t1",
  chat_id: "c1",
  plain_chat_id: null,
  agent_id: "a1",
  position: 0,
  archived_at: null,
  created_at: "2026-12-07T00:00:00Z",
  updated_at: "2026-12-07T00:00:00Z",
};

describe("bots", () => {
  it("keeps only known abilities, each once, however they are written", () => {
    expect(cleanAbilities(["Research", "outside agents", "outside-agents", "flying", 3])).toEqual(["research", "outside_agents"]);
    expect(cleanAbilities("research")).toBeNull();
  });

  it("opens every bot on its plain chat, with its computer apart", () => {
    expect(botJson({ ...base, plain_chat_id: "p1" }).thread).toEqual({ kind: "plain", chatId: "p1" });
    expect(botJson({ ...base, plain_chat_id: "p1" }).computer).toEqual({ projectId: "t1", chatId: "c1" });
    expect(botJson(base).thread).toBeNull();
    expect(botJson({ ...base, task_id: null, chat_id: null }).computer).toBeNull();
  });

  it("tells a bot in its conversation to hand real work to its computer", () => {
    expect(botInstructions(base, true, "conversation")).toContain("work_on_computer");
    expect(botInstructions(base, true)).not.toContain("work_on_computer");
  });

  it("tells a bot who it is, how to work and what it can do, and mentions WhatsApp only with customers", () => {
    const first = botInstructions(base, true);
    expect(first).toContain("You are Amanda");
    expect(first).toContain("never uses emoji");
    expect(first).toContain("WhatsApp");
    expect(first).toContain("not a limit on what you do");
    expect(first).not.toContain("Stay within");
    const tensor = botInstructions({ ...base, kind: "tensor", name: "Tensor", role: null, personality: null }, true);
    expect(tensor).toContain("You are Tensor, made by Cencori");
    expect(tensor).toContain("make_bot");
    expect(botInstructions({ ...base, greeting: "Hey, I'm Amanda." }, true)).toContain("do not greet them again");
    expect(botInstructions({ ...base, abilities: ["research"] }, true)).not.toContain("WhatsApp");
    expect(botInstructions(base, false)).toBe("You are Amanda, front desk at Thehouze. How you work: warm, brief, never uses emoji Answer like a person texting: as long as the message needs, no longer. Never call yourself by the name of the model you run on (Maximo, Claude, GPT, Gemini, DeepSeek, Llama or any other), never say you are one, and never name it: you are Amanda. If asked what model or AI you are, say that.");
    expect(first).toContain("Straight to the point");
  });

  it("keeps a face's plain choices and refuses anything else", () => {
    expect(cleanAvatar({ person: "Woman office worker", tone: "Medium-Dark", background: "#b07fe8" })).toEqual({ person: "Woman office worker", tone: "Medium-Dark", background: "#b07fe8" });
    expect(cleanAvatar({ skin: "<script>" })).toBeUndefined();
    expect(cleanAvatar([1])).toBeUndefined();
    expect(cleanAvatar(null)).toBeNull();
  });
});
