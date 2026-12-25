/**
 * What they are using Tensor on, for Tensor to know as it answers: the phone app and which phone,
 * the website and in what browser on what computer, or the desktop app and its system.
 *
 * Said by the app in `x-tensor-device`, as a query string: the phone's `app=ios&model=…&os=…`
 * (tensor-mobile src/lib/device.ts), the website's `app=web&agent=…`, its visitor's User-Agent
 * passed on (tensor-by-cencori app/api/chats/[id]/messages). Phone apps from before it are known by
 * their own User-Agent. The desktop app says its system with its memory requests (`mac`, `windows`,
 * `linux`: apps/desktop sharedMemory.ts). Never kept: it is the device of this message only.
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
  const on = /iPhone|iPod/.test(agent)
    ? "their iPhone"
    : /iPad/.test(agent)
      ? "their iPad"
      : /Android/.test(agent)
        ? /Mobile/.test(agent) ? "their Android phone" : "their Android tablet"
        : /CrOS/.test(agent)
          ? "a Chromebook"
          : /Windows/.test(agent)
            ? "a Windows computer"
            : /Macintosh|Mac OS X/.test(agent)
              ? "a Mac"
              : /Linux|X11/.test(agent)
                ? "a Linux computer"
                : null;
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
  // An iPad's Safari says it is a Mac.
  const place = on === "a Mac" && browser === "Safari" ? "a Mac (or an iPad, which says the same)" : on;
  return `on the Tensor website${browser ? `, in ${browser}` : ", in a browser"}${place ? ` on ${place}` : ""}`;
}

const DESKTOPS: Record<string, string> = { mac: "macOS", windows: "Windows", linux: "Linux" };

/** For a chat in the desktop app, whose agent is told once, on the chat's first message. */
export function desktopNote(device: unknown): string {
  const system = typeof device === "string" && Object.hasOwn(DESKTOPS, device) ? DESKTOPS[device] : null;
  return system ? `They are talking to you in the Tensor desktop app, on their ${system} computer. ${DEVICE_USE}` : "";
}

export const DEVICE_USE =
  "When steps, shortcuts or how something looks depend on the device, give what is right for this one, without asking which. They may use other devices too. Do not bring it up otherwise.";
