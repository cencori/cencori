import type { Metadata } from 'next';
import { CheckCircle2, XCircle } from 'lucide-react';

export const metadata: Metadata = { title: 'WhatsApp', robots: { index: false } };

/**
 * Where signing in with Meta to connect a business's WhatsApp comes back to (through Kapso), when
 * Tensor started it from a project's chat (lib/tensor-business-whatsapp.ts). Tensor finishes the
 * connection itself once the owner says they are back.
 */
export default async function WhatsAppConnected({ searchParams }: { searchParams: Promise<{ whatsapp?: string }> }) {
    const failed = (await searchParams).whatsapp === 'failed';
    return (
        <main className="flex min-h-screen items-center justify-center px-6">
            <div className="max-w-sm text-center">
                {failed ? <XCircle className="mx-auto mb-4 size-10 text-red-500" /> : <CheckCircle2 className="mx-auto mb-4 size-10 text-green-500" />}
                <h1 className="mb-2 text-xl font-semibold">{failed ? 'WhatsApp didn’t connect' : 'Your number is connected'}</h1>
                <p className="text-sm text-muted-foreground">
                    {failed
                        ? 'Go back to your chat with Tensor and tell it, and we’ll try again.'
                        : 'Go back to your chat with Tensor and tell it you’re done. It finishes from there.'}
                </p>
                <a href="https://tensorade.app/projects" className="mt-6 inline-block text-sm underline underline-offset-4">
                    Back to Tensor
                </a>
            </div>
        </main>
    );
}
