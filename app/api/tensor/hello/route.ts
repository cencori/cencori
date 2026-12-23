import { NextResponse } from "next/server";
import { tensorHello } from "@/lib/tensor-hello";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Tensor's answer to "What can you do?", for tensorade.app's homepage. Open to anyone and takes
// nothing from them: it is the day's one answer (lib/tensor-hello.ts).
export async function GET() {
  const hello = await tensorHello();
  if (!hello) return NextResponse.json({ error: "Tensor could not answer just now." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(hello, { headers: { "Cache-Control": "public, max-age=300" } });
}
