import Image from "next/image";

/* The coding agent card: Tensor editing a portfolio site, with its files and
   code beside the chat. The crop zooms in on the sidebar and chat so their text is legible.
   Served as is, at full resolution: the crop shows it larger than the card, and
   resized copies blur the small interface text. */

export function CodingAgentShot() {
  return (
    <div className="relative h-full w-full overflow-hidden bg-black">
      <Image
        alt="Tensor editing a website's code from a chat"
        className="origin-[30%_80%] scale-[1.35] object-cover object-[18%_50%]"
        fill
        src="/brand/coding-agent-tensor.webp"
        unoptimized
      />
    </div>
  );
}
