import "server-only";
import nodemailer from "nodemailer";

const transport = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "localhost",
  port: Number(process.env.SMTP_PORT || 1025),
  secure: false,
  ignoreTLS: true, // Mailpit speaks plain SMTP inside the VM
  connectionTimeout: 5_000,
  greetingTimeout: 5_000,
  socketTimeout: 10_000,
});

export async function sendVerificationCode(to: string, accountName: string, code: string) {
  const html = `
  <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden">
    <div style="background:#0b1526;color:#fff;padding:20px 24px;font-size:18px;font-weight:bold">
      Rivan Management Console
    </div>
    <div style="padding:24px;color:#111827">
      <p>Hello <b>${escapeHtml(accountName)}</b>,</p>
      <p>Use this verification code to finish creating your Rivan account:</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:bold;text-align:center;background:#f3f4f6;padding:16px;border-radius:8px">${code}</p>
      <p style="color:#6b7280;font-size:13px">The code expires in 10 minutes. If you did not ask for this, ignore this email.</p>
    </div>
  </div>`;

  try {
    await transport.sendMail({
      from: process.env.MAIL_FROM || "Rivan Console <no-reply@rivan.local>",
      to,
      subject: `Your Rivan verification code: ${code}`,
      text: `Your Rivan verification code is ${code}. It expires in 10 minutes.`,
      html,
    });
  } catch (err) {
    // Local development without Mailpit: print the code so the flow can still be tested.
    if (process.env.NODE_ENV !== "production") {
      console.warn(`[rivan-mail] SMTP unavailable (${(err as Error).message}). Code for ${to}: ${code}`);
      return;
    }
    throw err;
  }
}

/** Plain-text notification, e.g. an RDS event subscription. */
export async function sendNotificationEmail(to: string, subject: string, text: string) {
  try {
    await transport.sendMail({ from: process.env.MAIL_FROM || "Rivan Console <no-reply@rivan.local>", to, subject, text });
  } catch (err) {
    if (process.env.NODE_ENV !== "production") {
      console.warn(`[rivan-mail] SMTP unavailable (${(err as Error).message}). Notification for ${to}: ${subject}`);
      return;
    }
    throw err;
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
