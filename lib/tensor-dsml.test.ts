import { describe, expect, it } from "vitest";
import { dsmlCalls, dsmlMaybe, dsmlStart } from "@/lib/tensor-dsml";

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
