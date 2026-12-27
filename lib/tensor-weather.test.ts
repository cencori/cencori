import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { skyOf, weatherAt } = await import("@/lib/tensor-weather");

const HOUR = 60 * 60_000;
const START = Math.floor(Date.now() / HOUR) * HOUR;
const forecast = (symbols: string[]) => ({
  properties: { timeseries: symbols.map((symbol_code, at) => ({ time: new Date(START + at * HOUR).toISOString(), data: { instant: { details: { air_temperature: 27 + at } }, next_1_hours: { summary: { symbol_code } } } })) },
});

describe("the weather over a city", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks once for a city, however many look, and moves on with the hours", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json(forecast(["partlycloudy_day", "rain", "clearsky_night"])));
    vi.stubGlobal("fetch", fetch);
    const now = START + 60_000;
    expect(await Promise.all([weatherAt(6.4541, 3.3947, now), weatherAt(6.52, 3.41, now)])).toEqual([{ celsius: 27, sky: "partly" }, { celsius: 27, sky: "partly" }]);
    expect(await weatherAt(6.5, 3.4, now + HOUR)).toEqual({ celsius: 28, sky: "rain" });
    expect(fetch).toHaveBeenCalledTimes(1);
    // The city, not the street.
    expect(fetch.mock.calls[0]![0]).toContain("lat=6.5&lon=3.4");
    expect((fetch.mock.calls[0]![1].headers as Record<string, string>)["User-Agent"]).toBeTruthy();
  });

  it("says nothing rather than something wrong", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 429 }));
    expect(await weatherAt(51.5, -0.1)).toBeNull();
    vi.stubGlobal("fetch", async () => Response.json({}));
    expect(await weatherAt(40.7, -74)).toBeNull();
  });

  it("reads their symbols", () => {
    expect(["clearsky_day", "fair_night", "partlycloudy_day", "cloudy", "fog", "lightrainshowers_day", "heavyrainandthunder", "lightsnow", "sleet"].map(skyOf)).toEqual(["clear", "clear", "partly", "cloudy", "fog", "rain", "storm", "snow", "snow"]);
  });
});
