/**
 * lib/fileLinks.ts: a stored file is opened in two steps (CMP 11, TRN 12). A checked request returns a link; the
 * link carries a signed token for one file and one user, works for a short time, and is only accepted together with
 * that user's session. The callers decide who may open what, and write each opening to their access log.
 */
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { Response } from "express";
import { detectFileSignature } from "../middleware/upload.js";

/** A key for each kind of link, so that one is never accepted as another or as a session token. */
const keyFor = (kind: string) => crypto.createHmac("sha256", String(process.env.JWT_SECRET)).update(kind).digest("hex");

export const signLink = (kind: string, link: object, seconds: number): string =>
  jwt.sign({ ...link }, keyFor(kind), { algorithm: "HS256", expiresIn: seconds });

/** The link, or null when it is not genuine or its time is over. */
export function readLink<T>(kind: string, token: string): T | null {
  try {
    return jwt.verify(token, keyFor(kind), { algorithms: ["HS256"] }) as unknown as T;
  } catch {
    return null;
  }
}

const SHOWN_IN_BROWSER = ["application/pdf", "image/png", "image/jpeg"];

/** Sends a file under the name it was uploaded with; the browser shows only the types that cannot run anything. */
export function sendFile(res: Response, file: Buffer, fileName: string, download = false): void {
  const type = detectFileSignature(file, fileName)?.mime ?? "application/octet-stream";
  const place = !download && SHOWN_IN_BROWSER.includes(type) ? "inline" : "attachment";
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Disposition",
    `${place}; filename="${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(fileName).replace(/['()*]/g, (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.send(file);
}
