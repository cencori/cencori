import { SendByte } from "@sendbyte/node";

import { TENSOR_FOOTER } from "@/lib/email/verification-code-email";

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);

/**
 * An invitation to a Tensor project (lib/tensor-teams.ts): who asked, which project, and the link that
 * lets the person in. No-op when SENDBYTE_API_KEY is unset (local dev).
 */
export async function sendTeamInviteEmail(params: { to: string; inviter: string; project: string; url: string }): Promise<void> {
  const apiKey = process.env.SENDBYTE_API_KEY;
  if (!apiKey) return;
  const inviter = escape(params.inviter);
  const project = escape(params.project);
  await new SendByte(apiKey).emails.send({
    from: "Tensor <system@send.cencori.com>",
    to: params.to,
    subject: `${params.inviter} invited you to ${params.project} on Tensor`,
    html: `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin:0;padding:0;color:#111;">
<div style="max-width:560px;margin:0 auto;padding:32px 24px;">
  <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#555;">Hi there,</p>
  <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#555;">${inviter} invited you to build <strong style="color:#111;">${project}</strong> with them on Tensor: its chats, its preview and its published app.</p>
  <div style="text-align:center;margin:32px 0;">
    <a href="${params.url}" style="display:inline-block;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:500;line-height:16px;color:#ffffff;background:#171413;padding:8px 12px;border-radius:8px;text-decoration:none;white-space:nowrap;">Open ${project}</a>
  </div>
  <p style="margin:0 0 24px;font-size:13px;line-height:1.6;color:#999;">The link works for 7 days, for this email address. If you weren&rsquo;t expecting it, you can ignore this email.</p>
  <div style="margin-top:32px;padding-top:24px;border-top:1px solid #eee;">
    ${TENSOR_FOOTER}
  </div>
</div>
</body>
</html>`,
  });
}
