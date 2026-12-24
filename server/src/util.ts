import crypto from "node:crypto";

export const nowIso = () => new Date().toISOString();
export const sha1 = (s: string | Buffer) => crypto.createHash("sha1").update(s).digest("hex");
export const sha256 = (s: string | Buffer) => crypto.createHash("sha256").update(s).digest("hex");
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const round7 = (n: number) => Math.round(n * 1e7) / 1e7;
export const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Run fn over items with at most `n` in flight; preserves result order. */
export async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Deterministic PRNG (mulberry32) seeded from a string. */
export function seeded(seed: string) {
  let a = 2166136261;
  for (let i = 0; i < seed.length; i++) { a ^= seed.charCodeAt(i); a = Math.imul(a, 16777619); }
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
