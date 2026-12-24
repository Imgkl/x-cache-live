/** Brotli or gzip for text answers (JSON, JS, CSS, HTML, SVG). Pictures, video and the live event stream pass untouched.
 *  Anything with an ETag is compressed once and kept, so the library and the app's own files cost nothing on repeat. */
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { MiddlewareHandler } from "hono";

const br = promisify(zlib.brotliCompress), gz = promisify(zlib.gzip);
const TEXT = /^(text\/(?!event-stream)|application\/(json|javascript|manifest\+json|xml)|image\/svg\+xml)/i;
const MIN = 1024, KEEP = 60;

export function compress(): MiddlewareHandler {
  const kept = new Map<string, Buffer>();
  return async (c, next) => {
    await next();
    const res = c.res, h = res.headers;
    if (res.status !== 200 || !res.body || c.req.method === "HEAD" || h.has("content-encoding") || h.has("content-range") || !TEXT.test(h.get("content-type") ?? "")) return;
    const accept = c.req.header("accept-encoding") ?? "";
    const enc = /\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : null;
    const raw: Buffer = Buffer.from(await res.arrayBuffer());
    let out: Buffer = raw;
    if (enc && raw.length >= MIN) {
      const tag = h.get("etag"), key = tag ? `${enc}|${c.req.path}|${tag}` : null;
      const hit = key ? kept.get(key) : undefined;
      // files that never change are worth the slower, tighter setting
      const quality = /immutable/.test(h.get("cache-control") ?? "") ? 9 : 4;
      out = hit ?? (enc === "br" ? await br(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }) : await gz(raw, { level: 6 }));
      if (key && !hit) { kept.set(key, out); if (kept.size > KEEP) kept.delete(kept.keys().next().value!); }
    }
    const headers = new Headers(h);
    headers.set("Vary", h.get("vary") ? `${h.get("vary")}, Accept-Encoding` : "Accept-Encoding");
    if (out !== raw) { headers.set("Content-Encoding", enc!); headers.delete("accept-ranges"); }
    headers.set("Content-Length", String(out.length));
    c.res = undefined; // a plain assignment would copy the old headers back in
    c.res = new Response(new Uint8Array(out), { status: 200, headers });
  };
}
