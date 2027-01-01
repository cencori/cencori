import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), runDocsTool: vi.fn() }));
vi.mock("openai", () => ({ default: class { chat = { completions: { create: mocks.create } }; } }));
vi.mock("@/lib/auth/get-auth-user", () => ({ getAuthUser: vi.fn(async () => ({ data: { user: null }, error: null })) }));
vi.mock("@/lib/supabaseServer", () => ({ createServerClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/public-ai-guard", () => ({ limitPublicAi: vi.fn(async () => null) }));
vi.mock("@/lib/copilot/docs", async (original) => ({ ...(await original<object>()), runDocsTool: mocks.runDocsTool }));

process.env.CENCORI_COPILOT_API_KEY = "test";
import { POST } from "@/app/api/agent/route";

const MARKUP = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="search_docs">\n<｜｜DSML｜｜ parameter name="query" string="true">budgets</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
const pieces = (text: string) => text.match(/[\s\S]{1,5}/g) ?? [];
/** One reply per call to the model: words, or `true` for a proper tool call. */
function model(...replies: (string | true)[]) {
    mocks.create.mockImplementation(async () => {
        const reply = replies.length > 1 ? replies.shift()! : replies[0]!;
        return (async function* () {
            if (reply === true) yield { choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "search_docs", arguments: '{"query":"x"}' } }] } }] };
            else for (const content of pieces(reply)) yield { choices: [{ delta: { content } }] };
        })();
    });
}
/** What the panel ends up showing, and everything it was sent. */
async function ask(messages: { role: string; content: string }[] = [{ role: "user", content: "How do project budgets work in detail?" }]) {
    const response = await POST(new NextRequest("http://localhost/api/agent", { method: "POST", body: JSON.stringify({ surface: "docs", messages }) }));
    const raw = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${raw}`);
    let shown = "";
    for (const line of raw.split("\n")) {
        if (!line.startsWith("data: {")) continue;
        const payload = JSON.parse(line.slice(6)) as { content?: string; discard?: boolean };
        if (payload.discard) shown = "";
        shown += payload.content ?? "";
    }
    return { raw, shown };
}

describe("Copilot when the model writes its tool calls as text", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.runDocsTool.mockResolvedValue({ results: [] });
    });

    it("runs the call it meant and shows only the answer", async () => {
        model(MARKUP, "Budgets cap spend.");
        const { raw, shown } = await ask();
        expect(mocks.runDocsTool).toHaveBeenCalledWith("search_docs", { query: "budgets" });
        expect(shown).toBe("Budgets cap spend.");
        expect(raw).not.toContain("DSML");
    });

    it("asks for words when it happens after the last lookup, as it did on 1 January 2027", async () => {
        model(true, true, true, true, true, MARKUP, "Here is what I found.");
        const { raw, shown } = await ask();
        expect(shown).toBe("Here is what I found.");
        expect(raw).not.toContain("DSML");
        expect(mocks.create).toHaveBeenCalledTimes(7);
        expect(mocks.runDocsTool).toHaveBeenCalledTimes(5);
    });

    it("gives up in plain words, and stops, when it never answers", async () => {
        model(true, true, true, true, true, MARKUP);
        const { raw, shown } = await ask();
        expect(shown).toContain("couldn't finish looking that up");
        expect(raw).not.toContain("DSML");
        expect(mocks.create).toHaveBeenCalledTimes(7);
    });

    it("doesn't show the model an old reply that was markup", async () => {
        model("Sure.");
        await ask([{ role: "user", content: "What changed in this project?" }, { role: "assistant", content: MARKUP }, { role: "user", content: "How do project budgets work in detail?" }]);
        expect(JSON.stringify(mocks.create.mock.calls[0]![0].messages)).not.toContain("DSML");
    });
});
