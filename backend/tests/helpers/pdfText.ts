import { inflateSync } from "zlib";

/** The text of a PDF made with one of the standard fonts, without the spaces, in the order in which it was written. */
export function pdfText(pdf: Buffer): string {
  let text = "";
  for (let at = pdf.indexOf("stream\n"); at !== -1; at = pdf.indexOf("stream\n", at + 1)) {
    if (pdf.subarray(at - 3, at).toString() === "end") continue;
    const end = pdf.indexOf("endstream", at);
    let content = "";
    try { content = inflateSync(pdf.subarray(at + 7, end)).toString("latin1"); } catch { continue; }
    for (const [, shown] of content.matchAll(/\[(.*?)\]\s*TJ/gs)) {
      for (const [, hex] of shown.matchAll(/<([0-9a-f]*)>/gi)) text += Buffer.from(hex, "hex").toString("latin1");
    }
  }
  return text.replace(/\s+/g, "");
}
