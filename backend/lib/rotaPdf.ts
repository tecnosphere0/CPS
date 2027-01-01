/**
 * Module 05 ROT 03 — the PDF of a client's month. §10 pt14: it lists the clinician's name, the dates and the
 * times, and nothing else.
 */
import PDFDocument from "pdfkit";

export interface RotaPdfRow { date: string; start_time: string | null; end_time: string | null; clinician_name: string }

const COLUMNS = [{ title: "Date", x: 50, width: 150 }, { title: "Time", x: 200, width: 110 }, { title: "Clinician", x: 310, width: 235 }];
const ROW = 20;

export const monthName = (month: number, year: number): string =>
  new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(year, month - 1, 1));

const longDate = (date: string): string =>
  new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

const times = (r: RotaPdfRow): string => (r.start_time && r.end_time ? `${r.start_time.slice(0, 5)} to ${r.end_time.slice(0, 5)}` : "All day");

const WITHOUT_ACCENT: Record<string, string> = { ł: "l", Ł: "L", đ: "d", Đ: "D", ı: "i", ħ: "h", Ħ: "H" };

/** The standard font of a PDF has the letters of Western Europe. Of another letter the accent is left out, so that the name stays readable. */
export const printable = (text: string): string =>
  [...text.normalize("NFC")].map((c) => {
    if (c.charCodeAt(0) <= 0xff || "ŠšŽžŒœŸ–—‘’“”€".includes(c)) return c;
    const plain = WITHOUT_ACCENT[c] ?? c.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    return plain.charCodeAt(0) <= 0xff ? plain : "?";
  }).join("");

export function rotaPdf(clientName: string, month: number, year: number, rows: RotaPdfRow[]): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: `Rota ${monthName(month, year)}` } });
  const parts: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (part: Buffer) => parts.push(part));
    doc.on("end", () => resolve(Buffer.concat(parts)));
    doc.on("error", reject);
  });

  doc.font("Helvetica-Bold").fontSize(16).text(printable(`Rota for ${monthName(month, year)}`), 50, 50);
  doc.font("Helvetica").fontSize(11).text(printable(clientName), { width: 495 });
  let y = doc.y + 15;

  const line = (values: string[], bold = false) => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(10);
    COLUMNS.forEach(({ x, width }, i) => doc.text(printable(values[i]), x, y, { width: width - 8, height: ROW - 6, ellipsis: true, lineBreak: false }));
    doc.moveTo(50, y + ROW - 6).lineTo(545, y + ROW - 6).lineWidth(0.5).strokeColor("#d1d5db").stroke();
    y += ROW;
  };
  const header = () => line(COLUMNS.map((c) => c.title), true);
  header();
  for (const row of rows) {
    if (y + ROW > doc.page.height - 50) {
      doc.addPage();
      y = 50;
      header();
    }
    line([longDate(row.date), times(row), row.clinician_name]);
  }
  if (rows.length === 0) line(["No shifts are booked", "", ""]);
  doc.end();
  return done;
}
