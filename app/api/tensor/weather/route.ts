import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { weatherAt } from "@/lib/tensor-weather";

export const dynamic = "force-dynamic";

/** The weather over a city, for the phone's Home: { lat, lon } in, { celsius, sky } out. Nothing is kept of who asked. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return NextResponse.json({ error: "Your Cencori session is invalid." }, { status: 401, headers: noStoreHeaders() });
  const { lat, lon } = ((await request.json().catch(() => null)) ?? {}) as { lat?: unknown; lon?: unknown };
  if (typeof lat !== "number" || typeof lon !== "number" || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
    return NextResponse.json({ error: "That is not a place." }, { status: 400, headers: noStoreHeaders() });
  }
  const weather = await weatherAt(lat, lon);
  if (!weather) return NextResponse.json({ error: "The weather could not be read just now." }, { status: 503, headers: noStoreHeaders() });
  return NextResponse.json(weather, { headers: noStoreHeaders() });
}
