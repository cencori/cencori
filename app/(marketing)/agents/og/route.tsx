import { ImageResponse } from "next/og";

export const runtime = "edge";

/* The /agents share image, in the same style as /brand/og: the name in Inter Black,
   bottom right on white. Two lines, since one would overflow at this size. */
export async function GET() {
    const fontData = await fetch(
        new URL("../../../Inter-Black.ttf", import.meta.url)
    ).then((res) => res.arrayBuffer());

    return new ImageResponse(
        (
            <div
                style={{
                    display: "flex",
                    width: "100%",
                    height: "100%",
                    background: "#ffffff",
                    position: "relative",
                }}
            >
                <div
                    style={{
                        position: "absolute",
                        right: "80px",
                        bottom: "56px",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-end",
                        fontFamily: '"Inter", sans-serif',
                        fontSize: "110px",
                        fontWeight: 900,
                        letterSpacing: "-0.03em",
                        lineHeight: 1,
                        color: "#000000",
                        margin: 0,
                    }}
                >
                    <span>Agent</span>
                    <span>Infrastructure.</span>
                </div>
            </div>
        ),
        {
            width: 1200,
            height: 630,
            fonts: [
                {
                    name: "Inter",
                    data: fontData,
                    style: "normal",
                    weight: 900,
                },
            ],
        }
    );
}
