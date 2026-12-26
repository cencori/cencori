import type { Metadata } from 'next';
import { CheckCircle2, XCircle } from 'lucide-react';

export const metadata: Metadata = { title: 'WhatsApp', robots: { index: false } };

/**
 * Where signing in with Meta to connect a business's WhatsApp comes back to (through Kapso), when
 * Tensor started it from a project's chat (lib/tensor-business-whatsapp.ts). Tensor finishes the
 * connection itself once the owner says they are back. Someone's own WhatsApp (?own=1,
 * lib/tensor-own-whatsapp-return.ts) is connected already when they get here.
 */
export default async function WhatsAppConnected({ searchParams }: { searchParams: Promise<{ whatsapp?: string; why?: string; own?: string; chats?: string }> }) {
    const { whatsapp, why, own, chats } = await searchParams;
    const failed = whatsapp === 'failed';
    return (
        <main className="flex min-h-screen items-center justify-center px-6">
            <div className="max-w-sm text-center">
                {failed ? <XCircle className="mx-auto mb-4 size-10 text-red-500" /> : <CheckCircle2 className="mx-auto mb-4 size-10 text-green-500" />}
                <h1 className="mb-2 text-xl font-semibold">{failed ? 'WhatsApp didn’t connect' : 'Your number is connected'}</h1>
                <p className="text-sm text-muted-foreground">
                    {failed
                        ? why === 'assistant'
                            ? 'An assistant already answers that number. Disconnect it there first, or use another number.'
                            : why === 'taken'
                                ? 'That number is already connected to another Tensor account.'
                                : 'Go back to your chat with Tensor and tell it, and we’ll try again.'
                        : own && chats === 'none' ? 'WhatsApp didn’t hand over your earlier chats, so Tensor sees only new messages. To share them, disconnect in the WhatsApp Business app (Settings, Account, Business Platform), then ask Tensor to connect again.'
                        : own ? 'Your chats are on their way and can take a few minutes. Then ask Tensor who’s waiting on you.'
                        : 'Go back to your chat with Tensor and tell it you’re done. It finishes from there.'}
                </p>
                <a href="https://tensorade.app/projects" className="mt-6 inline-block text-sm underline underline-offset-4">
                    Back to Tensor
                </a>
            </div>
        </main>
    );
}
