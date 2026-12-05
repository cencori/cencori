import { cn } from "@/lib/utils";

/**
 * Tensor's mark as an outline, drawn in the current text colour so it sits with
 * the other line icons. Size it by width (w-5); the height follows.
 */
export function TensorMark({ className }: { className?: string }) {
    return (
        <svg
            viewBox="-60 -60 1620 1020"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinejoin="round"
            aria-hidden="true"
            className={cn("h-auto shrink-0", className)}
        >
            <path
                vectorEffect="non-scaling-stroke"
                d="M0 0H1500V298H1110L1385 574L1175 785L899 511V900H601V508L326 782L118 576L394 298H0Z"
            />
        </svg>
    );
}
