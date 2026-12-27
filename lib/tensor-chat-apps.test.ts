import { describe, expect, it } from "vitest";
import type { ServedConnection } from "@/lib/connectors/mcp-endpoint";
import { compactResult, describeApps, foundIds, findConnection, findTool, resultText, MAX_RESULT_CHARS } from "@/lib/tensor-chat-apps";

const op = (name: string, method: "GET" | "POST" | "DELETE", important = false) => ({
  name,
  method,
  path: "",
  description: `${name} does it`,
  pathParams: [],
  parameters: { type: "object", properties: { to: { type: "string" } } },
  managed: { tool: name.toUpperCase(), important },
});

const gmail = {
  id: "c1",
  slug: "gmail",
  name: "Gmail",
  owner: {} as never,
  state: { toolkit: "gmail", account_id: "a1" } as never,
  version: null,
  operations: [op("gmail_send_email", "POST", true), op("gmail_fetch_emails", "GET", true), op("gmail_delete_message", "DELETE")],
} as ServedConnection;
const calendar = { ...gmail, id: "c2", slug: "googlecalendar", name: "Google Calendar", state: { toolkit: "googlecalendar" } as never, operations: [op("googlecalendar_create_event", "POST", true)] } as ServedConnection;

describe("connected apps in a conversation", () => {
  it("finds an app by its name or slug, however it is written", () => {
    expect(findConnection([gmail, calendar], "google calendar")?.id).toBe("c2");
    expect(findConnection([gmail, calendar], "GoogleCalendar")?.id).toBe("c2");
    expect(findConnection([gmail, calendar], "gmail")?.id).toBe("c1");
    expect(findConnection([gmail, calendar], "Slack")).toBeNull();
  });

  it("finds an action with or without the app's prefix", () => {
    expect(findTool(gmail, "send_email")?.operation.name).toBe("gmail_send_email");
    expect(findTool(gmail, "GMAIL_SEND_EMAIL")?.operation.name).toBe("gmail_send_email");
    expect(findTool(gmail, "fly")).toBeNull();
  });

  it("lists the apps, then an app's actions with what each does to the world, then what one takes", () => {
    const all = describeApps([gmail, calendar]) as { apps: Array<{ app: string; most_used: string[] }> };
    expect(all.apps.map((one) => one.app)).toEqual(["Gmail", "Google Calendar"]);
    expect(all.apps[0]!.most_used).toEqual(["gmail_send_email", "gmail_fetch_emails"]);
    const actions = describeApps([gmail], "Gmail") as { actions: Array<{ action: string; kind: string }> };
    expect(actions.actions.map((one) => one.kind)).toEqual(["acts", "reads", "removes"]);
    const one = describeApps([gmail], "Gmail", "send_email") as { input: unknown; kind: string };
    expect(one.kind).toBe("acts");
    expect(one.input).toEqual({ type: "object", properties: { to: { type: "string" } } });
  });

  it("says how to connect an app that is not", () => {
    expect(describeApps([gmail], "Slack")).toMatchObject({ error: expect.stringContaining("connect_app") });
    expect(describeApps([])).toMatchObject({ apps: [] });
  });

  it("never passes their connected apps off as all there are", () => {
    for (const answer of [describeApps([gmail]), describeApps([gmail], "X")]) expect(JSON.stringify(answer)).toContain("not all they could");
  });
  it("says an app signed them out, not that it was never connected", () => {
    const asked = describeApps([gmail], "chowdeck", undefined, ["Chowdeck"]) as { error: string };
    expect(asked.error).toContain("Chowdeck was connected, but it has signed them out");
    expect(asked.error).toContain("connect_app");
    expect(describeApps([gmail], "", undefined, ["Chowdeck"])).toMatchObject({ signed_out: [{ app: "Chowdeck" }] });
    expect(describeApps([gmail])).not.toHaveProperty("signed_out");
  });

  it("makes an inbox compact: HTML as text, long bodies trimmed, attachments out, every email kept", () => {
    const email = (n: number) => ({ from: `p${n}@x.com`, subject: `Hello ${n}`, body: `<html><body><p>Hi&nbsp;there ${n}</p>${"<div>more</div>".repeat(400)}</body></html>`, attachment: "QUJD".repeat(200) });
    const out = compactResult({ messages: Array.from({ length: 25 }, (_, n) => email(n)) }) as { messages: Array<{ subject: string; body: string; attachment: string }> };
    expect(out.messages).toHaveLength(25);
    expect(out.messages[3]!.body.startsWith("Hi there 3 more more")).toBe(true);
    expect(out.messages[3]!.body.length).toBeLessThan(1600);
    expect(out.messages[3]!.attachment).toBe("[binary data, left out]");
    expect(resultText({ messages: Array.from({ length: 25 }, (_, n) => email(n)) })).toContain("Hello 24");
  });

  it("keeps fifty of a long list and counts the rest", () => {
    const out = compactResult(Array.from({ length: 60 }, (_, n) => n)) as unknown[];
    expect(out).toHaveLength(51);
    expect(out.at(-1)).toBe("… and 10 more");
  });

  it("cuts a long answer short and says so", () => {
    expect(resultText(Array.from({ length: 50 }, () => "y ".repeat(800)))).toContain("cut");
    expect(resultText({ a: 1 })).toBe('{"a":1}');
  });

  it("keeps the IDs an app answered with, each with what it is", () => {
    const answer = {
      data: [
        { messageId: "1765", folderId: "22", subject: "Big Tech This Week: you are on", fromAddress: "ngozi@bigtech.ng", summary: "x".repeat(300) },
        { messageId: "1766", folderId: "22", subject: "Jotform reminder" },
      ],
      accountId: "3578310000000008002",
    };
    expect(foundIds(answer)).toEqual([
      { label: null, ids: { accountId: "3578310000000008002" } },
      { label: "Big Tech This Week: you are on", ids: { messageId: "1765", folderId: "22" } },
      { label: "Jotform reminder", ids: { messageId: "1766", folderId: "22" } },
    ]);
  });

  it("leaves out text that is not an ID, and keeps at most fifteen", () => {
    expect(foundIds({ id: "has spaces in it", name: "n" })).toEqual([]);
    expect(foundIds(Array.from({ length: 40 }, (_, n) => ({ id: `m${n}` })))).toHaveLength(15);
  });
});
