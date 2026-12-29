'use client';

import { useEffect } from 'react';

/**
 * The full-width bars above the whole console: maintenance, then the plan's
 * standing. Their total height is set on <html>, so the fixed header, sidebar,
 * mobile nav and Copilot panel move down by it: `top-[var(--maintenance-banner-height,0px)]`.
 */
export const TOP_BARS_HEIGHT_VAR = '--maintenance-banner-height';
const BAR_HEIGHT = 48;

const showing = new Set<string>();

function setHeight() {
    const root = document.documentElement;
    if (showing.size === 0) root.style.removeProperty(TOP_BARS_HEIGHT_VAR);
    else root.style.setProperty(TOP_BARS_HEIGHT_VAR, `${showing.size * BAR_HEIGHT}px`);
}

/** Makes room for a 48px bar for as long as it shows. */
export function useTopBar(name: 'maintenance' | 'plan', visible: boolean) {
    useEffect(() => {
        if (!visible) return;
        showing.add(name);
        setHeight();
        return () => {
            showing.delete(name);
            setHeight();
        };
    }, [name, visible]);
}
