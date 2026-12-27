import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { answered, beatenNote, decide, decideFollowUp, exploredLines, isSkip, lastSaidLines, nextMorning, readLocalTime, recallFor, rhythmFrom, rhythmLine } = await import("@/lib/tensor-check-ins");
const { dailyCheckInNote } = await import("@/lib/tensor-one-chat");

const LAGOS = "Africa/Lagos";
const at = (iso: string) => new Date(iso);

describe("the next morning", () => {
  it("is 9 today on their clock when it is still early, else 9 tomorrow", () => {
    expect(nextMorning(at("2026-12-18T06:00:00Z"), LAGOS).toISOString()).toBe("2026-12-18T08:00:00.000Z");
    expect(nextMorning(at("2026-12-18T08:00:00Z"), LAGOS).toISOString()).toBe("2026-12-19T08:00:00.000Z");
    expect(nextMorning(at("2026-12-18T20:00:00Z"), "America/Los_Angeles").toISOString()).toBe("2026-12-19T17:00:00.000Z");
  });
});

describe("when Tensor texts first", () => {
  // 15:00 in Lagos; they built a site this morning, said yes, and went quiet at 11:00.
  const base = { now: at("2026-12-18T14:00:00Z"), timeZone: LAGOS, off: false, oneChat: true, lastAt: "2026-12-18T10:01:00Z", theirLastAt: "2026-12-18T10:00:00Z", checkIns: [] as Array<{ at: string; kind: string }> };

  it("comes back in after three quiet hours", () => {
    expect(decide(base)).toEqual({ kind: "later" });
  });

  it("picks up the conversation before showing them anything new, once", () => {
    expect(decide({ ...base, lesson: true })).toEqual({ kind: "later" });
    // Six quiet hours, and it had nothing to say to that conversation: the lesson comes.
    expect(decide({ ...base, lesson: true, now: at("2026-12-18T16:05:00Z") })).toEqual({ kind: "learn" });
    // Said once already today, and answered.
    expect(decide({ ...base, lesson: true, now: at("2026-12-18T17:30:00Z"), lastAt: "2026-12-18T14:10:00Z", theirLastAt: "2026-12-18T14:10:00Z", checkIns: [{ at: "2026-12-18T14:00:00Z", kind: "later" }] })).toEqual({ kind: "learn" });
  });

  it("never follows one they left unanswered with another", () => {
    expect(decide({ ...base, now: at("2026-12-18T17:30:00Z"), lastAt: "2026-12-18T14:01:00Z", checkIns: [{ at: "2026-12-18T14:01:00Z", kind: "later" }] })).toMatchObject({ why: "waiting for them" });
  });

  it("shows them something it can do once a day, from noon", () => {
    expect(decide({ ...base, lesson: true, now: at("2026-12-18T10:30:00Z"), lastAt: "2026-12-18T04:00:00Z", theirLastAt: "2026-12-18T04:00:00Z" })).toMatchObject({ why: "later today", next: at("2026-12-18T11:00:00Z") });
    expect(decide({ ...base, lesson: true, now: at("2026-12-18T17:30:00Z"), lastAt: "2026-12-18T14:01:00Z", checkIns: [{ at: "2026-12-18T14:01:00Z", kind: "learn" }] })).toMatchObject({ why: "waiting for them" });
  });

  it("shows it even when the morning text is still unanswered", () => {
    const morning = { ...base, lesson: true, now: at("2026-12-19T12:00:00Z"), lastAt: "2026-12-19T08:05:00Z", checkIns: [{ at: "2026-12-19T08:05:00Z", kind: "morning" }] };
    expect(decide(morning)).toEqual({ kind: "learn" });
  });

  it("waits until it has been quiet long enough", () => {
    const verdict = decide({ ...base, lastAt: "2026-12-18T12:30:00Z", theirLastAt: "2026-12-18T12:30:00Z" });
    expect(verdict).toEqual({ next: at("2026-12-18T15:30:00Z"), why: "not quiet long enough" });
  });

  it("checks in in the morning when they have said nothing today, even if an email was told already", () => {
    expect(decide({ ...base, now: at("2026-12-19T08:05:00Z") })).toEqual({ kind: "morning" });
    expect(decide({ ...base, now: at("2026-12-19T09:00:00Z"), lastAt: "2026-12-19T08:05:00Z", checkIns: [{ at: "2026-12-19T08:05:00Z", kind: "event" }] })).toEqual({ kind: "morning" });
  });

  it("stays quiet at night, and when off", () => {
    expect(decide({ ...base, now: at("2026-12-18T21:30:00Z") })).toMatchObject({ why: "asleep", next: at("2026-12-19T08:00:00Z") });
    expect(decide({ ...base, off: true })).toMatchObject({ why: "off" });
    expect(decide({ ...base, oneChat: false })).toMatchObject({ why: "not on one chat" });
  });

  it("comes every morning for a week of silence, then once a week, then not at all", () => {
    const ignored = (day: string) => ({ at: `${day}T08:05:00Z`, kind: "morning" });
    const week = { ...base, lesson: true, lastAt: "2026-12-21T08:05:00Z", checkIns: [ignored("2026-12-21"), ignored("2026-12-20"), ignored("2026-12-19")] };
    expect(decide({ ...week, now: at("2026-12-22T08:05:00Z") })).toEqual({ kind: "morning" });
    // Days of silence: the morning only.
    expect(decide({ ...week, now: at("2026-12-21T13:00:00Z") })).toMatchObject({ why: "waiting for them" });
    expect(decide({ ...week, now: at("2026-12-26T08:05:00Z") })).toMatchObject({ why: "once a week now" });
    expect(decide({ ...week, now: at("2026-12-28T08:05:00Z") })).toEqual({ kind: "morning" });
    expect(decide({ ...week, now: at("2027-01-30T08:05:00Z") })).toMatchObject({ why: "not active" });
  });

  it("speaks first at most three times a day", () => {
    const verdict = decide({ ...base, now: at("2026-12-18T19:00:00Z"), lastAt: "2026-12-18T15:00:00Z", theirLastAt: "2026-12-18T15:00:00Z", checkIns: [{ at: "2026-12-18T14:00:00Z", kind: "later" }, { at: "2026-12-18T11:00:00Z", kind: "learn" }, { at: "2026-12-18T08:00:00Z", kind: "morning" }] });
    expect(verdict).toMatchObject({ why: "enough today" });
  });
});

describe("what they have explored", () => {
  it("names each app with what was done and the latest, newest first", () => {
    const lines = exploredLines([
      { created_at: "2026-12-12T12:00:00Z", parts: [{ type: "action", name: "use_app", status: "done", input: { app: "chowdeck", action: "place_order", input: '{"item":"jollof rice"}' } }] },
      { created_at: "2026-12-15T12:00:00Z", parts: [{ type: "action", name: "work_on_computer", status: "done" }, { type: "action", name: "web_search", status: "failed" }] },
      { created_at: "2026-12-10T12:00:00Z", parts: [{ type: "action", name: "use_app", status: "done", input: { app: "chowdeck", action: "search_restaurants", input: "{}" } }] },
    ]);
    expect(lines[0]).toMatch(/^- building \(sites, apps, tools\): 1 time, last 2026-12-15$/);
    expect(lines[1]).toContain("the app chowdeck: 2 times, last 2026-12-12");
    expect(lines[1]).toContain("most recently: place_order {\"item\":\"jollof rice\"}");
    expect(lines.some((line) => line.includes("web"))).toBe(false);
  });
});

describe("the note", () => {
  const known = { name: "Bola", returning: true, latest: null, tensorName: null };
  const now = at("2026-12-18T14:00:00Z");
  it("comes back in after a quiet while, building on what they used and not repeating itself", () => {
    const note = dailyCheckInNote(known, now, LAGOS, { mode: "later", explored: ["- the app chowdeck: 2 times"], recent: [{ at: "2026-12-17T08:00:00Z", text: "Morning! Want me to sort your inbox?" }] });
    expect(note).toContain("coming back in");
    expect(note).toContain("Never offer any of these as if it were new");
    expect(note).toContain("Want me to sort your inbox?");
  });
  it("knows whether it is texting first or they opened it", () => {
    expect(dailyCheckInNote(known, now, LAGOS, { mode: "morning", explored: [], recent: [] })).toContain("texting them first");
    expect(dailyCheckInNote(known, now, LAGOS)).toContain("just opened your chat");
  });
});

describe("their rhythm", () => {
  it("is the usual 9 to 9 until there is enough to go on", () => {
    expect(rhythmFrom(["2026-12-18T10:00:00Z"], LAGOS)).toMatchObject({ wake: 9, sleep: 21, known: false });
  });
  it("follows when they really write, a night owl's past midnight", () => {
    const times: string[] = [];
    for (let day = 1; day <= 10; day += 1) {
      for (const hour of [11, 14, 20, 23]) times.push(`2026-12-${String(day).padStart(2, "0")}T${String(hour - 1).padStart(2, "0")}:30:00Z`);
      times.push(`2026-12-${String(day + 1).padStart(2, "0")}T00:30:00Z`); // 01:30 in Lagos
    }
    const rhythm = rhythmFrom(times, LAGOS);
    expect(rhythm.known).toBe(true);
    expect(rhythm.wake).toBe(11);
    expect(rhythm.sleep).toBe(24);
    expect(rhythmLine(rhythm)).toContain("between 11:00 and 00:00");
  });
  it("moves the quiet hours: no texting first before they are usually up", () => {
    const late = { wake: 11, sleep: 24, busiest: [], known: true };
    const base = { timeZone: LAGOS, off: false, oneChat: true, lastAt: "2026-12-17T21:00:00Z", theirLastAt: "2026-12-17T21:00:00Z", checkIns: [] };
    expect(decide({ ...base, now: at("2026-12-18T08:30:00Z"), rhythm: late })).toMatchObject({ why: "asleep", next: at("2026-12-18T10:00:00Z") });
    expect(decide({ ...base, now: at("2026-12-18T10:05:00Z"), rhythm: late })).toEqual({ kind: "morning" });
  });
});

describe("how its texts landed", () => {
  it("finds the reply to each, up to the next one or half a day", () => {
    const spoke = [
      { at: "2026-12-17T08:00:00Z", kind: "morning", text: "a" },
      { at: "2026-12-17T14:00:00Z", kind: "later", text: "b" },
    ];
    const landed = answered(spoke, ["2026-12-17T08:20:00Z", "2026-12-18T09:00:00Z"]);
    expect(landed.map((one) => [one.text, one.answeredInMinutes])).toEqual([["b", null], ["a", 20]]);
  });
});

describe("follow-ups and events", () => {
  const base = { now: at("2026-12-18T12:00:00Z"), timeZone: LAGOS, off: false, oneChat: true, lastAt: "2026-12-18T09:00:00Z", theirLastAt: "2026-12-18T09:00:00Z", checkIns: [] as Array<{ at: string; kind: string }> };
  it("goes at its moment, even soon after the last message", () => {
    expect(decideFollowUp(base)).toEqual({ go: true });
    expect(decideFollowUp({ ...base, lastAt: "2026-12-18T11:50:00Z" })).toEqual({ go: true });
  });
  it("waits while they are mid-conversation, or asleep", () => {
    expect(decideFollowUp({ ...base, lastAt: "2026-12-18T11:58:00Z" })).toMatchObject({ go: false, why: "mid-conversation" });
    expect(decideFollowUp({ ...base, now: at("2026-12-18T23:30:00Z") })).toMatchObject({ go: false, why: "asleep", next: at("2026-12-19T08:00:00Z") });
  });
  it("is dropped when off, or when it is waiting on them", () => {
    expect(decideFollowUp({ ...base, off: true })).toEqual({ go: false, next: null, why: "off" });
    const ignored = ["2026-12-18T11:00:00Z", "2026-12-18T10:30:00Z", "2026-12-18T10:00:00Z"].map((one) => ({ at: one, kind: "follow_up" }));
    expect(decideFollowUp({ ...base, checkIns: ignored })).toMatchObject({ go: false, why: "waiting for them" });
  });
  it("never holds back food that is at the door", () => {
    const late = { ...base, event: true, urgent: true, off: true, now: at("2026-12-18T23:30:00Z"), lastAt: "2026-12-18T23:29:50Z" };
    expect(decideFollowUp(late)).toEqual({ go: true });
    expect(decideFollowUp({ ...late, oneChat: false })).toMatchObject({ go: false });
  });
  it("tells what happened whether or not the last ones were answered", () => {
    const ignored = ["2026-12-18T11:00:00Z", "2026-12-18T10:30:00Z", "2026-12-18T10:00:00Z", "2026-12-18T09:30:00Z"].map((one) => ({ at: one, kind: "event" }));
    expect(decideFollowUp({ ...base, checkIns: ignored, event: true })).toEqual({ go: true });
    const many = [...ignored, ...ignored];
    expect(decideFollowUp({ ...base, checkIns: many, event: true })).toMatchObject({ go: false, why: "enough today" });
    // Emails told and daily texts ignored never cost them a reminder it promised.
    expect(decideFollowUp({ ...base, checkIns: [...many, { at: "2026-12-18T09:10:00Z", kind: "morning" }] })).toEqual({ go: true });
  });
  it("reads a time on their clock", () => {
    expect(readLocalTime("2026-12-19 13:30", LAGOS)?.toISOString()).toBe("2026-12-19T12:30:00.000Z");
    expect(readLocalTime("tomorrow at 1", LAGOS)).toBeNull();
  });
  it("knows Tensor choosing to say nothing", () => {
    expect(isSkip("SKIP")).toBe(true);
    expect(isSkip(" [skip] ")).toBe(true);
    expect(isSkip("Skip lunch? I can order something light")).toBe(false);
  });
});

describe("the note for a follow-up or an event", () => {
  const known = { name: "Bola", returning: true, latest: null, tensorName: null };
  const now = at("2026-12-18T12:30:00Z");
  it("brings up what it meant to come back about, and may say nothing", () => {
    const note = dailyCheckInNote(known, now, LAGOS, { mode: "follow_up", explored: [], recent: [], about: { kind: "follow_up", text: "Ask how the pitch to Ada went.", setAt: "2026-12-17T10:00:00Z" } });
    expect(note).toContain("Ask how the pitch to Ada went.");
    expect(note).toContain("exactly SKIP");
  });
  it("tells what happened", () => {
    const note = dailyCheckInNote(known, now, LAGOS, { mode: "follow_up", explored: [], recent: [], about: { kind: "event", text: "A visitor left a comment on Shop." } });
    expect(note).toContain("something happened");
    expect(note).toContain("A visitor left a comment on Shop.");
  });
  it("shows how its last texts landed, and its open loops", () => {
    const note = dailyCheckInNote(known, now, LAGOS, {
      mode: "later",
      explored: [],
      recent: [{ at: "2026-12-17T08:00:00Z", text: "Want me to sort your inbox?", answeredInMinutes: null }, { at: "2026-12-16T08:00:00Z", text: "Lunch from Chowdeck?", answeredInMinutes: 12 }],
      openLoops: "- Fri 19 Dec, 13:30 (id x): prep for the call",
    });
    expect(note).toContain("(no reply): Want me to sort your inbox?");
    expect(note).toContain("(answered in 12 min): Lunch from Chowdeck?");
    expect(note).toContain("prep for the call");
  });
  it("the daily texts always go, and the second one is about the one thing", () => {
    expect(dailyCheckInNote(known, now, LAGOS, { mode: "morning", explored: [], recent: [] })).not.toContain("SKIP");
    const note = dailyCheckInNote(known, now, LAGOS, { mode: "learn", explored: [], recent: [], lesson: { what: "Make spreadsheets.", plan: false } });
    expect(note).toContain("Make spreadsheets.");
    expect(note).not.toContain("SKIP");
    expect(note).not.toContain("paid plan");
  });
  it("never says SKIP when they opened the chat themselves", () => {
    expect(dailyCheckInNote(known, now, LAGOS)).not.toContain("SKIP");
  });
});

describe("where they really are", () => {
  const said = [
    { role: "assistant", content: "Morning!", created_at: "2026-12-18T08:05:00Z" },
    { role: "user", content: "Interview at 2, I'm scared", created_at: "2026-12-18T08:10:00Z" },
    { role: "assistant", content: "You'll do well.", created_at: "2026-12-18T08:11:00Z" },
  ];
  it("says when each thing was said, on their clock", () => {
    expect(lastSaidLines(said, LAGOS, 2)).toBe("- Fri 18 Dec, 09:10, them: Interview at 2, I'm scared\n- Fri 18 Dec, 09:11, you: You'll do well.");
    const note = dailyCheckInNote({ name: "Ada", returning: true, latest: null, tensorName: null }, at("2026-12-18T17:00:00Z"), LAGOS, { mode: "later", explored: [], recent: [], lastSaid: lastSaidLines(said, LAGOS), elsewhere: "- a project" });
    expect(note).toContain("Interview at 2");
    expect(note).toContain("elsewhere");
  });
  it("looks up in memory what they talked about, never the note", () => {
    expect(recallFor(said, "how the interview went")).toBe("how the interview went\nInterview at 2, I'm scared");
  });
});

describe("beaten to it", () => {
  it("reacts once, then keeps what it was going to say for when they ask", () => {
    const first = beatenNote({ at: "2026-12-18T14:00:00Z", draft: "Back from the meeting? Want me to send Ada the deck?" }, false);
    expect(first).toContain("in the middle of texting them first");
    expect(first).toContain("Want me to send Ada the deck?");
    expect(first).toContain("If they ask what you were going to say, tell them");
    const later = beatenNote({ at: "2026-12-18T14:00:00Z", draft: "Back from the meeting?" }, true);
    expect(later).not.toContain("React to that");
    expect(later).toContain("If they ask what you were going to say");
  });
  it("is honest when nothing was written yet", () => {
    expect(beatenNote({ at: "2026-12-18T14:00:00Z", draft: "" }, false)).toContain("had not written it yet");
  });
});
