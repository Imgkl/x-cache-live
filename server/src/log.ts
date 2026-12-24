import fs from "node:fs";
import path from "node:path";

/** Redacts anything that looks like a credential before it reaches stdout or data/logs. */
const PATTERNS: [RegExp, string][] = [
  [/(authorization\s*[:=]\s*)(bearer\s+)?[^\s,"']+/gi, "$1[redacted]"],
  [/(x-goog-api-key\s*[:=]\s*)[^\s,"']+/gi, "$1[redacted]"],
  [/\bsk-[A-Za-z0-9_\-]{6,}/g, "sk-[redacted]"],
  [/\bAIza[0-9A-Za-z_\-]{10,}/g, "AIza[redacted]"],
  [/("?(access_token|refresh_token|api_key|client_secret|code_verifier)"?\s*[:=]\s*"?)[^"\s,&]+/gi, "$1[redacted]"],
  [/([?&](code|code_verifier|key|access_token|refresh_token)=)[^&\s"]+/gi, "$1[redacted]"],
];

let extraSecrets: string[] = [];
/** Exact secret values to scrub (registered by secrets.ts whenever the file changes). */
export function registerSecretValues(values: string[]) {
  extraSecrets = values.filter((v) => typeof v === "string" && v.length >= 6);
}

export function redact(s: string): string {
  let out = s;
  for (const v of extraSecrets) out = out.split(v).join("[redacted]");
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export class Logger {
  private file?: string;
  constructor(dataDir?: string, private quiet = false) {
    if (dataDir) {
      const dir = path.join(dataDir, "logs");
      fs.mkdirSync(dir, { recursive: true });
      this.file = path.join(dir, "app.log");
    }
  }
  private write(level: string, msg: string, extra?: unknown) {
    const line = redact(`${new Date().toISOString()} ${level} ${msg}${extra !== undefined ? " " + safeJson(extra) : ""}`);
    if (!this.quiet) (level === "ERROR" ? console.error : console.log)(line);
    if (this.file) try { fs.appendFileSync(this.file, line + "\n"); } catch { /* ignore */ }
  }
  info(msg: string, extra?: unknown) { this.write("INFO", msg, extra); }
  warn(msg: string, extra?: unknown) { this.write("WARN", msg, extra); }
  error(msg: string, extra?: unknown) { this.write("ERROR", msg, extra); }
}

function safeJson(v: unknown) {
  if (v instanceof Error) return v.message;
  try { return JSON.stringify(v); } catch { return String(v); }
}
