/** The /agents page's corner crosshair, centred on a corner or joint. Position it with top/left classes. */
export function Plus({ className }: { className: string }) {
    return (
        <svg
            aria-hidden
            className={`pointer-events-none absolute z-10 size-[15px] -translate-x-1/2 -translate-y-1/2 text-foreground/45 ${className}`}
            fill="none"
            viewBox="0 0 15 15"
        >
            <path d="M7.5 0v15M0 7.5h15" stroke="currentColor" strokeWidth={1} />
        </svg>
    );
}
