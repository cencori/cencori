import "server-only";

import { adminUsers } from "@/lib/auth/admin-users";
import { escapeHtml, sendEmail } from "@/lib/email/sendbyte";

/** An email about someone's Tensor plan: what it is, what it means, and one button. */
export async function sendTensorBillingEmail(
  userId: string,
  mail: { title: string; body: string; button: { label: string; url: string } },
): Promise<boolean> {
  const email = (await adminUsers.getUserById(userId)).data.user?.email;
  if (!email) return false;
  return Boolean(await sendEmail({
    to: [email],
    subject: mail.title,
    html: `<!DOCTYPE html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f4f4f5;margin:0;padding:32px 16px">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:8px;padding:28px">
<p style="margin:0 0 4px;font-size:13px;color:#71717a">Tensor</p>
<h1 style="margin:0 0 12px;font-size:18px;font-weight:600;color:#18181b">${escapeHtml(mail.title)}</h1>
<p style="margin:0 0 20px;font-size:14px;line-height:22px;color:#3f3f46">${escapeHtml(mail.body)}</p>
<a href="${escapeHtml(mail.button.url)}" style="display:inline-block;background:#18181b;color:#fff;text-decoration:none;font-size:14px;font-weight:600;padding:10px 20px;border-radius:999px">${escapeHtml(mail.button.label)}</a>
</div></body></html>`,
  }));
}
