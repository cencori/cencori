import "server-only";

/**
 * The weather over a city, for the phone's Home (its sky, and "29° Partly cloudy"). From MET Norway
 * (api.met.no): the whole world, free to use with credit (CC BY 4.0, given in the app). Their rules
 * are kept here: asked by this server only, named, places rounded, and no place asked for again
 * while what it last said still stands (three hours, or longer where they say so). A forecast
 * covers the hours ahead, so it stays right in between.
 */

export type Sky = "clear" | "partly" | "cloudy" | "fog" | "rain" | "storm" | "snow";
export type Weather = { celsius: number; sky: Sky };

type Hour = {
  time: string;
  data: { instant?: { details?: { air_temperature?: number } }; next_1_hours?: { summary?: { symbol_code?: string } }; next_6_hours?: { summary?: { symbol_code?: string } } };
};

const KEPT_MS = 3 * 60 * 60_000;
/** Cities kept at once: every time zone's, with room for more. */
const MOST = 2_000;
const kept = new Map<string, { hours: Hour[]; until: number }>();
const asking = new Map<string, Promise<Hour[] | null>>();

/** What their symbol means for the sky ("lightrainshowers_day" is rain). */
export function skyOf(symbol: string): Sky {
  if (symbol.includes("thunder")) return "storm";
  if (symbol.includes("snow") || symbol.includes("sleet")) return "snow";
  if (symbol.includes("rain")) return "rain";
  if (symbol.startsWith("fog")) return "fog";
  if (symbol.startsWith("cloudy")) return "cloudy";
  if (symbol.startsWith("partlycloudy")) return "partly";
  return "clear";
}

async function ask(key: string, lat: number, lon: number): Promise<Hour[] | null> {
  const response = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`, {
    headers: { "User-Agent": "Tensor/1.0 https://tensorade.app", Accept: "application/json" },
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });
  if (!response.ok) {
    console.warn("[Tensor Weather] Not given", response.status);
    return null;
  }
  const hours = ((await response.json()) as { properties?: { timeseries?: Hour[] } }).properties?.timeseries;
  if (!hours?.length) return null;
  const theirs = Date.parse(response.headers.get("expires") ?? "") || 0;
  if (kept.size >= MOST) kept.delete(kept.keys().next().value!);
  kept.set(key, { hours: hours.slice(0, 48), until: Math.max(theirs, Date.now() + KEPT_MS) });
  return hours;
}

/** The weather now, or null when it cannot be had. */
export async function weatherAt(lat: number, lon: number, now = Date.now()): Promise<Weather | null> {
  // To about 10 km: a city, never somebody's street.
  const [y, x] = [Math.round(lat * 10) / 10, Math.round(lon * 10) / 10];
  const key = `${y},${x}`;
  const last = kept.get(key);
  let hours = last && last.until > now ? last.hours : null;
  if (!hours) {
    // Many asking for one city at once are one question.
    const already = asking.get(key) ?? ask(key, y, x).catch((error: unknown) => (console.warn("[Tensor Weather] Asking failed", error instanceof Error ? error.message : "unknown"), null));
    asking.set(key, already);
    hours = (await already.finally(() => asking.delete(key))) ?? last?.hours ?? null;
  }
  // The hour that has begun last.
  const hour = hours?.findLast((one) => Date.parse(one.time) <= now) ?? hours?.[0];
  // Nothing said for this hour (what was kept is too old): no weather rather than a wrong one.
  if (!hour || Math.abs(now - Date.parse(hour.time)) > 2 * 60 * 60_000) return null;
  const celsius = hour.data.instant?.details?.air_temperature;
  const symbol = hour.data.next_1_hours?.summary?.symbol_code ?? hour.data.next_6_hours?.summary?.symbol_code;
  return typeof celsius === "number" && symbol ? { celsius, sky: skyOf(symbol) } : null;
}
