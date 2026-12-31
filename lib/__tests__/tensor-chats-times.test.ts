import { describe, expect, it } from "vitest";
import { asksUsage, plainChatInstructions, stripActionNote, withTimeNotes } from "@/lib/tensor-chats";
import { localTime } from "@/lib/tensor-schedules";

const zone = "Africa/Lagos";
const dated = (messages: { role: string; content: string; created_at: string }[]) => withTimeNotes(messages, (at) => localTime(at, zone), (at) => at.toLocaleDateString("en-CA", { timeZone: zone }));
const said = (role: string, content: string, created_at: string) => ({ role, content, created_at });

describe("when things were said", () => {
  it("dates an alert Tensor sent on its own, so yesterday's is not taken for today's", () => {
    const read = dated([
      said("user", "Morning", "2026-12-29T08:00:00Z"),
      said("assistant", "Morning! Ready?", "2026-12-29T08:00:10Z"),
      said("assistant", "Debit alert on Zenith via OPay", "2026-12-29T17:04:00Z"),
      said("user", "Recheck", "2026-12-30T15:51:00Z"),
      said("assistant", "12% now", "2026-12-30T15:52:00Z"),
      said("user", "ok", "2026-12-30T15:53:00Z"),
    ]);
    expect(read[0]!.content).toContain("they wrote this Tue 29 Dec, 09:00");
    expect(read[3]!.content).toContain("they wrote this Wed 30 Dec, 16:51");
    expect(read[3]!.content).toMatch(/texted on your own: "Debit alert on Zenith via OPay" on Tue 29 Dec, 18:04/);
    // Its own words are never marked, a quick reply needs no date, and an answer is not a text of its own.
    expect(read.filter((one) => one.role === "assistant").every((one) => !one.content.includes("note"))).toBe(true);
    expect(read[5]!.content).toBe("ok");
    expect(read[3]!.content).not.toContain("Ready?");
  });

  it("goes by the day where they are, past midnight there", () => {
    const read = dated([said("user", "a", "2026-12-30T22:50:00Z"), said("user", "b", "2026-12-30T23:05:00Z")]);
    expect(read[1]!.content).toContain("Thu 31 Dec, 00:05");
    expect(plainChatInstructions([], new Date("2026-12-30T23:05:00Z"), "", undefined, [], false, null, false, zone)).toContain("Today is 2026-12-31.");
  });

  it("leaves a note of its own alone, and its notes never reach them", () => {
    expect(dated([said("user", "[Tensor's note: morning]", "")])[0]!.content).toBe("[Tensor's note: morning]");
    expect(stripActionNote("[Tensor's note: they wrote this Tue 29 Dec, 09:00.] Hi")).toBe("Hi");
  });
});

describe("asking about usage", () => {
  it("is heard, asked outright or as a recheck of a figure", () => {
    for (const ask of ["how much of my usage is left?", "What's my usage", "check my allowance", "How much allowance do I have", "show my plan usage"]) expect(asksUsage(ask, null)).toBe(true);
    expect(asksUsage("> Max plan, 60% used, resets 28 Dec\n\nRecheck", null)).toBe(true);
    expect(asksUsage("check again", "Max plan, 60% used")).toBe(true);
  });
  it("is not anything else", () => {
    for (const not of ["Recheck", "check again", "how do I reduce water usage at home", "write about electricity usage in Lagos", "the usage docs need work"]) expect(asksUsage(not, "The site is up")).toBe(false);
    expect(asksUsage("> The site is down\n\nRecheck", "60% used")).toBe(false);
  });
});
