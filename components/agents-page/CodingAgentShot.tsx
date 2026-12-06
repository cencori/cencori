import Image from "next/image";

/* The coding agent card: Tensor editing a portfolio site, with its files and
   code beside the chat. The crop keeps the sidebar and chat in view. */

export function CodingAgentShot() {
  return (
    <div className="relative h-full w-full bg-black">
      <Image
        alt="Tensor editing a website's code from a chat"
        className="object-cover object-[18%_50%]"
        fill
        sizes="(min-width: 1024px) 400px, (min-width: 768px) 50vw, 100vw"
        src="/brand/coding-agent-tensor.jpg"
      />
    </div>
  );
}
