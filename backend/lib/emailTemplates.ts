/**
 * lib/emailTemplates.ts — Module 3
 *
 * HTML email templates for clinician onboarding (welcome pack + mobilisation plan).
 * All templates accept a context object and return { subject, html, text }.
 *
 * Used by controllers/onboardingController.js → sendWelcomePack().
 */

const escape = (value: any): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const wrap = (title: string, body: string): string => `
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escape(title)}</title>
  </head>
  <body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:32px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 16px rgba(15,23,42,0.04);">
            <tr>
              <td style="background:linear-gradient(135deg,#2563eb 0%,#0d9488 100%);padding:24px 28px;color:#fff;">
                <div style="font-size:13px;letter-spacing:0.18em;font-weight:700;opacity:0.85;">CORE PRESCRIBING SOLUTIONS</div>
                <div style="font-size:22px;font-weight:800;margin-top:6px;">${escape(title)}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:28px;font-size:14px;line-height:1.65;color:#334155;">
                ${body}
              </td>
            </tr>
            <tr>
              <td style="padding:18px 28px;border-top:1px solid #e2e8f0;background:#f8fafc;font-size:12px;color:#64748b;">
                Core Prescribing Solutions · Intranet · This is an automated message.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;

export interface WelcomePackContext {
  fullName?: string;
  clinicianType?: string;
  contractType?: string;
  opsLeadName?: string;
  supervisorName?: string;
  startDate?: string;
  portalUrl?: string;
}

export interface EmailResult {
  subject: string;
  html: string;
  text: string;
}

/**
 * Welcome pack — sent when a clinician is onboarded.
 *
 * @param {WelcomePackContext} ctx
 */
export const welcomePackTemplate = (ctx: WelcomePackContext = {}): EmailResult => {
  const subject = `Welcome to Core Prescribing Solutions — ${ctx.fullName || ""}`.trim();

  const html = wrap("Welcome to the team", `
    <p>Dear ${escape(ctx.fullName) || "Clinician"},</p>
    <p>
      A warm welcome to <strong>Core Prescribing Solutions</strong>. We are delighted to have you join us
      as a <strong>${escape(ctx.clinicianType || "clinician")}</strong> on the
      <strong>${escape(ctx.contractType || "ARRS")}</strong> contract.
    </p>

    <p style="margin:20px 0 8px;font-weight:700;color:#0f172a;">Your key contacts</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
      <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#64748b;">Operations Lead</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600;">${escape(ctx.opsLeadName) || "TBC"}</td></tr>
      <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#64748b;">Supervisor</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600;">${escape(ctx.supervisorName) || "TBC"}</td></tr>
      <tr><td style="padding:8px 0;color:#64748b;">Start Date</td><td style="padding:8px 0;text-align:right;font-weight:600;">${escape(ctx.startDate) || "TBC"}</td></tr>
    </table>

    <p style="margin:24px 0 8px;font-weight:700;color:#0f172a;">Next steps</p>
    <ol style="padding-left:18px;margin:0 0 18px;">
      <li>Complete your compliance pack (DBS, indemnity, GPhC, ID, right-to-work).</li>
      <li>Sign your contract &amp; return the indemnity declaration.</li>
      <li>We will arrange your smartcard, system access (EMIS / SystmOne / AccuRx) and induction.</li>
      <li>Your supervisor will book your first 1:1 within the first two weeks.</li>
    </ol>

    ${ctx.portalUrl ? `
      <p style="text-align:center;margin:28px 0 8px;">
        <a href="${escape(ctx.portalUrl)}" style="background:#2563eb;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:12px;display:inline-block;">Open Clinician Portal</a>
      </p>
    ` : ""}

    <p style="margin-top:24px;">If anything is unclear, just reply to this email and the operations team will help.</p>
    <p style="margin-top:20px;">Kind regards,<br/><strong>Core Prescribing Solutions — Operations</strong></p>
  `);

  const text = [
    `Welcome to Core Prescribing Solutions, ${ctx.fullName || ""}.`,
    `Role: ${ctx.clinicianType || "clinician"} · Contract: ${ctx.contractType || "ARRS"}.`,
    `Ops Lead: ${ctx.opsLeadName || "TBC"} · Supervisor: ${ctx.supervisorName || "TBC"} · Start: ${ctx.startDate || "TBC"}.`,
    `Next steps: complete compliance pack, sign contract, await smartcard & system access, book first 1:1.`,
    ctx.portalUrl ? `Portal: ${ctx.portalUrl}` : "",
  ].filter(Boolean).join("\n\n");

  return { subject, html, text };
};

export interface MobilisationPlanContext {
  fullName?: string;
  contractType?: string;
  systemsRequired?: string[];
  targetGoLiveDate?: string;
}

/**
 * Mobilisation plan — sent to ops lead when a new clinician is added,
 * or to the clinician with their setup checklist.
 *
 * @param {MobilisationPlanContext} ctx
 */
export const mobilisationPlanTemplate = (ctx: MobilisationPlanContext = {}): EmailResult => {
  const subject = `Mobilisation Plan — ${ctx.fullName || "New Clinician"}`;

  const systems = Array.isArray(ctx.systemsRequired) && ctx.systemsRequired.length
    ? ctx.systemsRequired.map((s) => `<li>${escape(s)}</li>`).join("")
    : `<li>To be confirmed by operations</li>`;

  const html = wrap("Mobilisation Plan", `
    <p>Hi team,</p>
    <p>
      Please find below the mobilisation plan for
      <strong>${escape(ctx.fullName) || "the new clinician"}</strong>
      (<strong>${escape(ctx.contractType || "ARRS")}</strong> contract).
    </p>

    <p style="margin:20px 0 8px;font-weight:700;color:#0f172a;">Target go-live</p>
    <p style="margin:0;">${escape(ctx.targetGoLiveDate) || "TBC — to confirm with PCN/practice"}</p>

    <p style="margin:20px 0 8px;font-weight:700;color:#0f172a;">Systems to provision</p>
    <ul style="padding-left:18px;margin:0 0 18px;">${systems}</ul>

    <p style="margin:20px 0 8px;font-weight:700;color:#0f172a;">Operations checklist</p>
    <ul style="padding-left:18px;margin:0 0 18px;">
      <li>Smartcard request raised</li>
      <li>Indemnity certificate verified</li>
      <li>Compliance pack issued &amp; tracked</li>
      <li>Induction date booked with supervisor</li>
      <li>First 1:1 supervision scheduled</li>
    </ul>

    <p style="margin-top:20px;">Thanks,<br/><strong>CPS Operations</strong></p>
  `);

  const text = [
    `Mobilisation Plan — ${ctx.fullName || "New Clinician"} (${ctx.contractType || "ARRS"})`,
    `Target go-live: ${ctx.targetGoLiveDate || "TBC"}`,
    `Systems: ${(ctx.systemsRequired || []).join(", ") || "TBC"}`,
  ].join("\n\n");

  return { subject, html, text };
};

export default { welcomePackTemplate, mobilisationPlanTemplate };

/** A compliance document was rejected (CMP 02): which one, why, and where to upload it again. */
/* ── Compliance (Module 06) ── */

export const longDate = (day: string | null): string =>
  day ? new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "";

/** "expires in 14 days", "expired yesterday". */
const whenItExpires = (daysLeft: number): string => {
  if (daysLeft === 0) return "expires today";
  if (daysLeft === 1) return "expires tomorrow";
  if (daysLeft === -1) return "expired yesterday";
  return daysLeft > 0 ? `expires in ${daysLeft} days` : `expired ${-daysLeft} days ago`;
};
const withCertificates = (document: string, certificates: string[] = []): string =>
  certificates.length ? `${document} (${certificates.join(", ")})` : document;

/** CMP 07: to the clinician, about one document. */
export const complianceReminderTemplate = (ctx: {
  fullName?: string; document: string; certificates?: string[]; expiryDate: string; daysLeft: number; portalUrl: string;
}): EmailResult => {
  const when = whenItExpires(ctx.daysLeft);
  const name = withCertificates(ctx.document, ctx.certificates);
  const date = `Expiry date: ${longDate(ctx.expiryDate)}.`;
  const subject = `Your ${ctx.document} ${when}`.replace(/\s+/g, " ");
  const html = wrap(ctx.daysLeft < 0 ? "A document has expired" : "A document is about to expire", `
    <p>Dear ${escape(ctx.fullName) || "Clinician"},</p>
    <p>Your <strong>${escape(name)}</strong> ${when}. ${date}</p>
    <p>Please upload the renewed document: <a href="${escape(ctx.portalUrl)}">My certificates</a>.</p>
  `);
  const text = `Dear ${ctx.fullName || "Clinician"},\n\nYour ${name} ${when}. ${date}\n\nPlease upload the renewed document: ${ctx.portalUrl}\n`;
  return { subject, html, text };
};

/** CMP 08: to the ops manager, about one document of one of their staff. The subject has no name: it is kept in the audit log. */
export const complianceAlertTemplate = (ctx: {
  fullName?: string; clinicianName: string; document: string; certificates?: string[]; expiryDate: string; daysLeft: number;
  preStartRequired: boolean; renewalWaiting: boolean; clinicianUrl: string;
}): EmailResult => {
  const when = whenItExpires(ctx.daysLeft);
  const name = withCertificates(ctx.document, ctx.certificates);
  const notes = [
    `Expiry date: ${longDate(ctx.expiryDate)}.`,
    ctx.daysLeft < 0 && ctx.preStartRequired ? "New bookings cannot be confirmed until it is renewed." : "",
    ctx.renewalWaiting ? "A renewal has been uploaded and waits for review." : "",
  ].filter(Boolean).join(" ");
  const subject = `Compliance alert: ${ctx.document} ${when}`.replace(/\s+/g, " ");
  const html = wrap("Compliance alert", `
    <p>Dear ${escape(ctx.fullName) || "colleague"},</p>
    <p>The <strong>${escape(name)}</strong> of <strong>${escape(ctx.clinicianName)}</strong> ${when}. ${notes}</p>
    <p><a href="${escape(ctx.clinicianUrl)}">Open the clinician's compliance</a>.</p>
  `);
  const text = `Dear ${ctx.fullName || "colleague"},\n\nThe ${name} of ${ctx.clinicianName} ${when}. ${notes}\n\n${ctx.clinicianUrl}\n`;
  return { subject, html, text };
};

type SummaryLine = { clinician: string; document: string; expiryDate: string | null };
/** A longer list is cut off here; the link leads to all of them. */
const SUMMARY_LINES = 50;

/** CMP 08: the week for Compliance and Training. */
export const complianceSummaryTemplate = (ctx: {
  fullName?: string; clinicians: number; fullyCompliant: number; overallPercentage: number; missing: number; waitingForReview: number;
  expired: SummaryLine[]; expiring: SummaryLine[]; listUrl: string;
}): EmailResult => {
  const figures: Array<[string, string | number]> = [
    ["Overall compliance", `${ctx.overallPercentage}%`],
    ["Fully compliant clinicians", `${ctx.fullyCompliant} of ${ctx.clinicians}`],
    ["Expired documents", ctx.expired.length],
    ["Documents about to expire", ctx.expiring.length],
    ["Required documents missing", ctx.missing],
    ["Waiting for review", ctx.waitingForReview],
  ];
  const lists: Array<[string, SummaryLine[]]> = [["Expired", ctx.expired], ["About to expire", ctx.expiring]];
  const more = (lines: SummaryLine[]) => (lines.length > SUMMARY_LINES ? `and ${lines.length - SUMMARY_LINES} more` : "");

  const cell = "padding:6px 10px;border-bottom:1px solid #e2e8f0;text-align:left;";
  const listHtml = ([title, lines]: [string, SummaryLine[]]) => !lines.length ? "" : `
    <p style="margin:22px 0 6px;font-weight:700;color:#0f172a;">${title}</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;border-collapse:collapse;">
      ${lines.slice(0, SUMMARY_LINES).map((l) => `<tr><td style="${cell}">${escape(l.clinician)}</td><td style="${cell}">${escape(l.document)}</td><td style="${cell}">${longDate(l.expiryDate)}</td></tr>`).join("")}
    </table>${more(lines) && `<p>${more(lines)}</p>`}`;
  const listText = ([title, lines]: [string, SummaryLine[]]) => !lines.length ? "" :
    `\n${title}:\n${lines.slice(0, SUMMARY_LINES).map((l) => `- ${l.clinician}: ${l.document}, ${longDate(l.expiryDate)}\n`).join("")}${more(lines) && `${more(lines)}\n`}`;

  const html = wrap("Weekly compliance summary", `
    <p>Dear ${escape(ctx.fullName) || "colleague"},</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
      ${figures.map(([label, value]) => `<tr><td style="${cell}">${label}</td><td style="${cell}font-weight:700;">${value}</td></tr>`).join("")}
    </table>
    ${lists.map(listHtml).join("")}
    <p><a href="${escape(ctx.listUrl)}">Open the compliance list</a>.</p>
  `);
  const text = `Dear ${ctx.fullName || "colleague"},\n\n${figures.map(([label, value]) => `${label}: ${value}\n`).join("")}${lists.map(listText).join("")}\n${ctx.listUrl}\n`;
  return { subject: "Weekly compliance summary", html, text };
};

/** Training and supervision (Module 07): one or more records of the same kind. The subject has no name: it is kept in the audit log. */
export const trainingNoticeTemplate = (ctx: { fullName?: string; subject: string; intro: string; lines: string[]; note?: string; url: string }): EmailResult => {
  const { subject, intro, note = "" } = ctx;
  const more = ctx.lines.length > SUMMARY_LINES ? `and ${ctx.lines.length - SUMMARY_LINES} more` : "";
  const lines = [...ctx.lines.slice(0, SUMMARY_LINES), more].filter(Boolean);
  const html = wrap(subject, `
    <p>Dear ${escape(ctx.fullName) || "colleague"},</p>
    <p>${escape(intro)}</p>
    <ul style="padding-left:18px;margin:0 0 18px;">${lines.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>
    ${note && `<p>${escape(note)}</p>`}
    <p><a href="${escape(ctx.url)}">Open the intranet</a>.</p>
  `);
  const text = `Dear ${ctx.fullName || "colleague"},\n\n${intro}\n${lines.map((line) => `- ${line}\n`).join("")}${note && `\n${note}\n`}\n${ctx.url}\n`;
  return { subject, html, text };
};

export const complianceRejectedTemplate = (ctx: { fullName?: string; document: string; reason: string; portalUrl: string }): EmailResult => {
  const subject = `Compliance document rejected: ${ctx.document}`.replace(/\s+/g, " ");
  const html = wrap("A document needs your attention", `
    <p>Dear ${escape(ctx.fullName) || "Clinician"},</p>
    <p>Your document <strong>${escape(ctx.document)}</strong> was reviewed and rejected, for this reason:</p>
    <p style="padding:12px 16px;border-left:4px solid #dc2626;background:#fef2f2;color:#7f1d1d;white-space:pre-line;">${escape(ctx.reason)}</p>
    <p>Please upload it again: <a href="${escape(ctx.portalUrl)}">My certificates</a>.</p>
  `);
  const text = `Dear ${ctx.fullName || "Clinician"},\n\nYour document "${ctx.document}" was reviewed and rejected, for this reason:\n\n${ctx.reason}\n\nPlease upload it again: ${ctx.portalUrl}\n`;
  return { subject, html, text };
};
