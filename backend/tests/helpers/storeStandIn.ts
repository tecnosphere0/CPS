import http from "http";
// The library that the Blob client makes its requests with.
// @ts-ignore a dependency of @vercel/blob
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from "undici";

const BLOB_HOST = "https://store.private.blob.vercel-storage.com";

/**
 * A private object store on this computer, for the real S3 and Vercel Blob clients: it keeps what is sent to it and, like
 * the real ones, answers 403 to anybody who shows no credentials, whatever address they have.
 */
export async function startStoreStandIn() {
  const objects = new Map<string, Buffer>();
  const refusedPublic: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c)).on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url!, "http://store");
      const answer = (status: number, content: Buffer | string = "", type = "application/json") => { res.writeHead(status, { "content-type": type }); res.end(content); };
      const auth = String(req.headers.authorization ?? "");
      if (!auth.startsWith("AWS4-HMAC-SHA256 ") && !auth.startsWith("Bearer vercel_blob_")) {
        return answer(403, "<Error><Code>AccessDenied</Code></Error>", "application/xml");
      }
      if (url.pathname === "/api/delete") {
        for (const key of JSON.parse(body.toString()).urls) objects.delete(key);
        return answer(200, "{}");
      }
      if (url.pathname.startsWith("/api")) { // Vercel Blob: put
        const key = url.searchParams.get("pathname")!;
        if (req.headers["x-vercel-blob-access"] !== "private") { refusedPublic.push(key); return answer(400, JSON.stringify({ error: { code: "bad_request", message: "private store" } })); }
        objects.set(key, body);
        return answer(200, JSON.stringify({ url: `https://store.private.blob.vercel-storage.com/${key}`, downloadUrl: "", pathname: key, contentType: req.headers["x-content-type"], contentDisposition: "", etag: "1" }));
      }
      const key = url.pathname.replace(/^\/[^/]+\//, "");
      if (req.method === "PUT") { objects.set(key, body); return answer(200); }
      if (req.method === "DELETE") { objects.delete(key); return answer(204); }
      const found = objects.get(key);
      return found ? answer(200, found, "application/octet-stream") : answer(404, "<Error><Code>NoSuchKey</Code></Error>", "application/xml");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as any).port}`;

  // The Blob client reads from a fixed host; those requests come here, and no other leaves this computer.
  const usual = getGlobalDispatcher();
  class ToStandIn extends Agent {
    dispatch(options: any, handler: any) {
      const origin = String(options.origin);
      if (origin !== BLOB_HOST && !origin.startsWith("http://127.0.0.1:")) throw new Error(`A test tried to reach ${origin}`);
      return super.dispatch(origin === BLOB_HOST ? { ...options, origin: address, path: `/blob${options.path}` } : options, handler);
    }
  }
  setGlobalDispatcher(new ToStandIn());

  return {
    address, objects, refusedPublic,
    stop: async () => { setGlobalDispatcher(usual); server.closeAllConnections(); await new Promise((done) => server.close(done)); },
  };
}
