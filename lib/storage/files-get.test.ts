import http from "node:http";
import type { AddressInfo } from "node:net";
import { createDedupeFetch } from "next/dist/server/lib/dedupe-fetch";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/flags", () => ({ isBetterAuthEnabled: () => true }));

/** Storage, as far as reading goes: one file, its words, and one read that fails once. */
let broken = 1;
let refused = 2;
const puts: { path: string; body: string }[] = [];
const server = http.createServer((request, response) => {
  const path = decodeURIComponent(request.url ?? "");
  if (request.method === "PUT") {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      puts.push({ path, body: Buffer.concat(chunks).toString() });
      if (path.endsWith("wrong-key.csv")) return void response.writeHead(403).end("<Code>InvalidAccessKeyId</Code>");
      if (path.endsWith("ledger.csv") && refused-- > 0) return void response.writeHead(401).end("<Code>NobusFosRequestFailed</Code>");
      response.writeHead(200).end();
    });
    return;
  }
  if (path.endsWith("flaky.txt") && broken-- > 0) return void response.writeHead(503).end("busy");
  if (path.endsWith("missing.xlsx")) return void response.writeHead(404).end();
  response.writeHead(200, { "content-type": path.endsWith(".txt") ? "text/plain" : "application/xlsx" });
  // In two parts, as a file comes over a network.
  response.write(Buffer.alloc(9_000, "a"));
  setTimeout(() => response.end("b"), 20);
});
const own = globalThis.fetch;

beforeAll(async () => {
  await new Promise<void>((ready) => server.listen(0, ready));
  vi.stubEnv("FILES_S3_ENDPOINT", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  for (const name of ["FILES_S3_BUCKET", "FILES_S3_ACCESS_KEY_ID", "FILES_S3_SECRET_ACCESS_KEY"]) vi.stubEnv(name, "test");
  // As Next has it on the server.
  globalThis.fetch = createDedupeFetch(own) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = own;
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
});

describe("reading a stored file under Next's fetch", () => {
  it("lets go of a file it does not read, at once", async () => {
    const { getFile } = await import("@/lib/storage/files");
    const file = await getFile("tensor-files", "a.xlsx");
    const gone = await Promise.race([file!.body!.cancel().then(() => "gone"), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 1_000))]);
    expect(gone).toBe("gone");
  });

  it("reads the files sent with a message", async () => {
    const { readChatFiles } = await import("@/lib/tensor-chat-files");
    const files = await readChatFiles("c1", [{ key: "chats/c1/x/Sales.xlsx", name: "Sales.xlsx" }]);
    expect(files.map((file) => [file.name, file.text?.length])).toEqual([["Sales.xlsx", 9_001]]);
  });

  it("tries once more when storage is busy, and says when there is no such file", async () => {
    const { getFile } = await import("@/lib/storage/files");
    expect(await (await getFile("tensor-files", "flaky.txt"))!.text()).toHaveLength(9_001);
    expect(await getFile("tensor-files", "missing.xlsx")).toBeNull();
  });
});

describe("keeping a file while storage refuses for a moment", () => {
  it("tries again until it is taken, with all of the file each time", async () => {
    const { putFile } = await import("@/lib/storage/files");
    expect(await putFile("tensor-files", "ledger.csv", new TextEncoder().encode("a,1"), "text/csv")).toEqual({ error: null });
    expect(puts.filter((one) => one.path.endsWith("ledger.csv")).map((one) => one.body)).toEqual(["a,1", "a,1", "a,1"]);
  });

  it("does not keep on when the refusal is a real one", async () => {
    const { putFile } = await import("@/lib/storage/files");
    expect((await putFile("tensor-files", "wrong-key.csv", new Uint8Array([1]), "text/csv")).error).toContain("403 InvalidAccessKeyId");
    expect(puts.filter((one) => one.path.endsWith("wrong-key.csv"))).toHaveLength(1);
  });
});
