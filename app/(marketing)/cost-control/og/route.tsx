import { ImageResponse } from "next/og";

export const runtime = "edge";

/*
 * The /cost-control share card: the page's hero (the light headline with
 * spend pills floating around it), frozen and scaled up for a 1200×630 card.
 * Inter Light and Medium come from Google Fonts at render time, as next/og
 * documents; the repo only ships Inter Black.
 */

const INK = "#1D242D";

async function inter(weight: number, text: string): Promise<ArrayBuffer> {
    const css = await (
        await fetch(`https://fonts.googleapis.com/css2?family=Inter:wght@${weight}&text=${encodeURIComponent(text)}`)
    ).text();
    const url = css.match(/src: url\((.+?)\) format\('(?:opentype|truetype)'\)/)?.[1];
    if (!url) throw new Error("Inter font not found");
    return (await fetch(url)).arrayBuffer();
}

type Tone = "ok" | "warn" | "stop" | "pause";

const TONE: Record<Tone, { color: string; note: string }> = {
    ok: { color: "#10B981", note: "#059669" },
    warn: { color: "#F59E0B", note: "#B45309" },
    stop: { color: "#EF4444", note: "#DC2626" },
    pause: { color: "#404040", note: "#525252" },
};

// The page's check, warning, stop and pause icons, drawn as plain SVG.
function ToneIcon({ tone }: { tone: Tone }) {
    const c = TONE[tone].color;
    return (
        <svg fill="none" height="22" stroke={c} strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="22">
            {tone === "warn" ? (
                <>
                    <path d="M12 3.5 21.5 20h-19L12 3.5Z" />
                    <path d="M12 10v4.5M12 17.2v.1" />
                </>
            ) : (
                <>
                    <circle cx="12" cy="12" r="9.5" />
                    {tone === "ok" ? <path d="m8 12.3 2.8 2.7L16 9.5" /> : null}
                    {tone === "stop" ? <path d="m9 9 6 6M15 9l-6 6" /> : null}
                    {tone === "pause" ? <path d="M10 9v6M14 9v6" /> : null}
                </>
            )}
        </svg>
    );
}

type Pill = { label: string; amount: string; note?: string; tone: Tone; x: number; y: number };

const PILLS: Pill[] = [
    { label: "acme · agent run", amount: "$0.42", tone: "ok", x: 56, y: 58 },
    { label: "Project cap", amount: "80%", note: "Alert sent", tone: "warn", x: 790, y: 46 },
    { label: "Customer paused", amount: "$25.00", tone: "pause", x: 28, y: 470 },
    { label: "user_8412", amount: "429", note: "Over plan", tone: "stop", x: 850, y: 452 },
    { label: "max_cost_usd", amount: "402", note: "Stopped", tone: "stop", x: 250, y: 552 },
    { label: "Tool call checked", amount: "$0.03", tone: "ok", x: 640, y: 556 },
];

const HEADLINE = "AI that can’t spend money you didn’t approve.";
const EYEBROW = "Cost control";

export async function GET() {
    const pillText = PILLS.map((p) => `${p.label}${p.amount}${p.note ?? ""}`).join("");
    const [light, medium] = await Promise.all([
        inter(300, HEADLINE + EYEBROW + pillText),
        inter(500, pillText + "cencori.com"),
    ]);

    return new ImageResponse(
        (
            <div
                style={{
                    display: "flex",
                    position: "relative",
                    width: "100%",
                    height: "100%",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "#ffffff",
                    fontFamily: "Inter",
                    color: INK,
                }}
            >
                {PILLS.map((pill) => (
                    <div
                        key={pill.label}
                        style={{
                            display: "flex",
                            position: "absolute",
                            left: pill.x,
                            top: pill.y,
                            alignItems: "center",
                            gap: 10,
                            padding: "9px 18px 9px 12px",
                            borderRadius: 999,
                            border: "1px solid rgba(0,0,0,0.07)",
                            background: "#ffffff",
                            boxShadow: "0 1px 2px rgba(0,0,0,0.04), 0 10px 24px -10px rgba(0,0,0,0.16)",
                            fontSize: 19,
                            fontWeight: 300,
                        }}
                    >
                        <ToneIcon tone={pill.tone} />
                        <span style={{ color: "rgba(0,0,0,0.75)" }}>{pill.label}</span>
                        <span style={{ width: 1, height: 18, background: "rgba(0,0,0,0.1)" }} />
                        <span style={{ fontWeight: 500, color: "rgba(0,0,0,0.85)" }}>{pill.amount}</span>
                        {pill.note ? <span style={{ fontSize: 17, color: TONE[pill.tone].note }}>{pill.note}</span> : null}
                    </div>
                ))}

                <div style={{ display: "flex", fontSize: 22, fontWeight: 300, color: "rgba(0,0,0,0.5)" }}>{EYEBROW}</div>
                <div
                    style={{
                        display: "flex",
                        marginTop: 22,
                        maxWidth: 860,
                        textAlign: "center",
                        justifyContent: "center",
                        fontSize: 76,
                        fontWeight: 300,
                        lineHeight: 1.04,
                        letterSpacing: "-0.045em",
                    }}
                >
                    {HEADLINE}
                </div>
            </div>
        ),
        {
            width: 1200,
            height: 630,
            fonts: [
                { name: "Inter", data: light, style: "normal", weight: 300 },
                { name: "Inter", data: medium, style: "normal", weight: 500 },
            ],
        },
    );
}
