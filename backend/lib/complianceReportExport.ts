/** lib/complianceReportExport.ts: the compliance report as CSV and as PDF (CMP 09), from the same data as the screen. */
import PDFDocument from "pdfkit";
import type { ComplianceReport } from "./complianceReport.js";

const longDate = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const STATUS_WORDS: Record<string, string> = { uploaded: "waiting for review" };
/** "DBS: expired on 3 January 2027", "Passport: missing". */
const shortfallText = ({ document, status, expiryDate }: { document: string; status: string; expiryDate: string | null }): string =>
  `${document}: ${STATUS_WORDS[status] ?? status}${status === "expired" && expiryDate ? ` on ${longDate(expiryDate)}` : ""}`;

/** The lines above the lists: which clinicians the report is about, and the totals. */
function heading(report: ComplianceReport): Array<[string, string]> {
  const { opsManager, client, clinicianType, document, search } = report.filters;
  const filters = ([["Ops manager", opsManager], ["Client", client], ["Clinician type", clinicianType], ["Document", document], ["Name contains", search]] as Array<[string, string | null]>)
    .filter((f): f is [string, string] => Boolean(f[1]));
  return [
    ["Date", longDate(report.asOf)], ...filters,
    ["Overall compliance", `${report.overallPercentage}%`],
    ["Fully compliant clinicians", `${report.fullyCompliantCount} of ${report.totalClinicians}`],
  ];
}

/** Quoted where needed. A value that a spreadsheet would run as a formula gets an apostrophe in front. */
const csvValue = (value: any): string => {
  const text = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function reportCsv(report: ComplianceReport): string {
  const row = (compliant: string) => (r: any) =>
    [r.fullName, r.clinicianType, r.opsLeadName, compliant, `${r.percentage}%`, r.valid, r.required, r.shortfalls.map(shortfallText).join("; ")];
  const lines = [
    ["Compliance report"], ...heading(report), [],
    ["Clinician", "Type", "Ops manager", "Fully compliant", "Compliance", "Valid documents", "Required documents", "Missing, rejected or expired"],
    ...report.fullyCompliant.map(row("Yes")), ...report.notCompliant.map(row("No")),
  ];
  // The mark at the start tells Excel that the file is UTF-8.
  return `\uFEFF${lines.map((line) => line.map(csvValue).join(",")).join("\r\n")}\r\n`;
}

const WITHOUT_ACCENT: Record<string, string> = { ł: "l", Ł: "L", đ: "d", Đ: "D", ı: "i", ħ: "h", Ħ: "H" };
/** The standard fonts of a PDF have the letters of Western Europe. Of another letter the accent is left out. */
const printable = (text: any): string =>
  [...String(text ?? "").normalize("NFC")].map((c) => {
    if (c.charCodeAt(0) <= 0xff || "ŠšŽžŒœŸ–—‘’“”€".includes(c)) return c;
    const plain = WITHOUT_ACCENT[c] ?? c.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    return plain.charCodeAt(0) <= 0xff ? plain : "?";
  }).join("");

interface Column { title: string; width: number; value: (row: any) => string }
const PERSON: Column[] = [
  { title: "Clinician", width: 125, value: (r) => r.fullName },
  { title: "Type", width: 65, value: (r) => r.clinicianType },
  { title: "Ops manager", width: 100, value: (r) => r.opsLeadName },
  { title: "Compliance", width: 65, value: (r) => `${r.percentage}%` },
];
const SHORTFALLS: Column = { title: "Missing, rejected or expired", width: 140, value: (r) => r.shortfalls.map(shortfallText).join("\n") };

export function reportPdf(report: ComplianceReport): Promise<Buffer> {
  const [LEFT, GAP] = [50, 8];
  const doc = new PDFDocument({ size: "A4", margin: LEFT, info: { Title: "Compliance report" }, lang: "en-GB" });
  const parts: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (part: Buffer) => parts.push(part));
    doc.on("end", () => resolve(Buffer.concat(parts)));
    doc.on("error", reject);
  });
  const bottom = doc.page.height - LEFT;
  const font = (bold: boolean, size = 9) => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);

  font(true, 16).fillColor("#0f172a").text("Compliance report", LEFT, LEFT);
  doc.moveDown(0.5);
  for (const [label, value] of heading(report)) {
    font(true, 10).text(`${label}: `, { continued: true });
    font(false, 10).text(printable(value));
  }

  const table = (title: string, rows: any[], columns: Column[]) => {
    doc.moveDown(1.5);
    if (doc.y > bottom - 80) doc.addPage();
    font(true, 12).text(`${title} (${rows.length})`, LEFT, doc.y);
    let y = doc.y + 6;
    const line = (values: string[], bold = false) => {
      font(bold);
      const height = Math.max(...values.map((v, i) => doc.heightOfString(v || " ", { width: columns[i].width - GAP })));
      if (y + height + 8 > bottom && !bold) {
        doc.addPage();
        y = LEFT;
        line(columns.map((c) => c.title), true);
        font(false);
      }
      let x = LEFT;
      values.forEach((v, i) => { doc.text(v, x, y, { width: columns[i].width - GAP }); x += columns[i].width; });
      y += height + 4;
      doc.moveTo(LEFT, y).lineTo(545, y).lineWidth(0.5).strokeColor("#cbd5e1").stroke();
      y += 4;
    };
    line(columns.map((c) => c.title), true);
    for (const row of rows) line(columns.map((c) => printable(c.value(row))));
    if (!rows.length) line(["None", ...columns.slice(1).map(() => "")]);
    doc.y = y;
  };
  table("Not fully compliant", report.notCompliant, [...PERSON, SHORTFALLS]);
  table("Fully compliant", report.fullyCompliant, PERSON);
  doc.end();
  return done;
}
