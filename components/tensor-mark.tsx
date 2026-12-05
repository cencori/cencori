import { cn } from "@/lib/utils";

/** Tensor's mark: black on light, white on dark. Size it with a height class (h-4); the width follows. */
export function TensorMark({ className }: { className?: string }) {
    return (
        <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/tensor/baseb.png" alt="" aria-hidden="true" className={cn("block w-auto dark:hidden", className)} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/tensor/base.png" alt="" aria-hidden="true" className={cn("hidden w-auto dark:block", className)} />
        </>
    );
}
