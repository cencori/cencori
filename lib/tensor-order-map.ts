/**
 * The small map on an order's card: the streets between the shop and their address, as a few drawn
 * paths the apps colour themselves (dark or light), with a pin at each end. It does not move and
 * does not say where the rider is.
 *
 * Streets come from OpenFreeMap (free, commercial use allowed; "© OpenMapTiles, data from
 * OpenStreetMap" is shown on the card). At most a handful of tiles an order, kept in memory.
 */

export type Spot = { lat: number; lng: number };
export type OrderMap = {
  width: number;
  height: number;
  water: string;
  park: string;
  /** Streets by size, and how wide to draw each. */
  streets: Array<{ d: string; width: number }>;
  from: [number, number] | null;
  to: [number, number] | null;
  /** From one to the other: a plain curve, not a route anyone was given. */
  line: string | null;
};

const WIDTH = 343;
const HEIGHT = 230;
/** Where the pins may sit: clear of the edges, and of the words over the map's foot. */
const BOX = { x: 52, y: 44, width: 239, height: 100 };
const TILE = 512;
const MAX_TILE_ZOOM = 14;
const CLOSEST = 15.5;
const TILES_MAX = 9;
const SOURCE = "https://tiles.openfreemap.org/planet";
const HEADERS = { "user-agent": "order-map/1.0" };

/* ---------------------------------------------------------------------------
   Vector tiles, read (the Mapbox Vector Tile format: protobuf)
   --------------------------------------------------------------------------- */

type Field = { number: number; value: number | Uint8Array };

function* fields(bytes: Uint8Array): Generator<Field> {
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      if (at >= bytes.length) throw new Error("A tile ended early.");
      const byte = bytes[at++]!;
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
      scale *= 128;
    }
  };
  while (at < bytes.length) {
    const key = varint();
    const number = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) yield { number, value: varint() };
    else if (wire === 2) {
      const length = varint();
      yield { number, value: bytes.subarray(at, at + length) };
      at += length;
    } else if (wire === 1 || wire === 5) at += wire === 1 ? 8 : 4;
    else throw new Error("A tile could not be read.");
  }
}

function numbers(bytes: Uint8Array): number[] {
  const out: number[] = [];
  let value = 0;
  let scale = 1;
  for (const byte of bytes) {
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) {
      out.push(value);
      value = 0;
      scale = 1;
    } else scale *= 128;
  }
  return out;
}

export type Shape = { kind: number; tags: Record<string, string>; lines: Array<Array<[number, number]>> };

/** The shapes of the layers asked for, in parts of the tile (0 to 1). */
export function readTile(bytes: Uint8Array, wanted: Set<string>): Map<string, Shape[]> {
  const text = new TextDecoder();
  const out = new Map<string, Shape[]>();
  for (const layer of fields(bytes)) {
    if (layer.number !== 3 || typeof layer.value === "number") continue;
    let name = "";
    let extent = 4096;
    const keys: string[] = [];
    const values: string[] = [];
    const features: Uint8Array[] = [];
    for (const field of fields(layer.value)) {
      if (field.number === 1 && typeof field.value !== "number") name = text.decode(field.value);
      else if (field.number === 5 && typeof field.value === "number") extent = field.value || 4096;
      else if (field.number === 2 && typeof field.value !== "number") features.push(field.value);
      else if (field.number === 3 && typeof field.value !== "number") keys.push(text.decode(field.value));
      else if (field.number === 4 && typeof field.value !== "number") {
        // Only words matter here; numbers and flags are kept as empty.
        let said = "";
        for (const part of fields(field.value)) if (part.number === 1 && typeof part.value !== "number") said = text.decode(part.value);
        values.push(said);
      }
    }
    if (!wanted.has(name)) continue;
    out.set(
      name,
      features.map((feature) => {
        const shape: Shape = { kind: 0, tags: {}, lines: [] };
        for (const field of fields(feature)) {
          if (field.number === 3 && typeof field.value === "number") shape.kind = field.value;
          else if (field.number === 2 && typeof field.value !== "number") {
            const pairs = numbers(field.value);
            for (let at = 0; at + 1 < pairs.length; at += 2) if (values[pairs[at + 1]!]) shape.tags[keys[pairs[at]!] ?? ""] = values[pairs[at + 1]!]!;
          } else if (field.number === 4 && typeof field.value !== "number") {
            const steps = numbers(field.value);
            let x = 0;
            let y = 0;
            let line: Array<[number, number]> = [];
            const back = (value: number) => (value % 2 ? -(value + 1) / 2 : value / 2);
            for (let at = 0; at < steps.length; ) {
              const command = steps[at++]!;
              const what = command % 8;
              const times = Math.floor(command / 8);
              if (what === 7) {
                if (line.length) line.push(line[0]!);
                continue;
              }
              for (let time = 0; time < times; time += 1) {
                x += back(steps[at++] ?? 0);
                y += back(steps[at++] ?? 0);
                if (what === 1) {
                  line = [];
                  shape.lines.push(line);
                }
                line.push([x / extent, y / extent]);
              }
            }
          }
        }
        return shape;
      }),
    );
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Drawing
   --------------------------------------------------------------------------- */

function world(spot: Spot): [number, number] {
  const lat = Math.max(-85, Math.min(85, spot.lat)) * (Math.PI / 180);
  return [(spot.lng + 180) / 360, (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2];
}

export type View = { zoom: number; tileZoom: number; left: number; top: number; scale: number };

/** Both ends in sight, as close as that allows. `scale`: pixels for the whole world. */
export function viewOf(spots: Spot[]): View {
  const at = spots.map(world);
  const xs = at.map(([x]) => x);
  const ys = at.map(([, y]) => y);
  const across = Math.max(...xs) - Math.min(...xs);
  const down = Math.max(...ys) - Math.min(...ys);
  const fits = Math.min(across ? BOX.width / across : Infinity, down ? BOX.height / down : Infinity);
  const zoom = Math.min(spots.length > 1 ? CLOSEST : 14.6, Math.log2(fits / TILE));
  const scale = TILE * 2 ** zoom;
  const middle = [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2] as const;
  return {
    zoom,
    tileZoom: Math.max(0, Math.min(MAX_TILE_ZOOM, Math.floor(zoom))),
    scale,
    left: middle[0] * scale - (BOX.x + BOX.width / 2),
    top: middle[1] * scale - (BOX.y + BOX.height / 2),
  };
}

const EDGE = 24;
const round = (value: number) => Math.round(value * 10) / 10;

/** A line as a path: only its parts near the picture, without points too close to matter. */
function pathOf(points: Array<[number, number]>, closed: boolean): string {
  const side = ([x, y]: [number, number]) => (x < -EDGE ? 1 : x > WIDTH + EDGE ? 2 : 0) | (y < -EDGE ? 4 : y > HEIGHT + EDGE ? 8 : 0);
  let out = "";
  let drawn: [number, number] | null = null;
  if (closed && points.length && points.map(side).reduce((all, one) => all & one, 15)) return "";
  points.forEach((point, at) => {
    const before = points[at - 1];
    // Both ends off the same side: nothing of it shows.
    const unseen = !closed && before && side(before) & side(point);
    if (unseen) {
      drawn = null;
      return;
    }
    if (!drawn) {
      const start = closed || !before ? point : before;
      out += `M${round(start[0])} ${round(start[1])}`;
      drawn = start;
      if (start === point) return;
    }
    if (at < points.length - 1 && Math.hypot(point[0] - drawn[0], point[1] - drawn[1]) < 1.2) return;
    out += `L${round(point[0])} ${round(point[1])}`;
    drawn = point;
  });
  return out.includes("L") ? (closed ? `${out}Z` : out) : "";
}

const STREETS: Array<{ classes: Set<string>; width: number }> = [
  { classes: new Set(["minor", "service", "track", "busway"]), width: 4 },
  { classes: new Set(["secondary", "tertiary"]), width: 7.5 },
  { classes: new Set(["motorway", "trunk", "primary"]), width: 11 },
];

export function drawMap(tiles: Array<{ x: number; y: number; layers: Map<string, Shape[]> }>, view: View, from: Spot | null, to: Spot | null): OrderMap {
  const size = view.scale / 2 ** view.tileZoom;
  const place = (tile: { x: number; y: number }) => ([x, y]: [number, number]): [number, number] => [(tile.x + x) * size - view.left, (tile.y + y) * size - view.top];
  const layer = (name: string, wanted: (shape: Shape) => boolean, closed: boolean) =>
    tiles
      .flatMap((tile) => (tile.layers.get(name) ?? []).filter(wanted).flatMap((shape) => shape.lines.map((line) => pathOf(line.map(place(tile)), closed))))
      .join("");
  const thin = Math.max(0.35, Math.min(1.15, 2 ** ((view.zoom - 14) / 2)));
  const pin = (spot: Spot | null): [number, number] | null => {
    if (!spot) return null;
    const [x, y] = world(spot);
    return [round(x * view.scale - view.left), round(y * view.scale - view.top)];
  };
  const a = pin(from);
  const b = pin(to);
  return {
    width: WIDTH,
    height: HEIGHT,
    water: layer("water", (shape) => shape.kind === 3, true),
    park: layer("park", (shape) => shape.kind === 3, true),
    streets: STREETS.map(({ classes, width }) => ({ d: layer("transportation", (shape) => shape.kind === 2 && classes.has(shape.tags.class ?? ""), false), width: round(width * thin) })).filter((one) => one.d),
    from: a,
    to: b,
    line: a && b ? curve(a, b) : null,
  };
}

/** A curve that bows upwards, clear of the words below. */
function curve(a: [number, number], b: [number, number]): string {
  const bow = Math.min(34, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.22);
  return `M${a[0]} ${a[1]}Q${round((a[0] + b[0]) / 2)} ${round(Math.max(12, (a[1] + b[1]) / 2 - bow))} ${b[0]} ${b[1]}`;
}

/* ---------------------------------------------------------------------------
   Fetching
   --------------------------------------------------------------------------- */

const LAYERS = new Set(["water", "park", "transportation"]);
const tileCache = new Map<string, Map<string, Shape[]>>();
const CACHE_MAX = 200;
let address: { url: string; at: number } | null = null;

async function tileAddress(): Promise<string> {
  if (address && Date.now() - address.at < 12 * 60 * 60_000) return address.url;
  const response = await fetch(SOURCE, { headers: HEADERS, signal: AbortSignal.timeout(6_000) });
  const url = ((await response.json()) as { tiles?: string[] }).tiles?.[0];
  if (!response.ok || !url?.startsWith("https://tiles.openfreemap.org/")) throw new Error("The map has no tiles just now.");
  address = { url, at: Date.now() };
  return url;
}

async function tile(z: number, x: number, y: number): Promise<Map<string, Shape[]>> {
  const key = `${z}/${x}/${y}`;
  const kept = tileCache.get(key);
  if (kept) return kept;
  const url = (await tileAddress()).replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(6_000) });
  // Open sea has no tile.
  if (!response.ok && response.status !== 404) throw new Error(`The map answered ${response.status}.`);
  const layers = response.ok ? readTile(new Uint8Array(await response.arrayBuffer()), LAYERS) : new Map<string, Shape[]>();
  if (tileCache.size >= CACHE_MAX) tileCache.delete(tileCache.keys().next().value!);
  tileCache.set(key, layers);
  return layers;
}

/** The map for an order, or null when neither end is known or the ends are not one delivery apart. */
export async function orderMap(from: Spot | null, to: Spot | null): Promise<OrderMap | null> {
  const spots = [from, to].filter((spot): spot is Spot => Boolean(spot));
  if (!spots.length) return null;
  const view = viewOf(spots);
  // Further apart than anyone delivers food: one of them is not what it was taken for.
  if (view.zoom < 9) return null;
  const count = 2 ** view.tileZoom;
  const size = view.scale / count;
  const wanted: Array<[number, number]> = [];
  for (let x = Math.floor(view.left / size); x * size < view.left + WIDTH; x += 1)
    for (let y = Math.floor(view.top / size); y * size < view.top + HEIGHT; y += 1) if (y >= 0 && y < count) wanted.push([((x % count) + count) % count, y]);
  if (wanted.length > TILES_MAX) return null;
  const tiles: Array<{ x: number; y: number; layers: Map<string, Shape[]> }> = [];
  // Four at a time at most, as its terms ask.
  for (let at = 0; at < wanted.length; at += 4) tiles.push(...(await Promise.all(wanted.slice(at, at + 4).map(async ([x, y]) => ({ x, y, layers: await tile(view.tileZoom, x, y) })))));
  return drawMap(tiles, view, from, to);
}
