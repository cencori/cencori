import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { rowsWith, zohoMails } = await import("@/lib/tensor-mail-polls");

const email = (id: string, at: number) => ({ messageId: id, threadId: "t", fromAddress: "ada@client.co", sender: "Ada", toAddress: "&lt;me@x.co&gt;", subject: "Contract", summary: "Can you sign &amp; return?", receivedTime: String(at) });

describe("Zoho's emails", () => {
  const list = [email("2", 1_766_500_000_000), email("1", 1_766_400_000_000)];

  it("are read however the answer is wrapped, oldest first", () => {
    for (const data of [list, { data: list }, { data: { status: { code: 200 }, data: list } }, { data: JSON.stringify({ data: list }) }]) {
      expect(zohoMails(data, "ca_1").map((mail) => mail.id)).toEqual(["1", "2"]);
    }
    expect(zohoMails({ data: list }, "ca_1")[0]).toMatchObject({ accountId: "ca_1", from: "Ada <ada@client.co>", to: "<me@x.co>", subject: "Contract", text: "Can you sign & return?", at: new Date(1_766_400_000_000).toISOString() });
  });

  it("are none when there is nothing to read", () => {
    expect(zohoMails({ data: [] }, "ca_1")).toEqual([]);
    expect(zohoMails("no", "ca_1")).toEqual([]);
    expect(zohoMails([{ messageId: "1", receivedTime: "soon" }], "ca_1")).toEqual([]);
    expect(rowsWith({ data: { data: [{ accountId: "9" }] } }, "accountId")).toEqual([{ accountId: "9" }]);
  });
});
