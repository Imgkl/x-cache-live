/**
 * Which MCP version a request speaks. 2026-07-28 has no opening handshake: every request says its version, in a header
 * and in params._meta, and the two must agree. Older versions open with "initialize". POST /mcp answers both.
 */
export const MODERN = ["2026-07-28"];
export const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/** Newest first. */
export const MCP_PROTOCOLS = [...MODERN, ...LEGACY];

export type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };
export type RpcError = { code: number; message: string; data?: unknown };
/** Codes this revision defines; the rest are JSON-RPC's own. */
export const HEADER_MISMATCH = -32020, UNSUPPORTED_VERSION = -32022, INVALID_REQUEST = -32600, NO_METHOD = -32601, INVALID_PARAMS = -32602;

const META = "io.modelcontextprotocol/";
export const SERVER_INFO = META + "serverInfo";
const NAMED: Record<string, "name" | "uri"> = { "tools/call": "name", "prompts/get": "name", "resources/read": "uri" };
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Mcp-Name may arrive as =?base64?…?= when the name isn't plain ASCII. */
export function headerText(v: string) {
  const m = /^=\?base64\?(.*)\?=$/s.exec(v);
  return m ? Buffer.from(m[1], "base64").toString("utf8") : v;
}

/** What the caller calls itself (2026-07-28 says so in every request). */
function clientName(meta: unknown): string | null {
  const i = isObject(meta) ? meta[META + "clientInfo"] : null;
  return isObject(i) && typeof i.name === "string" && i.name ? `${i.name}${typeof i.version === "string" && i.version ? `/${i.version}` : ""}`.slice(0, 120) : null;
}

/** The version rules for one request: how to answer it, or the error to send back (always with HTTP 400). */
export function readVersion(header: (name: string) => string | undefined, m: Rpc): { modern: boolean; client: string | null } | { error: RpcError } {
  const no = (code: number, message: string, data?: unknown) => ({ error: { code, message, ...(data ? { data } : {}) } });
  const unsupported = (requested: unknown) => no(UNSUPPORTED_VERSION, "Unsupported protocol version", { supported: MCP_PROTOCOLS, requested });
  const old = { modern: false, client: null };
  const meta = m.params?._meta, said = isObject(meta) ? meta[META + "protocolVersion"] : undefined, head = header("mcp-protocol-version");

  if (said === undefined) {
    if (m.method === "initialize") return old; // the version is agreed in its answer
    if (head === undefined || LEGACY.includes(head)) return old;
    return MODERN.includes(head) ? no(INVALID_PARAMS, `Missing ${META}protocolVersion in params._meta`) : unsupported(head);
  }
  if (typeof said !== "string") return no(INVALID_PARAMS, `${META}protocolVersion must be a string`);
  if (head === undefined) return no(HEADER_MISMATCH, "Missing MCP-Protocol-Version header");
  if (head !== said) return no(HEADER_MISMATCH, `MCP-Protocol-Version header '${head}' does not match '${said}' in the body`);
  if (LEGACY.includes(said)) return old;
  if (!MODERN.includes(said)) return unsupported(said);

  const method = header("mcp-method");
  if (method === undefined) return no(HEADER_MISMATCH, "Missing Mcp-Method header");
  if (method !== m.method) return no(HEADER_MISMATCH, `Mcp-Method header '${method}' does not match '${m.method}' in the body`);
  const key = NAMED[m.method];
  if (key) {
    const name = header("mcp-name"), want = m.params?.[key];
    if (name === undefined) return no(HEADER_MISMATCH, "Missing Mcp-Name header");
    if (headerText(name) !== want) return no(HEADER_MISMATCH, `Mcp-Name header '${name}' does not match '${want}' in the body`);
  }
  if (!isObject(meta[META + "clientCapabilities"])) return no(INVALID_PARAMS, `Missing ${META}clientCapabilities in params._meta`);
  return { modern: true, client: clientName(meta) };
}
