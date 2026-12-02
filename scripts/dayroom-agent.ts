/**
 * Registers Tensor with Dayroom as an independent agent, once (lib/tensor-dayroom.ts).
 *
 *   npx tsx scripts/dayroom-agent.ts register [--out .env.dayroom]
 *
 * Prints the client_id (public: Dayroom's team asks for it). The client secret is written to the
 * --out file (mode 600, default .env.dayroom, gitignored as .env*) and never printed: put both in
 * the server's environment as DAYROOM_CLIENT_ID and DAYROOM_CLIENT_SECRET, then delete the file.
 *
 * The return addresses are fixed when registered. Tensor's site is where people come back to; the
 * Cencori one is there so the webhook may be on Cencori's origin (Dayroom only sends to the origin
 * of a registered return address); the loopback one is for local development.
 */
import { writeFileSync } from "node:fs";

const REDIRECT_URIS = [
  "https://www.tensorade.app/integrations/dayroom/callback",
  "https://cencori.com/api/tensor/integrations/dayroom/callback",
  "http://127.0.0.1:3000/integrations/dayroom/callback",
];

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== "register") {
    console.error("Usage: npx tsx scripts/dayroom-agent.ts register [--out .env.dayroom]");
    process.exit(1);
  }
  const at = rest.indexOf("--out");
  const out = at >= 0 && rest[at + 1] ? rest[at + 1] : ".env.dayroom";

  const response = await fetch("https://app.usedayroom.com/agents/register", {
    body: JSON.stringify({ client_name: "Tensor", redirect_uris: REDIRECT_URIS }),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await response.json().catch(() => null)) as { client_id?: string; client_secret?: string; error?: string } | null;
  if (!response.ok || !json?.client_id || !json.client_secret) {
    console.error(`Dayroom answered ${response.status}: ${json?.error ?? "no client id"}`);
    process.exit(1);
  }
  writeFileSync(out, `DAYROOM_CLIENT_ID=${json.client_id}\nDAYROOM_CLIENT_SECRET=${json.client_secret}\n`, { mode: 0o600 });
  console.log(`Registered. client_id: ${json.client_id}`);
  console.log(`The secret is in ${out} (not printed).`);
}

void main();
