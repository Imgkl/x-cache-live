import fs from "node:fs";
import path from "node:path";
import { registerSecretValues } from "./log.js";

export type XTokens = { access_token: string; refresh_token?: string; expires_at: string; scope?: string };
export type SecretsFile = {
  x_client_id?: string;
  x_tokens?: XTokens;
  openai_api_key?: string;
  gemini_api_key?: string;
  typesafe_api_key?: string;
  /** update 5, optional: an OpenAI *admin* key, used only for GET /v1/organization/costs (Credits card). */
  openai_admin_key?: string;
  /** read-only MCP endpoint token; the endpoint is off while this is unset */
  mcp_token?: string;
  /** one token per agent since update 6, as hashes (mcp/tokens.ts) */
  mcp_tokens?: McpToken[];
  /** signs shared-post links (/p/<id>/<sig>/); made on first share */
  share_secret?: string;
  /** the app login: scrypt hash only, never the password */
  login?: Login;
};
export type McpToken = { id: string; name: string; hash: string; last4: string; created_at: string };
export type Login = { username: string; salt: string; hash: string; updated_at: string };
export const SECRET_NAMES = ["x_client_id", "openai_api_key", "gemini_api_key", "typesafe_api_key"] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

/**
 * data/secrets.json is the ONLY place keys live (spec §14). Mode 0600, atomic writes
 * (tmp → fsync → rename), re-chmodded on every write. Values never leave this module
 * except to the provider clients that need them.
 */
export class Secrets {
  readonly file: string;
  private cache: SecretsFile | null = null;
  constructor(dataDir: string) {
    this.file = path.join(dataDir, "secrets.json");
    this.read();
  }
  read(): SecretsFile {
    if (this.cache) return this.cache;
    let data: SecretsFile = {};
    try { data = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { data = {}; }
    if (fs.existsSync(this.file)) try { fs.chmodSync(this.file, 0o600); } catch { /* ignore */ }
    this.cache = data;
    this.register();
    return data;
  }
  private register() {
    const d = this.cache || {};
    registerSecretValues([d.x_client_id, d.openai_api_key, d.gemini_api_key, d.typesafe_api_key, d.openai_admin_key, d.mcp_token, d.share_secret,
      d.x_tokens?.access_token, d.x_tokens?.refresh_token].filter(Boolean) as string[]);
  }
  write(next: SecretsFile) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + `.tmp-${process.pid}-${Date.now()}`;
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeSync(fd, JSON.stringify(next, null, 2));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.file);
    fs.chmodSync(this.file, 0o600);
    this.cache = next;
    this.register();
  }
  get(name: SecretName): string | undefined {
    const v = this.read()[name];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  }
  set(name: SecretName, value: string) {
    const d = { ...this.read() } as SecretsFile;
    (d as Record<string, unknown>)[name] = value.trim();
    // a new client id invalidates the old tokens
    if (name === "x_client_id" && this.read().x_client_id !== value.trim()) delete d.x_tokens;
    this.write(d);
  }
  delete(name: SecretName) {
    const d = { ...this.read() } as SecretsFile;
    delete (d as Record<string, unknown>)[name];
    if (name === "x_client_id") delete d.x_tokens;
    this.write(d);
  }
  /** Optional extra keys outside SECRET_NAMES (no Test button, no status banner). */
  getExtra(name: "openai_admin_key" | "mcp_token" | "share_secret"): string | undefined {
    const v = this.read()[name];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  }
  setExtra(name: "openai_admin_key" | "mcp_token" | "share_secret", value: string | null) {
    const d = { ...this.read() } as SecretsFile;
    if (value && value.trim()) d[name] = value.trim(); else delete d[name];
    this.write(d);
  }
  mcpTokens(): McpToken[] { const t = this.read().mcp_tokens; return Array.isArray(t) ? t : []; }
  setMcpTokens(list: McpToken[]) {
    const d = { ...this.read() };
    if (list.length) d.mcp_tokens = list; else delete d.mcp_tokens;
    this.write(d);
  }
  login(): Login | undefined { return this.read().login; }
  setLogin(l: Login | undefined) {
    const d = { ...this.read() };
    if (l) d.login = l; else delete d.login;
    this.write(d);
  }
  tokens(): XTokens | undefined { return this.read().x_tokens; }
  setTokens(t: XTokens | undefined) {
    const d = { ...this.read() };
    if (t) d.x_tokens = t; else delete d.x_tokens;
    this.write(d);
  }
  /** Public status only: never the value. */
  status(name: SecretName) {
    const v = this.get(name);
    return { set: !!v, last4: v ? v.slice(-4) : null };
  }
}
