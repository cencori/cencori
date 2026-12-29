import { describe, expect, it } from "vitest";
import { dsmlCalls, dsmlMaybe, dsmlStart, withoutBareReaction } from "@/lib/tensor-dsml";

const LEAKED = `Let me have a look.<｜DSML｜function_calls>
<｜DSML｜invoke name="use_app">
<｜DSML｜parameter name="app" string="true">Zoho Mail</｜DSML｜parameter>
<｜DSML｜parameter name="action" string="true">zoho_mail_messages_list_emails</｜DSML｜parameter>
<｜DSML｜parameter name="input" string="false">{"accountId": "3578310000000008002", "limit": 25}</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜function_calls>`;

describe("tool calls written as DeepSeek markup", () => {
  it("finds where the markup starts", () => {
    expect(LEAKED.slice(0, dsmlStart(LEAKED))).toBe("Let me have a look.");
    expect(dsmlStart("< ｜ ｜ DSML ｜ ｜ calls>")).toBe(0);
    expect(dsmlStart("<|DSML|invoke")).toBe(0);
    expect(dsmlStart("plain words <b>")).toBe(-1);
  });

  it("holds back a piece that could be the start of it", () => {
    expect(dsmlMaybe("Looking<")).toBe(1);
    expect(dsmlMaybe("Looking<｜DS")).toBe(4);
    expect(dsmlMaybe("a < b and more words after")).toBe(0);
    expect(dsmlMaybe("x <div")).toBe(0);
  });

  it("reads the calls back, strings as strings and the rest as JSON", () => {
    const [call] = dsmlCalls(LEAKED);
    expect(call!.function.name).toBe("use_app");
    expect(JSON.parse(call!.function.arguments)).toEqual({
      app: "Zoho Mail",
      action: "zoho_mail_messages_list_emails",
      input: { accountId: "3578310000000008002", limit: 25 },
    });
  });

  it("reads nothing from markup cut off before a call closes", () => {
    expect(dsmlCalls(LEAKED.slice(0, 120))).toEqual([]);
  });

  it("reads plain bars too, and several calls", () => {
    const two = '<|DSML|invoke name="web_search"><|DSML|parameter name="query" string="true">lagos weather</|DSML|parameter></|DSML|invoke><|DSML|invoke name="check_usage"></|DSML|invoke>';
    expect(dsmlCalls(two).map((call) => call.function.name)).toEqual(["web_search", "check_usage"]);
  });
});

describe("the plain form of the same markup", () => {
  const bare = 'You\'ve got your logo.\n\n<parameter name="emoji">🔥';

  it("is caught however little of it there is, and never shown a piece at a time", () => {
    expect(bare.slice(0, dsmlStart(bare)).trim()).toBe("You've got your logo.");
    for (const opener of ['<antml:parameter name=', '<parameter name=', '<invoke name=', "<function_calls>"]) {
      expect(dsmlStart(opener)).toBe(0);
      for (let at = 1; at < opener.length; at += 1) expect(dsmlMaybe(`Hi ${opener.slice(0, at)}`)).toBe(at);
    }
    expect(dsmlMaybe("Hi <parameters")).toBe(0);
  });

  it("is the reaction it meant when only the emoji is left", () => {
    const read = (text: string) => dsmlCalls(text).map((call) => [call.function.name, JSON.parse(call.function.arguments)]);
    expect(read('<parameter name="emoji">🔥')).toEqual([["react", { emoji: "🔥" }]]);
    expect(read('<parameter name="emoji">🔥</parameter>\n</invoke>\n</function_calls>')).toEqual([["react", { emoji: "🔥" }]]);
    expect(read('<parameter name="query">lagos')).toEqual([]);
    expect(read('<invoke name="react"><parameter name="emoji">🔥')).toEqual([]);
  });

  it("is read whole, strings as strings and the rest as JSON", () => {
    const [call] = dsmlCalls('<function_calls><invoke name="use_app"><parameter name="app">Zoho Mail</parameter><parameter name="input">{"limit": 25}</parameter></invoke></function_calls>');
    expect(call!.function.name).toBe("use_app");
    expect(JSON.parse(call!.function.arguments)).toEqual({ app: "Zoho Mail", input: { limit: 25 } });
  });

  it("is left alone in code, where they asked to see it", () => {
    expect(dsmlStart('Use `<parameter name="x">` here')).toBe(-1);
    expect(dsmlStart('<parameter name="x">', "Here it is:\n```xml\n")).toBe(-1);
    expect(dsmlStart('<parameter name="x">', "```xml\n<a/>\n```\n")).toBe(0);
    expect(withoutBareReaction('```xml\n<parameter name="emoji">🔥')).toEqual({ text: '```xml\n<parameter name="emoji">🔥', emoji: null });
  });

  it("is taken out of an answer kept with it", () => {
    expect(withoutBareReaction(bare)).toEqual({ text: "You've got your logo.", emoji: "🔥" });
    expect(withoutBareReaction("Plain")).toEqual({ text: "Plain", emoji: null });
  });
});
