'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';

export function ConnectButton({ link }: { link: string }) {
    const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
    const go = async () => {
        setState({ busy: true, error: null });
        try {
            const response = await fetch('/api/channels/whatsapp/own', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ for: link }) });
            const json = await response.json() as { url?: string; error?: string };
            if (json.url) window.location.assign(json.url);
            else setState({ busy: false, error: json.error ?? 'That didn’t work. Try again.' });
        } catch {
            setState({ busy: false, error: 'That didn’t work. Check your connection and try again.' });
        }
    };
    return (
        <>
            <Button onClick={go} disabled={state.busy} className="mt-6 w-full">{state.busy ? 'Opening Facebook…' : 'Continue with Facebook'}</Button>
            {state.error && <p role="alert" className="mt-3 text-sm text-red-500">{state.error}</p>}
        </>
    );
}
