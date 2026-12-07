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

  it("points a bot at its project's home chat and Tensor at its plain chat", () => {
    expect(botJson(base).thread).toEqual({ kind: "project", projectId: "t1", chatId: "c1" });
    expect(botJson({ ...base, kind: "tensor", task_id: null, chat_id: null, plain_chat_id: "p1" }).thread).toEqual({ kind: "plain", chatId: "p1" });
    expect(botJson({ ...base, chat_id: null }).thread).toBeNull();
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
    expect(botInstructions(base, false)).toBe("You are Amanda, front desk at Thehouze. How you work: warm, brief, never uses emoji Answer like a person texting: as long as the message needs, no longer.");
    expect(first).toContain("Match the length of what they sent");
  });

  it("keeps a face's plain choices and refuses anything else", () => {
    expect(cleanAvatar({ person: "Woman office worker", tone: "Medium-Dark", background: "#b07fe8" })).toEqual({ person: "Woman office worker", tone: "Medium-Dark", background: "#b07fe8" });
    expect(cleanAvatar({ skin: "<script>" })).toBeUndefined();
    expect(cleanAvatar([1])).toBeUndefined();
    expect(cleanAvatar(null)).toBeNull();
  });
});
