/**
 * What they are using Tensor on, for Tensor to know as it answers: the phone app and which phone,
 * the website and in what browser on what computer, or the desktop app and its system.
 *
 * Said by the app in `x-tensor-device`, as a query string: the phone's `app=ios&model=…&os=…`
 * (tensor-mobile src/lib/device.ts), the website's `app=web&agent=…`, its visitor's User-Agent
 * passed on (tensor-by-cencori app/api/chats/[id]/messages). Phone apps from before it are known by
 * their own User-Agent. The desktop app says its system: in Units as `app=mac&os=macOS 26.1`
 * (apps/desktop unitHost.ts), in its coding chats with its memory requests (`mac`, `windows`,
 * `linux`: sharedMemory.ts).
 *
 * The model and versions are for this message only and never kept. The kind of device is kept with
 * the message (its `via`), so Tensor can see when they moved from one to another.
 */
export const DEVICE_HEADER = "x-tensor-device";

const clean = (value: string | null, max = 60) => (value ?? "").replace(/[^\p{L}\p{N} .,()+_-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Where they are, in words that follow "they are writing": null when nothing says. */
export function deviceLine(headers: Pick<Headers, "get">): string | null {
  const said = new URLSearchParams((headers.get(DEVICE_HEADER) ?? "").slice(0, 1500));
  const app = said.get("app");
  if (app === "ios" || app === "android") {
    const model = clean(said.get("model"));
    const os = clean(said.get("os"), 30);
    const name = [model, os].filter(Boolean).join(", ");
    return `in the Tensor app on their ${said.get("tablet") === "1" ? "tablet" : "phone"} (${name || (app === "ios" ? "iOS" : "Android")})`;
  }
  if (app && Object.hasOwn(DESKTOPS, app)) return `in the Tensor desktop app on their ${app === "mac" ? "Mac" : `${DESKTOPS[app]} computer`}${desktopSystem(app, clean(said.get("os"), 30))}`;
  if (app === "web") return webLine(said.get("agent") ?? "");
  const agent = headers.get("user-agent") ?? "";
  if (/\bCFNetwork\//.test(agent)) return "in the Tensor app on their iPhone or iPad";
  if (/^okhttp\//i.test(agent)) return "in the Tensor app on their Android phone";
  return null;
}

/** Whether they are in the phone app, which says what it can draw (a website that says nothing draws it all). */
export function onPhoneApp(headers: Pick<Headers, "get">): boolean {
  return deviceLine(headers)?.startsWith("in the Tensor app") ?? false;
}

/** The website: the browser, and what it runs on. Versions are left out: browsers no longer tell the real ones. */
function webLine(agent: string): string {
  const kind = webKind(agent);
  const on = kind === "web" ? null : WEB_ON[kind];
  const browser = /Edg(e|A|iOS)?\//.test(agent)
    ? "Edge"
    : /OPR\/|OPT\/|Opera/.test(agent)
      ? "Opera"
      : /SamsungBrowser\//.test(agent)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(agent)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(agent)
            ? "Chrome"
            : /Safari\//.test(agent)
              ? "Safari"
              : null;
  return `on the Tensor website${browser ? `, in ${browser}` : ", in a browser"}${on ? ` on ${on}` : ""}`;
}

/** What the website is open on. */
const WEB_ON = {
  "web-iphone": "their iPhone",
  "web-ipad": "their iPad",
  "web-android": "their Android phone",
  "web-android-tablet": "their Android tablet",
  "web-chromebook": "a Chromebook",
  "web-windows": "a Windows computer",
  "web-mac": "a Mac",
  // An iPad's Safari says it is a Mac.
  "web-mac-or-ipad": "a Mac (or an iPad, which says the same)",
  "web-linux": "a Linux computer",
} as const;

function webKind(agent: string): keyof typeof WEB_ON | "web" {
  if (/iPhone|iPod/.test(agent)) return "web-iphone";
  if (/iPad/.test(agent)) return "web-ipad";
  if (/Android/.test(agent)) return /Mobile/.test(agent) ? "web-android" : "web-android-tablet";
  if (/CrOS/.test(agent)) return "web-chromebook";
  if (/Windows/.test(agent)) return "web-windows";
  if (/Macintosh|Mac OS X/.test(agent)) return /Safari\//.test(agent) && !/Chrome\/|Edg|OPR\/|Firefox\//.test(agent) ? "web-mac-or-ipad" : "web-mac";
  return /Linux|X11/.test(agent) ? "web-linux" : "web";
}

/** The kinds of device kept with a message, each in words that follow "they wrote this". */
const KINDS = {
  iphone: "in the Tensor app on their iPhone",
  ipad: "in the Tensor app on their iPad",
  ios: "in the Tensor app on their iPhone or iPad",
  android: "in the Tensor app on their Android phone",
  "android-tablet": "in the Tensor app on their Android tablet",
  mac: "in the Tensor desktop app on their Mac",
  windows: "in the Tensor desktop app on their Windows computer",
  linux: "in the Tensor desktop app on their Linux computer",
  web: "on the Tensor website",
  ...(Object.fromEntries(Object.entries(WEB_ON).map(([kind, on]) => [kind, `on the Tensor website on ${on}`])) as Record<keyof typeof WEB_ON, string>),
} as const;
export type DeviceKind = keyof typeof KINDS;

/** The kind of device a message came from, to keep with it: null when nothing says. */
export function deviceKind(headers: Pick<Headers, "get">): DeviceKind | null {
  const said = new URLSearchParams((headers.get(DEVICE_HEADER) ?? "").slice(0, 1500));
  const app = said.get("app");
  const tablet = said.get("tablet") === "1";
  if (app === "ios") return tablet ? "ipad" : "iphone";
  if (app === "android") return tablet ? "android-tablet" : "android";
  if (app === "mac" || app === "windows" || app === "linux") return app;
  if (app === "web") return webKind(said.get("agent") ?? "");
  const agent = headers.get("user-agent") ?? "";
  if (/\bCFNetwork\//.test(agent)) return "ios";
  return /^okhttp\//i.test(agent) ? "android" : null;
}

/** A kept kind in words that follow "they wrote this": null for one that is not a device. */
export function kindLine(kind: string | null | undefined): string | null {
  return kind && Object.hasOwn(KINDS, kind) ? KINDS[kind as DeviceKind] : null;
}

/** The system's version, where it says more than the system's name. */
function desktopSystem(app: string, os: string): string {
  return os && os !== DESKTOPS[app] ? ` (${os})` : "";
}

const DESKTOPS: Record<string, string> = { mac: "macOS", windows: "Windows", linux: "Linux" };

/** For a chat in the desktop app, whose agent is told once, on the chat's first message. */
export function desktopNote(device: unknown): string {
  const system = typeof device === "string" && Object.hasOwn(DESKTOPS, device) ? DESKTOPS[device] : null;
  return system ? `They are talking to you in the Tensor desktop app, on their ${system} computer. ${DEVICE_USE}` : "";
}

export const DEVICE_USE =
  "When steps, shortcuts or how something looks depend on the device, give what is right for this one, without asking which. They may use other devices too. Do not bring it up otherwise.";
