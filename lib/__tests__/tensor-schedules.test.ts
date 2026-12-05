import { describe, expect, it } from "vitest";
import { answerHtml, describeWhen, nextRunAt, projectScheduledPrompt, readScheduleInput, type ScheduleRow } from "@/lib/tensor-schedules";
import { signScheduleToken, verifyScheduleToken } from "@/lib/tensor-cloud";

const lagos = { days: null, day_of_month: null, on_date: null, time_zone: "Africa/Lagos" };

describe("nextRunAt", () => {
  it("is later today when today's time is still to come", () => {
    // 06:00 in Lagos (UTC+1) is 05:00 UTC.
    const next = nextRunAt({ ...lagos, repeat: "daily", at_time: "08:00" }, new Date("2026-12-04T05:00:00Z"));
    expect(next?.toISOString()).toBe("2026-12-04T07:00:00.000Z");
  });

  it("is tomorrow once today's time has passed, and never the same moment again", () => {
    const at = new Date("2026-12-04T07:00:00Z");
    expect(nextRunAt({ ...lagos, repeat: "daily", at_time: "08:00" }, at)?.toISOString()).toBe("2026-12-05T07:00:00.000Z");
  });

  it("skips the weekend on weekdays", () => {
    // Friday 5 Dec 2026, after 08:00 Lagos: next is Monday 8 Dec.
    const next = nextRunAt({ ...lagos, repeat: "weekdays", at_time: "08:00" }, new Date("2026-12-05T09:00:00Z"));
    expect(next?.toISOString()).toBe("2026-12-07T07:00:00.000Z");
  });

  it("runs weekly on the days given", () => {
    // Thursday 3 Dec 2026, noon: Mondays and Thursdays at 18:30 is this evening.
    const next = nextRunAt({ ...lagos, repeat: "weekly", days: [1, 4], at_time: "18:30" }, new Date("2026-12-03T11:00:00Z"));
    expect(next?.toISOString()).toBe("2026-12-03T17:30:00.000Z");
  });

  it("uses a short month's last day for the 31st", () => {
    const next = nextRunAt({ ...lagos, repeat: "monthly", day_of_month: 31, at_time: "09:00" }, new Date("2027-02-01T00:00:00Z"));
    expect(next?.toISOString()).toBe("2027-02-28T08:00:00.000Z");
  });

  it("keeps the person's clock across daylight saving", () => {
    const london = { ...lagos, time_zone: "Europe/London", repeat: "daily" as const, at_time: "08:00" };
    // Before the clocks go forward on 28 Mar 2027 it is 08:00 UTC; after, 07:00 UTC.
    expect(nextRunAt(london, new Date("2027-03-27T09:00:00Z"))?.toISOString()).toBe("2027-03-28T07:00:00.000Z");
  });

  it("is null for a one-off that has passed", () => {
    expect(nextRunAt({ ...lagos, repeat: "once", on_date: "2026-12-01", at_time: "08:00" }, new Date("2026-12-04T00:00:00Z"))).toBeNull();
  });
});

describe("readScheduleInput", () => {
  const now = new Date("2026-12-04T05:00:00Z");

  it("reads a weekly schedule's days by name", () => {
    const read = readScheduleInput({ title: "Gym", task: "Remind me", repeat: "weekly", time: "7:30", days: "Monday, thu" }, "Africa/Lagos", now);
    expect(read).toMatchObject({ repeat: "weekly", at_time: "07:30", days: [1, 4], time_zone: "Africa/Lagos" });
  });

  it("refuses a time that is not on the 24-hour clock", () => {
    expect(readScheduleInput({ title: "A", task: "B", repeat: "daily", time: "8am" }, "Africa/Lagos", now)).toHaveProperty("error");
  });

  it("refuses a one-off in the past", () => {
    expect(readScheduleInput({ title: "A", task: "B", repeat: "once", time: "08:00", date: "2026-12-01" }, "Africa/Lagos", now)).toHaveProperty("error");
  });

  it("falls back to Lagos for a zone it does not know", () => {
    const read = readScheduleInput({ title: "A", task: "B", repeat: "daily", time: "08:00" }, "Mars/Olympus", now);
    expect(read).toMatchObject({ time_zone: "Africa/Lagos" });
  });
});

describe("describeWhen", () => {
  it("says it as a person would", () => {
    expect(describeWhen({ ...lagos, repeat: "weekly", days: [1, 4], at_time: "18:30" })).toBe("on Mondays and Thursdays at 18:30");
    expect(describeWhen({ ...lagos, repeat: "monthly", day_of_month: 22, at_time: "09:00" })).toBe("on the 22nd of each month at 09:00");
    expect(describeWhen({ ...lagos, repeat: "once", on_date: "2026-12-24", at_time: "15:00" })).toBe("once, on 24 Dec 2026 at 15:00");
  });
});

describe("answerHtml", () => {
  it("keeps paragraphs, lists, bold and links, and escapes the rest", () => {
    const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const html = answerHtml("## Today\n**₦480k** in\n\n- one <b>\n- [two](https://example.com)", escape);
    expect(html[0]).toBe("<strong style=\"color:#111;\">Today</strong><br><strong>₦480k</strong> in");
    expect(html[1]).toBe('&bull; one &lt;b&gt;<br>&bull; <a href="https://example.com" style="color:#111;">two</a>');
  });
});

describe("schedule tokens", () => {
  const claims = { userId: "u1", scheduleId: "s1", chatId: "c1" };
  const now = 1_800_000_000;

  it("say who, which schedule and which chat, for a few minutes", () => {
    const token = signScheduleToken(claims, "secret", now);
    expect(verifyScheduleToken(`Bearer ${token}`, "secret", now + 60)).toEqual(claims);
    expect(verifyScheduleToken(`Bearer ${token}`, "secret", now + 21 * 60)).toBeNull();
  });

  it("are refused when signed with another secret or changed", () => {
    const token = signScheduleToken(claims, "secret", now);
    expect(verifyScheduleToken(`Bearer ${token}`, "other", now)).toBeNull();
    expect(verifyScheduleToken(`Bearer ${token.slice(0, -2)}xx`, "secret", now)).toBeNull();
    expect(verifyScheduleToken(`Bearer tct_${token.slice(4)}`, "secret", now)).toBeNull();
  });
});

describe("projectScheduledPrompt", () => {
  it("begins as Tensor's notes do, so a project's chat draws no message from the person, and names the schedule", () => {
    const row = { ...lagos, title: "Morning report", task: "Summarise yesterday's orders.", repeat: "daily", at_time: "08:00", email: true } as ScheduleRow;
    const prompt = projectScheduledPrompt(row, new Date("2026-12-05T07:00:00Z"));
    // The web (task-item.tsx) hides a message starting "[Tensor: " and reads the title from here.
    expect(prompt.startsWith('[Tensor: scheduled task "Morning report"')).toBe(true);
    expect(prompt).toContain("Summarise yesterday's orders.");
  });
});
