import type { Metadata } from 'next';
import { adminUsers } from '@/lib/auth/admin-users';
import { readPass } from '@/lib/tensor-own-whatsapp';
import { ConnectButton } from './connect-button';

export const metadata: Metadata = { title: 'Connect your WhatsApp', robots: { index: false }, referrer: 'no-referrer' };

/**
 * Before signing in with Meta to have Tensor look after your own WhatsApp (lib/tensor-own-whatsapp.ts).
 * It names the Tensor account that will read the chats: whoever opens a link they were sent sees
 * whose it is.
 */
export default async function WhatsAppConnect({ searchParams }: { searchParams: Promise<{ for?: string | string[] }> }) {
    const link = (await searchParams).for;
    const pass = typeof link === 'string' ? readPass(link, 'link') : null;
    const email = pass ? (await adminUsers.getUserById(pass.u)).data?.user?.email : null;
    return (
        <main className="flex min-h-screen items-center justify-center px-6 py-12">
            <div className="w-full max-w-sm">
                {pass && email ? (
                    <>
                        <h1 className="mb-2 text-xl font-semibold">Connect your WhatsApp to Tensor</h1>
                        <p className="text-sm text-muted-foreground">
                            Your chats will be readable in the Tensor account <strong className="font-medium text-foreground">{email}</strong>. If that isn’t you, close this page.
                        </p>
                        <ul className="mt-5 list-disc space-y-2 pl-4 text-sm">
                            <li>It has to be a number on the WhatsApp Business app, which keeps working on your phone.</li>
                            <li>Tensor reads your one-to-one chats, never groups. Choose to share all chats if you want it to see the last six months.</li>
                            <li>They’re kept encrypted for up to six months, and deleted when you disconnect.</li>
                            <li>Nothing is sent without your yes.</li>
                            <li>Keep going on Facebook until you’re back on cencori.com. Its “connected” screen isn’t the last step.</li>
                        </ul>
                        <ConnectButton link={link as string} />
                    </>
                ) : (
                    <>
                        <h1 className="mb-2 text-xl font-semibold">This link has expired</h1>
                        <p className="text-sm text-muted-foreground">Go back to your chat with Tensor and ask for a new one.</p>
                    </>
                )}
            </div>
        </main>
    );
}
