/** Email of the rota: cover requests, cancelled shifts and the monthly rota (SMTP, from the EMAIL_ settings). */
import nodemailer from "nodemailer";

export const escapeHtml = (v: any): string =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const mailIsConfigured = (): boolean => Boolean(process.env.EMAIL_HOST);

/** A mail catcher on the computer of a developer has no certificate. Every other server has to encrypt. */
const isThisComputer = (host: string | undefined): boolean => ["localhost", "127.0.0.1", "::1"].includes(String(host || "").toLowerCase());

export interface Mail { to: string[]; subject: string; html: string; attachments?: { filename: string; content: Buffer; contentType: string }[] }

export interface Delivery {
  /** The addresses the mail server refused, while it took the message for the others. */
  rejected: string[];
  /** The server had the connection but never answered: the message may or may not have been sent. Only with `answerWithinMs`. */
  unconfirmed: boolean;
}

/**
 * Throws when the mail server does not take the message. A server that does not answer is given up on after 15
 * seconds. With `answerWithinMs` it gets that long, for a server that checks attachments before it answers, and
 * a missing answer is returned as `unconfirmed`.
 */
export async function sendMail({ to, ...mail }: Mail, { answerWithinMs }: { answerWithinMs?: number } = {}): Promise<Delivery> {
  const port = Number.parseInt(process.env.EMAIL_PORT || "587", 10);
  const transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port,
    // Port 465 is encrypted from the start. On any other port the connection has to change to TLS before anything is
    // sent: without requireTLS the names on a rota would go out in the open when the server does not offer it.
    secure: port === 465,
    requireTLS: port !== 465 && !isThisComputer(process.env.EMAIL_HOST),
    auth: process.env.EMAIL_USER ? { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: answerWithinMs ?? 15_000,
  });
  try {
    const info: any = await transporter.sendMail({ from: process.env.EMAIL_FROM || process.env.EMAIL_USER, to: to.join(","), ...mail });
    const refused = new Set((info?.rejected || []).map((r: any) => String(r?.address ?? r).toLowerCase()));
    return { rejected: to.filter((address) => refused.has(address.toLowerCase())), unconfirmed: false };
  } catch (err: any) {
    // nodemailer says "Timeout" when an open connection went silent; no connection and no greeting have other messages.
    if (answerWithinMs && err.code === "ETIMEDOUT" && err.message === "Timeout") return { rejected: [], unconfirmed: true };
    throw err;
  }
}

/** A short email: a heading, a sentence and the details as a two-column table. */
export function mailHtml(heading: string, text: string, details: [string, any][] = []): string {
  const cell = "padding:6px 10px;border:1px solid #e5e7eb;";
  const rows = details.filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([label, v]) => `<tr><th align="left" style="${cell}background:#f9fafb;font-weight:normal;">${escapeHtml(label)}</th><td style="${cell}">${escapeHtml(v)}</td></tr>`);
  return `
    <div style="font-family:Segoe UI,Arial,sans-serif;">
      <h2 style="margin:0 0 10px;">${escapeHtml(heading)}</h2>
      <p style="margin:0 0 10px;">${escapeHtml(text)}</p>
      ${rows.length ? `<table style="border-collapse:collapse;font-size:13px;">${rows.join("")}</table>` : ""}
    </div>`;
}
