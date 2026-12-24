/** Settings (#settings, §13.5): Connections, Classifier, Rules, Folders, Schedule, Diagnostics, Archive, Data. */
import { reasonFor } from "../lib/reasons";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Check, ChevronDown, Copy, ExternalLink, FolderTree, ListChecks, Plus, RotateCcw, Tags, Trash2 } from "lucide-react";
import { api, ApiError, ago, exactTime, usd, type KeyState } from "../lib/api";
import type { Live } from "../hooks/useLive";
import type { Item } from "../types";
import { cn, visualOf } from "../lib/utils";
import { Btn, Dialog, Dot, Field, Page, Select, inputCls, Toast } from "../components/ui";
import { RetagDialog, useStart } from "../components/Sync";
import { copyText } from "../lib/clipboard";

type SettingsT = {
  thresholds: { luna_min_p: number; jev_min_p: number; knn_min_share: number; knn_k: number; examples_n: number };
  policy_mode: "auto" | "logprobs" | "nologprobs"; policy_mode_effective: string; logprobs_supported: boolean | null;
  unsure_mode?: "file_best_guess" | "to_sort";
  schedule_minutes?: number;
  decision_model: string; decision_engine?: "v1" | "v2"; decision_reasoning?: "none" | "low" | "medium"; decision_images?: boolean; decision_guide?: boolean; decision_user_examples?: boolean; decision_models?: string[];
  luna_image_detail: "high" | "low"; schedule_hours: number; budget_monthly_usd: number; public_base_url: string; tag_min_p: number;
  taxonomy_version: number; diagnostics: Record<string, { at: string; ok: boolean; detail: string }>; latest_eval: { dir: string; at: string } | null;
};
type Rule = { id: string; when: { author?: string; domain?: string; keyword?: string }; folder: string; enabled?: boolean; note?: string; suggested?: boolean };
type FolderX = { slug: string; name: string; description: string; typical: string; not_for?: string; count: number; origin: string; covers?: string[]; tag_info?: { label: string; derived: string; enabled: boolean; custom: boolean } | null };

// Most-used first; Diagnostics (one-off checks) last. Rules live in Classifier, the Archive in Data.
const SECTIONS = [["connections", "Connections"], ["schedule", "Schedule"], ["mcp", "MCP for agents"], ["login", "Login"], ["classifier", "Classifier"], ["folders", "Folders"], ["data", "Data and archive"], ["diagnostics", "Diagnostics"]] as const;
type SecId = (typeof SECTIONS)[number][0];
type Meta = { summary: string; attention: boolean };

/* Accordion state: healthy sections start collapsed with a one-line summary; sections needing attention start open and float
 * to the top. The user's choice is remembered per section (localStorage) for as long as the section's health stays the same. */
const LS = "xc.settings.sections";
type Stored = Record<string, { open: boolean; attention: boolean }>;
const readLS = (): Stored => { try { return JSON.parse(localStorage.getItem(LS) || "{}"); } catch { return {}; } };
const SecCtx = createContext<{ meta: Partial<Record<SecId, Meta>>; isOpen: (id: SecId) => boolean; setOpen: (id: SecId, v: boolean) => void; refresh: () => void }>(null!);

function useMeta(live: Live, s: SettingsT | null, tick: number) {
  const [x, setX] = useState<{ rules?: { enabled?: boolean }[]; folders?: FolderX[]; diags?: { id: string; last: { ok: boolean } | null }[]; archive?: number; learned?: number; mcp?: { enabled: boolean; calls: number; last_at: string | null }; me?: string | null; rec?: SettingsT["thresholds"] | null }>({});
  useEffect(() => {
    const get = <T,>(p: string) => api<T>("GET", p).catch(() => undefined);
    void Promise.all([get<{ rules: { enabled?: boolean }[] }>("/api/rules"), get<FolderX[]>("/api/folders"), get<{ id: string; last: { ok: boolean } | null }[]>("/api/diagnostics"), get<unknown[]>("/api/archive"),
      get<{ learned: unknown[] }>("/api/guide"), get<any>("/api/eval/latest"), get<{ enabled: boolean }>("/api/mcp"), get<{ total: number; last_at: string | null }>("/api/mcp/usage"),
      get<{ username: string | null }>("/api/auth/me")])
      .then(([r, f, dg, a, g, e, mc, mu, me]) => setX({ me: me?.username, rules: r?.rules, folders: f, diags: dg, archive: a?.length, learned: g?.learned.length, rec: e?.report?.recommended?.thresholds ?? null,
        mcp: mc ? { enabled: mc.enabled, calls: mu?.total ?? 0, last_at: mu?.last_at ?? null } : undefined }));
  }, [live.lastRun?.id, tick, s?.taxonomy_version]);
  const st = live.status;
  const m: Partial<Record<SecId, Meta>> = {};
  if (st) {
    const keys = [st.keys.x_connected ? st.keys.x_client_id : { ...st.keys.x_client_id, set: false }, st.keys.openai, st.keys.gemini, st.keys.typesafe];
    const on = keys.filter((k) => k.set).length, failed = keys.filter((k) => k.set && k.ok === false).length, untested = keys.filter((k) => k.set && k.ok == null).length;
    m.connections = { summary: `${on} of 4 connected · ${failed ? `${failed} test${failed > 1 ? "s" : ""} failed` : untested ? `${untested} not tested` : "all tests passed"}`, attention: on < 4 || failed > 0 };
    const seed = st.seed_setup;
    if (s) {
      const t = s.thresholds;
      const applied = x.rec ? x.rec.jev_min_p === t.jev_min_p : undefined;
      m.classifier = {
        summary: !seed.done ? "Seed not prepared yet" : `${s.decision_engine === "v2" ? `Judge ${s.decision_model}` : `Letter ${s.decision_model}`} · files silently at Jev ≥ ${t.jev_min_p}${x.learned != null ? ` · ${x.learned} learned rules` : ""}${x.rules?.length ? ` · ${x.rules.filter((r) => r.enabled !== false).length} author rules` : ""}${!s.latest_eval ? " · no accuracy test yet" : applied === false ? " · recommended gate not in use" : ""}`,
        attention: !seed.done,
      };
      const mins = s.schedule_minutes ?? s.schedule_hours * 60;
      m.schedule = { summary: `${mins ? `Every ${everyLabel(mins)}` : "Off"} · ${usd(st.month_cost_usd, 2)} of $${s.budget_monthly_usd} this month`, attention: st.schedule?.paused === "budget" };
    }
  }
  if (x.folders) m.folders = { summary: `${x.folders.length} folders · ${x.folders.reduce((n, f) => n + f.count, 0)} posts`, attention: false };
  // V1 (Luna logprobs) "fails" by design: the app runs without them. Only other failures count, and they never float the section.
  if (x.diags) { const run = x.diags.filter((d) => d.last).length, bad = x.diags.filter((d) => d.last && !d.last.ok && d.id !== "v1").length; m.diagnostics = { summary: `${run} of ${x.diags.length} checks run${bad ? ` · ${bad} failed` : run ? " · all fine" : ""}`, attention: false }; }
  if (x.mcp) m.mcp = { summary: x.mcp.enabled ? `On · ${x.mcp.calls} call${x.mcp.calls === 1 ? "" : "s"} in 30 days${x.mcp.last_at ? ` · last ${ago(x.mcp.last_at)}` : ""}` : "Off · read-only access for your agents", attention: false };
  if (x.me !== undefined) m.login = { summary: x.me ? `Signed in as ${x.me}` : "No login", attention: false };
  m.data = { summary: `JSON export · ${x.archive ? `${x.archive} archived posts` : "nothing archived"}`, attention: false };
  return m;
}

export function SettingsPage({ live }: { live: Live }) {
  const [s, setS] = useState<SettingsT | null>(null);
  const [tick, setTick] = useState(0);
  const load = useCallback(async () => setS(await api<SettingsT>("GET", "/api/settings")), []);
  useEffect(() => { void load(); }, [load, live.lastRun?.id]);
  const meta = useMeta(live, s, tick);
  const [stored, setStored] = useState<Stored>(readLS);
  const isOpen = useCallback((id: SecId) => {
    const a = meta[id]?.attention ?? false;
    const st = stored[id];
    return st && st.attention === a ? st.open : a;
  }, [meta, stored]);
  const setOpen = useCallback((id: SecId, v: boolean) => setStored((p) => {
    const n = { ...p, [id]: { open: v, attention: meta[id]?.attention ?? false } };
    try { localStorage.setItem(LS, JSON.stringify(n)); } catch { /* ignore */ }
    return n;
  }), [meta]);
  const jump = useCallback((id: SecId) => { setOpen(id, true); history.replaceState(null, "", `#settings/${id}`); setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60); }, [setOpen]);
  // ?x=connected / ?x_error=… from the OAuth callback; #settings/<section> jumps and expands
  useEffect(() => {
    const q = new URLSearchParams(location.hash.split("?")[1] || "");
    if (q.get("x") === "connected") live.say("X connected");
    if (q.get("x_error")) live.say(`X: ${q.get("x_error")}`, "error");
    const sec = location.hash.replace(/^#settings\/?/, "").split("?")[0] as SecId;
    if (q.size) history.replaceState(null, "", "#settings" + (sec ? "/" + sec : ""));
    if (sec && SECTIONS.some(([id]) => id === sec)) setTimeout(() => jump(sec), 250);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = async (patch: Partial<SettingsT>, msg = "Saved") => {
    try { setS(await api<SettingsT>("PUT", "/api/settings", patch)); live.say(msg); void live.refreshStatus(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const body: Record<SecId, ReactNode> = {
    connections: <Connections live={live} s={s} onSave={save} />,
    classifier: s ? <Classifier live={live} s={s} onSave={save} /> : null,
    folders: <Folders live={live} s={s} onSave={save} />,
    schedule: s ? <Schedule live={live} s={s} onSave={save} /> : null,
    login: <LoginSection live={live} />,
    mcp: <McpSection live={live} base={s?.public_base_url || location.origin} />,
    diagnostics: <Diagnostics live={live} s={s} />,
    data: <Section id="data" title="Data and archive" sub="Export your library, or bring back posts you unbookmarked or dropped.">
      <div className="flex flex-wrap items-center gap-3"><a href="/api/export" className="inline-flex h-9 items-center rounded-full bg-[#f3f3f3] px-4 text-[13.5px] font-medium text-ink hover:bg-[#e9e9e9]">Export library (JSON)</a><span className="text-[12.5px] text-faint">Library, folders, rules and corrections. Keys are never included.</span></div>
      <div className="mt-6 border-t border-[#f0f0f0] pt-5"><div className="mb-2 text-[13.5px] font-semibold text-ink">Archive</div><Archive live={live} /></div>
    </Section>,
  };
  // sections needing attention float to the top (stable order otherwise)
  const order = SECTIONS.map(([id]) => id).sort((a, b) => Number(!!meta[b]?.attention) - Number(!!meta[a]?.attention));
  const need = order.filter((id) => meta[id]?.attention).length;
  return (
    <SecCtx.Provider value={{ meta, isOpen, setOpen, refresh: () => setTick((t) => t + 1) }}>
      <Page live={live} title="Settings" sub={need ? `${need} section${need > 1 ? "s need" : " needs"} your attention. Everything else is collapsed.` : "Everything is set up. Open a section to change it."}
        nav={<div className="lg:hidden"><Select label="Jump to section" value={"" as string} onChange={(v) => v && jump(v as SecId)} options={[["", "Jump to…"], ...order.map((id) => [id, `${SECTIONS.find(([x]) => x === id)![1]}${meta[id]?.attention ? " •" : ""}`] as [string, string])]} /></div>}
        aside={<SettingsNav order={order} meta={meta} onJump={jump} />}>
        {order.map((id) => <div key={id}>{body[id]}</div>)}
        <Toast toast={live.toast} />
      </Page>
    </SecCtx.Provider>
  );
}

/** Desktop: a sticky list of sections beside the cards; the one in view is marked. */
function SettingsNav({ order, meta, onJump }: { order: SecId[]; meta: Partial<Record<SecId, Meta>>; onJump: (id: SecId) => void }) {
  const [cur, setCur] = useState<SecId | null>(null);
  useEffect(() => {
    const f = () => {
      let c: SecId | null = null;
      for (const id of order) { const el = document.getElementById(id); if (el && el.getBoundingClientRect().top < 160) c = id; }
      setCur(c ?? order[0] ?? null);
    };
    f(); window.addEventListener("scroll", f, { passive: true });
    return () => window.removeEventListener("scroll", f);
  }, [order]);
  return (
    <nav aria-label="Settings sections" className="space-y-0.5">
      <div className="mb-3 px-3 text-[11.5px] font-semibold uppercase tracking-[.06em] text-faint">Sections</div>
      {order.map((id) => (
        <a key={id} href={`#settings/${id}`} onClick={(e) => { e.preventDefault(); onJump(id); }} aria-current={cur === id ? "location" : undefined}
          className={cn("flex h-9 items-center gap-2 rounded-xl px-3 text-[13.5px] font-medium transition", cur === id ? "bg-[#f3f3f3] text-ink" : "text-mute hover:bg-[#f7f7f7] hover:text-ink")}>
          <span className="flex-1">{SECTIONS.find(([x]) => x === id)![1]}</span>
          {meta[id]?.attention && <span className="h-1.5 w-1.5 rounded-full bg-[#e5484d]" aria-label="Needs attention" />}
        </a>
      ))}
    </nav>
  );
}

/** A collapsible settings card: title + one-line status when closed; sub + body when open. */
function Section({ id, title, sub, right, children }: { id: SecId; title: string; sub?: ReactNode; right?: ReactNode; children: ReactNode }) {
  const { meta, isOpen, setOpen } = useContext(SecCtx);
  const open = isOpen(id);
  const m = meta[id];
  return (
    <section id={id} className="scroll-mt-28 rounded-[24px] bg-white shadow-[0_0_0_1px_rgba(0,0,0,.055),0_1px_2px_rgba(0,0,0,.03)] transition-shadow hover:shadow-[0_0_0_1px_rgba(0,0,0,.07),0_8px_24px_-16px_rgba(0,0,0,.14)]">
      <div className="flex items-start gap-3 px-5 py-5 sm:px-7">
        <button type="button" onClick={() => setOpen(id, !open)} aria-expanded={open} aria-controls={`${id}-body`} className="flex min-w-0 flex-1 items-start gap-3 text-left">
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-[16.5px] font-semibold tracking-[-0.02em] text-ink">{title}{m?.attention && <span className="h-1.5 w-1.5 rounded-full bg-[#e5484d]" aria-label="Needs attention" />}</span>
            <span className={cn("mt-1 block text-[13.5px]", m?.attention ? "text-ink" : "text-mute")}>{open && sub ? sub : m?.summary ?? sub}</span>
          </span>
          <ChevronDown size={18} className={cn("mt-1 shrink-0 text-mute transition-transform duration-300", open && "rotate-180")} />
        </button>
        {open && right && <div className="hidden sm:block">{right}</div>}
      </div>
      <div id={`${id}-body`} className={cn("grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(.2,.75,.2,1)]", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <div className="overflow-hidden"><div className="px-5 pb-6 sm:px-7 sm:pb-7">{open && right && <div className="mb-4 sm:hidden">{right}</div>}{open && children}</div></div>
      </div>
    </section>
  );
}

function Details({ label = "Show details", children }: { label?: string; children: ReactNode }) {
  const [o, setO] = useState(false);
  return (<>
    <button type="button" onClick={() => setO((v) => !v)} aria-expanded={o} className="mt-4 inline-flex items-center gap-1 text-[12.5px] font-medium text-mute hover:text-ink">{o ? "Hide details" : label}<ChevronDown size={13} className={cn("transition", o && "rotate-180")} /></button>
    {o && <div className="mt-3">{children}</div>}
  </>);
}

/* ---------------- Connections ---------------- */

const HOWTO: Record<string, ReactNode> = {
  x: <ol className="list-decimal space-y-1 pl-4">
    <li>Go to <a className="underline" href="https://console.x.com" target="_blank" rel="noreferrer">console.x.com</a> and sign in with the account whose bookmarks you want. Buy a little credit ($5 lasts years; bookmarks cost $0.001 each).</li>
    <li>Create an App (use case: “Personal dashboard for my own bookmarks”).</li>
    <li>In its user authentication settings enable <b>OAuth 2.0</b>, type <b>Native App</b>. If it asks about permissions, choose <b>Read and write</b>.</li>
    <li>Add the <b>callback URL shown below</b> exactly (add both if you use the SSH tunnel and Tailscale). Website URL: e.g. https://x.com/&lt;you&gt;.</li>
    <li>Copy the <b>Client ID</b> (OAuth 2.0, under Keys and tokens). You don’t need the API key, Bearer token or Client Secret.</li>
    <li>Paste it here → Save → Connect X → approve on x.com → Test.</li></ol>,
  openai: <ol className="list-decimal space-y-1 pl-4">
    <li>Add a few dollars at <a className="underline" href="https://platform.openai.com/settings/organization/billing" target="_blank" rel="noreferrer">platform.openai.com › Billing</a>.</li>
    <li>Create a key at <a className="underline" href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">platform.openai.com/api-keys</a> (shown once).</li>
    <li>Paste → Save → Test (checks access to gpt-6-luna; uses no tokens).</li></ol>,
  gemini: <ol className="list-decimal space-y-1 pl-4">
    <li>Create a key at <a className="underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>.</li>
    <li>Turn on the paid tier at <a className="underline" href="https://aistudio.google.com/billing" target="_blank" rel="noreferrer">aistudio.google.com/billing</a> (prepay, $5 minimum). On the paid tier Google doesn’t use your data to improve its products.</li>
    <li>Paste → Save → Test.</li></ol>,
  typesafe: <ol className="list-decimal space-y-1 pl-4">
    <li>Sign in at <a className="underline" href="https://console.typesafe.ai" target="_blank" rel="noreferrer">console.typesafe.ai</a> and create a key at console.typesafe.ai/keys.</li>
    <li>Add credits in the console’s billing area.</li>
    <li>Paste → Save → Test (lists models; free).</li></ol>,
};

function KeyRow({ name, label, sub, state, live, children, placeholder }: { name: string; label: string; sub: string; state?: KeyState; live: Live; children?: ReactNode; placeholder: string }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [how, setHow] = useState(false);
  const [replace, setReplace] = useState(false);
  const key = name === "x_client_id" ? "x" : name.replace("_api_key", "");
  const healthy = !!state?.set && state.ok !== false;
  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); try { await fn(); } catch (e) { live.say((e as ApiError).message, "error"); } finally { setBusy(null); void live.refreshStatus(); } };
  const tone = !state?.set ? "idle" : state.ok === false ? "bad" : state.ok ? "ok" : "idle";
  return (
    <div className="border-t border-[#f0f0f0] py-5 first:border-t-0 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div><div className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink">{label}</div><div className="text-[12.5px] text-faint">{sub}</div></div>
        <div className="flex items-center gap-2 text-[12.5px] text-mute">
          <Dot tone={tone} />
          {!state?.set ? "Not set" : <>
            {state.ok === false ? <span className="text-[#c4320a]">{state.detail || "Failed"}</span> : <>{key === "x" ? "Saved" : "Saved"} <span className="tabular-nums">••••{state.last4}</span></>}
            {state.tested_at && <span className="text-faint" title={exactTime(state.tested_at)}>· tested {ago(state.tested_at)}{state.ok && state.detail ? ` · ${state.detail}` : ""}</span>}
          </>}
        </div>
      </div>
      {healthy && !replace ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Btn size="sm" kind="outline" disabled={!!busy} onClick={() => run("test", async () => { const r = await api<{ ok: boolean; detail: string; ms: number }>("POST", `/api/secrets/${name}/test`); live.say(r.ok ? `${label}: ✓ ${r.detail}` : `${label}: ${r.detail}`, r.ok ? "ok" : "error"); })}>{busy === "test" ? "Testing…" : "Test"}</Btn>
          <Btn size="sm" kind="ghost" onClick={() => setReplace(true)}>Replace key</Btn>
        </div>
      ) : <div className="mt-3 flex flex-wrap gap-2">
        <input type="password" autoComplete="off" spellCheck={false} value={v} onChange={(e) => setV(e.target.value)} placeholder={state?.set ? `••••${state.last4} (paste to replace)` : placeholder}
          className={cn(inputCls, "min-w-[220px] flex-1 font-mono text-[13px]")} aria-label={`${label} key`} />
        <Btn kind="primary" disabled={!v.trim() || !!busy} onClick={() => run("save", async () => { await api("PUT", `/api/secrets/${name}`, { value: v.trim() }); setV(""); live.say(`${label} saved`); })}>Save</Btn>
        <Btn kind="outline" disabled={!state?.set || !!busy} onClick={() => run("test", async () => { const r = await api<{ ok: boolean; detail: string; ms: number }>("POST", `/api/secrets/${name}/test`); live.say(r.ok ? `${label}: ✓ ${r.detail}` : `${label}: ${r.detail}`, r.ok ? "ok" : "error"); })}>{busy === "test" ? "Testing…" : "Test"}</Btn>
        <Btn kind="ghost" disabled={!state?.set || !!busy} onClick={() => run("remove", async () => { if (!confirm(`Remove the ${label} key from this Pi?`)) return; await api("DELETE", `/api/secrets/${name}`); live.say(`${label} key removed`); setReplace(false); })}>Remove</Btn>
      </div>}
      {children}
      {(!healthy || replace) && <button type="button" onClick={() => setHow((h) => !h)} className="mt-3 text-[12.5px] font-medium text-mute underline decoration-[#d6d6d6] underline-offset-4 hover:text-ink">How do I get this?</button>}
      {how && <div className="mt-2 rounded-2xl bg-[#f7f7f7] p-4 text-[13px] leading-[1.55] text-[#4a4a4a]">{HOWTO[key]}</div>}
    </div>
  );
}

function Connections({ live, s, onSave }: { live: Live; s: SettingsT | null; onSave: (p: Partial<SettingsT>) => void }) {
  const st = live.status;
  const [cb, setCb] = useState<{ current: string; local: string; public: string | null } | null>(null);
  const [pub, setPub] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => { void api("GET", "/api/x/callback-url").then(setCb); }, [s?.public_base_url]);
  useEffect(() => { setPub(s?.public_base_url ?? ""); }, [s?.public_base_url]);
  const copy = async (u: string) => { if (await copyText(u)) { setCopied(u); setTimeout(() => setCopied(null), 1400); } else live.say("Couldn’t copy. Select the text and copy it by hand", "error"); };
  const urls = cb ? [...new Set([cb.current, cb.local, ...(cb.public ? [cb.public] : [])])] : [];
  return (
    <Section id="connections" title="Connections" sub="Four keys, kept only on this machine in data/secrets.json. Each Test makes one tiny call.">
      <KeyRow name="x_client_id" label="X" sub="OAuth 2.0 Client ID (Native App, PKCE)" state={st?.keys.x_client_id} live={live} placeholder="Paste the OAuth 2.0 Client ID">
        <div className="mt-3 rounded-2xl border border-[#ededed] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[13.5px]">
              {st?.keys.x_connected ? <span className="inline-flex items-center gap-2 text-ink"><Dot tone="ok" /> Connected as <b className="font-semibold">@{st.x_user?.username}</b></span>
                : <span className="inline-flex items-center gap-2 text-mute"><Dot tone="idle" /> Not connected</span>}
            </div>
            {st?.keys.x_connected
              ? <Btn kind="outline" size="sm" onClick={async () => { await api("POST", "/api/x/disconnect"); live.say("X disconnected"); void live.refreshStatus(); }}>Disconnect</Btn>
              : <a href="/auth/x/start" aria-disabled={!st?.keys.x_client_id.set} className={cn("inline-flex h-8 items-center rounded-full bg-ink px-3.5 text-[13px] font-medium text-white hover:bg-black", !st?.keys.x_client_id.set && "pointer-events-none opacity-40")}>Connect X</a>}
          </div>
          {(() => { const cbBlock = (<>
          <div className="mt-4 text-[12px] font-semibold text-mute">Callback URL{urls.length > 1 ? "s" : ""} to register in your X app</div>
          <ul className="mt-1.5 space-y-1.5">
            {urls.map((u) => (
              <li key={u} className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-lg bg-[#f6f6f6] px-2.5 py-1.5 text-[12.5px] text-ink">{u}</code>
                {u === cb?.current && <span className="text-[11.5px] text-faint">this address</span>}
                <button type="button" onClick={() => copy(u)} aria-label="Copy" className="grid h-8 w-8 place-items-center rounded-full hover:bg-[#f3f3f3]">{copied === u ? <Check size={14} /> : <Copy size={14} />}</button>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="min-w-[240px] flex-1"><Field label="Public URL (Tailscale HTTPS, optional)" hint="e.g. https://raspberrypi.tail1234.ts.net — used for the callback when you open the app there"><input className={inputCls} value={pub} onChange={(e) => setPub(e.target.value)} placeholder="https://<pi-name>.<tailnet>.ts.net" /></Field></div>
            <Btn kind="secondary" className="mb-[22px]" disabled={pub === (s?.public_base_url ?? "")} onClick={() => onSave({ public_base_url: pub.trim() })}>Save URL</Btn>
          </div></>);
          return st?.keys.x_connected ? <Details label="Callback URLs and public URL">{cbBlock}</Details> : cbBlock; })()}
        </div>
      </KeyRow>
      <KeyRow name="openai_api_key" label="OpenAI" sub="Luna (gpt-6-luna): image captions and the folder decision" state={st?.keys.openai} live={live} placeholder="sk-…" />
      <KeyRow name="gemini_api_key" label="Google Gemini" sub="gemini-embedding-2: finds your most similar saved posts" state={st?.keys.gemini} live={live} placeholder="Paste the AI Studio key" />
      <KeyRow name="typesafe_api_key" label="TypeSafe" sub="Jev (jev-1.13.0): second opinion, two passes + tags" state={st?.keys.typesafe} live={live} placeholder="Paste the TypeSafe key" />
    </Section>
  );
}

/** Settings › Login: change the password (needs the current one) and sign out. */
function LoginSection({ live }: { live: Live }) {
  const [me, setMe] = useState<string | null>(null);
  const [sessions, setSessions] = useState<{ current: boolean }[]>([]);
  const [f, setF] = useState({ current: "", next: "", again: "", username: "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { refresh } = useContext(SecCtx);
  const load = useCallback(() => {
    void api<{ username: string | null }>("GET", "/api/auth/me").then((r) => { setMe(r.username); setF((x) => ({ ...x, username: x.username || r.username || "" })); });
    void api<{ current: boolean }[]>("GET", "/api/auth/sessions").then(setSessions).catch(() => {});
  }, []);
  useEffect(load, [load]);
  const change = async (e: React.FormEvent) => {
    e.preventDefault();
    if (f.next !== f.again) { setErr("The new passwords don’t match"); return; }
    setBusy(true); setErr(null);
    try {
      const r = await api<{ username: string; signed_out: number }>("POST", "/api/auth/password", { current: f.current, next: f.next, ...(f.username.trim() && f.username.trim() !== me ? { username: f.username.trim() } : {}) });
      setF({ current: "", next: "", again: "", username: r.username });
      live.say(`Password changed${r.signed_out ? ` · ${r.signed_out} other device${r.signed_out === 1 ? "" : "s"} signed out` : ""}`);
      load(); refresh();
    } catch (x) { setErr((x as ApiError).message); }
    finally { setBusy(false); }
  };
  const others = sessions.filter((x) => !x.current).length;
  const signOutOthers = async () => { const r = await api<{ signed_out: number }>("POST", "/api/auth/sessions/others/revoke"); live.say(`${r.signed_out} other device${r.signed_out === 1 ? "" : "s"} signed out`); load(); };
  const signOut = async () => { await api("POST", "/api/auth/logout"); location.href = "/"; };
  return (
    <Section id="login" title="Login" sub="One login guards the whole app. A shared post shows only that post until someone signs in."
      right={<Btn size="sm" kind="outline" onClick={signOut}>Sign out</Btn>}>
      <div className="flex flex-wrap items-center gap-2 text-[13.5px] text-mute"><Dot tone="ok" />Signed in as <span className="font-medium text-ink">{me}</span>
        {others > 0 && <> · {others} other device{others === 1 ? "" : "s"} <button type="button" onClick={signOutOthers} className="font-medium text-ink underline decoration-[#d4d4d4] underline-offset-2 hover:decoration-ink">sign them out</button></>}</div>
      <form onSubmit={change} className="mt-5 grid max-w-[560px] gap-3 sm:grid-cols-2">
        <Field label="Username"><input className={inputCls} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="username" autoCapitalize="none" /></Field>
        <Field label="Current password"><input className={inputCls} type="password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} autoComplete="current-password" required /></Field>
        <Field label="New password" hint="At least 8 characters"><input className={inputCls} type="password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} autoComplete="new-password" minLength={8} required /></Field>
        <Field label="New password again"><input className={inputCls} type="password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} autoComplete="new-password" required /></Field>
        <div className="flex items-center gap-3 sm:col-span-2">
          <Btn kind="primary" size="sm" type="submit" disabled={busy}>{busy ? "Saving…" : "Change password"}</Btn>
          {err ? <span role="alert" className="text-[13px] text-[#c4320a]">{err}</span> : <span className="text-[12.5px] text-faint">Other devices are signed out when it changes.</span>}
        </div>
      </form>
    </Section>
  );
}

/** Settings › MCP for agents: read-only access, one token per agent (each shown once), plus what they read. */
type McpUsage = { days: { date: string; count: number }[]; by_tool: { tool: string; count: number }[]; total: number; errors: number; all_time: number; last_at: string | null;
  recent: { at: string; tool: string; args: Record<string, unknown>; results: number | null; ms: number; ok: boolean; error: string | null; client: string | null; token: string | null }[] };
type McpToken = { id: string; name: string; last4: string; created_at: string | null; last_at: string | null; reads: number };
type McpState = { enabled: boolean; tokens: McpToken[]; path: string };
function McpSection({ live, base }: { live: Live; base: string }) {
  const [st, setSt] = useState<McpState | null>(null);
  const [use, setUse] = useState<McpUsage | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fresh, setFresh] = useState<{ id: string; name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<McpToken | "all" | null>(null);
  const { refresh } = useContext(SecCtx);
  const load = useCallback(() => { void api<McpState>("GET", "/api/mcp").then(setSt); void api<McpUsage>("GET", "/api/mcp/usage").then(setUse); }, []);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  const url = `${base.replace(/\/$/, "")}/mcp`;
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const r = await api<McpState & { id: string; name: string; token: string }>("POST", "/api/mcp/token", { name: name.trim() || undefined });
      setSt(r); setFresh({ id: r.id, name: r.name, token: r.token }); setName(""); live.say(`Token made for ${r.name}`); refresh();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const remove = async () => {
    const t = confirm; setConfirm(null); if (!t) return;
    setSt(await api<McpState>("DELETE", t === "all" ? "/api/mcp/token" : `/api/mcp/token/${t.id}`));
    if (t === "all" || t.id === fresh?.id) setFresh(null);
    live.say(t === "all" ? "MCP turned off" : `${t.name} can’t read any more`); refresh();
  };
  const cmd = fresh ? `claude mcp add --transport http x-cache ${url} --header "Authorization: Bearer ${fresh.token}"` : "";
  const copy = async () => { if (await copyText(cmd)) { setCopied(true); setTimeout(() => setCopied(false), 1400); } else live.say("Couldn’t copy. Select the text and copy it by hand", "error"); };
  const several = (st?.tokens.length ?? 0) > 1;
  return (
    <Section id="mcp" title="MCP for agents" sub="Read-only: your agents can search and read your bookmarks, never move, file or unbookmark them."
      right={st?.enabled ? <Btn size="sm" kind="ghost" onClick={() => setConfirm("all")}>Turn off</Btn> : undefined}>
      <div className="flex items-center gap-2 text-[13.5px] text-mute"><Dot tone={st?.enabled ? "ok" : "idle"} />{st?.enabled ? <span className="min-w-0 break-words">On · <code className="text-ink">{url}</code></span> : "Off. Make a token for your first agent to turn it on."}</div>
      {!!st?.tokens.length && (
        <ul aria-label="Agents with a token" className="mt-3 divide-y divide-[#f3f3f3] border-y border-[#f3f3f3]">{st.tokens.map((t) => (
          <li key={t.id} className="flex items-center gap-3 py-2 text-[13.5px]">
            <div className="min-w-0 flex-1"><div className="truncate font-medium text-ink">{t.name}</div>
              <div className="text-[12.5px] text-faint">ends <code>{t.last4}</code> · {t.reads ? `${t.reads} read${t.reads === 1 ? "" : "s"}, last ${ago(t.last_at!)}` : "nothing read yet"}</div></div>
            <Btn size="sm" kind="ghost" aria-label={`Remove ${t.name}`} onClick={() => setConfirm(t)}>Remove</Btn>
          </li>))}</ul>
      )}
      <form onSubmit={add} className="mt-4 max-w-[560px]">
        <Field label="Add an agent" hint="One token each, so you can remove one without cutting off the others">
          <div className="flex gap-2"><input className={inputCls} value={name} onChange={(e) => { setName(e.target.value); setErr(null); }} maxLength={40} placeholder="Claude Code on the laptop" />
            <Btn kind="primary" size="sm" type="submit" disabled={busy}>{busy ? "Making…" : "Make a token"}</Btn></div>
        </Field>
        {err && <div role="alert" className="mt-1.5 text-[13px] text-[#c4320a]">{err}</div>}
      </form>
      {fresh && (
        <div className="mt-3 rounded-2xl bg-[#f7f7f7] p-4 text-[12.5px]">
          <div className="font-semibold text-ink">{fresh.name}: copy this now, the token isn’t shown again.</div>
          <p className="mt-1 text-mute">For Claude Code on a machine on your tailnet. Other agents: URL <code>{url}</code>, header <code>Authorization: Bearer …</code>.</p>
          <div className="mt-2 flex items-center gap-2"><code className="min-w-0 flex-1 break-all rounded-lg bg-white px-2.5 py-1.5 text-ink ring-1 ring-[#eaeaea]">{cmd}</code>
            <button type="button" onClick={copy} aria-label="Copy" className="grid h-8 w-8 shrink-0 place-items-center rounded-full hover:bg-white">{copied ? <Check size={14} /> : <Copy size={14} />}</button></div>
        </div>
      )}
      {use && (use.all_time > 0 ? <>
        <div className="mt-6 grid grid-cols-3 gap-4 border-t border-[#f0f0f0] pt-5">
          <div><div className="text-[12px] font-semibold text-mute">Reads, last 30 days</div><div className="mt-1 text-[22px] font-semibold tabular-nums tracking-[-0.02em] text-ink">{use.total}</div></div>
          <div><div className="text-[12px] font-semibold text-mute">Failed</div><div className="mt-1 text-[22px] font-semibold tabular-nums tracking-[-0.02em] text-ink">{use.errors}</div></div>
          <div><div className="text-[12px] font-semibold text-mute">Last read</div><div className="mt-1 text-[15px] font-medium text-ink">{use.last_at ? ago(use.last_at) : "–"}</div></div>
        </div>
        <ReadsChart days={use.days} />
        <div className="mt-6 grid gap-6 sm:grid-cols-[200px_minmax(0,1fr)]">
          <div>
            <div className="mb-2 text-[12px] font-semibold text-mute">By tool, 30 days</div>
            <ul className="space-y-1.5 text-[13px]">{use.by_tool.map((t) => <li key={t.tool} className="flex items-baseline justify-between gap-2"><code className="truncate text-ink">{t.tool}</code><span className="tabular-nums text-mute">{t.count}</span></li>)}</ul>
          </div>
          <div className="min-w-0">
            <div className="mb-2 text-[12px] font-semibold text-mute">Latest reads</div>
            <div className="overflow-x-auto">
              <table className="w-full text-[12.5px]">
                <thead><tr className="text-left text-[11.5px] text-faint"><th className="py-1 pr-3 font-medium">When</th>{several && <th className="py-1 pr-3 font-medium">Agent</th>}<th className="py-1 pr-3 font-medium">Tool</th><th className="py-1 pr-3 font-medium">Asked</th><th className="py-1 pr-3 text-right font-medium">Results</th><th className="py-1 text-right font-medium">Time</th></tr></thead>
                <tbody>{use.recent.map((r, i) => (
                  <tr key={i} className="border-t border-[#f3f3f3] align-top" title={r.client ?? undefined}>
                    <td className="whitespace-nowrap py-1.5 pr-3 text-mute">{ago(r.at)}</td>
                    {several && <td className="max-w-[140px] truncate py-1.5 pr-3 text-mute">{r.token ?? "–"}</td>}
                    <td className="whitespace-nowrap py-1.5 pr-3"><code className="text-ink">{r.tool}</code></td>
                    <td className="py-1.5 pr-3 text-ink">{r.ok ? (Object.entries(r.args).map(([k, v]) => k === "query" ? `“${v}”` : `${k}: ${v}`).join(" · ") || <span className="text-faint">–</span>) : <span className="text-[#c4320a]">{r.error}</span>}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-mute">{r.results ?? "–"}</td>
                    <td className="whitespace-nowrap py-1.5 text-right tabular-nums text-faint">{r.ms} ms</td>
                  </tr>))}</tbody>
              </table>
            </div>
          </div>
        </div>
      </> : <p className="mt-4 text-[13px] text-faint">No reads yet. Once an agent uses it, the reads per day and a log of what was asked show up here.</p>)}
      <Dialog open={!!confirm} onClose={() => setConfirm(null)} title={confirm && confirm !== "all" ? `Remove ${confirm.name}?` : "Turn off MCP?"} actions={<><Btn kind="ghost" onClick={() => setConfirm(null)}>Cancel</Btn><Btn kind="primary" onClick={remove}>{confirm && confirm !== "all" ? "Remove" : "Turn off"}</Btn></>}>
        {confirm && confirm !== "all" ? "Its token stops working right away. Other agents aren’t affected, and the read log is kept." : "Every token stops working right away, so each agent needs a new one if you turn it on again. The read log is kept."}
      </Dialog>
    </Section>
  );
}

/** Reads per day: one series, so no legend; bars rounded at the data end, 2px gaps, a tooltip per bar. */
function ReadsChart({ days }: { days: { date: string; count: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 600, H = 120, pad = 18, n = days.length, gap = 2;
  const max = Math.max(1, ...days.map((d) => d.count));
  const nice = max <= 4 ? max : Math.ceil(max / 5) * 5;
  const bw = (W - gap * (n - 1)) / n;
  const y = (v: number) => H - pad - (v / nice) * (H - pad - 6);
  const fmt = (iso: string) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const bar = (x: number, top: number, w: number) => { const h = H - pad - top; if (h <= 0) return ""; const r = Math.min(4, w / 2, h); return `M${x},${H - pad} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${H - pad} Z`; };
  return (
    <figure className="relative mt-5">
      <figcaption className="mb-2 text-[12px] font-semibold text-mute">Reads per day</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-[140px] w-full" preserveAspectRatio="none" role="img" aria-label={`Reads per day for the last ${n} days, up to ${max} a day`} onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={W} y1={H - pad} y2={H - pad} stroke="#e6e6e6" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <line x1={0} x2={W} y1={y(nice)} y2={y(nice)} stroke="#f2f2f2" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {days.map((d, i) => { const x = i * (bw + gap); return (
          <g key={d.date} onMouseEnter={() => setHover(i)}>
            <rect x={x - gap / 2} y={0} width={bw + gap} height={H} fill="transparent" />
            {d.count > 0 && <path d={bar(x, y(d.count), bw)} fill={hover === i ? "#111" : "#2b2b2b"} opacity={hover == null || hover === i ? 1 : 0.55} />}
          </g>); })}
      </svg>
      <div className="flex justify-between text-[11px] tabular-nums text-faint"><span>{fmt(days[0].date)}</span><span>max {nice} a day</span><span>{fmt(days[n - 1].date)}</span></div>
      {hover != null && (
        <div className="pointer-events-none absolute top-6 z-10 -translate-x-1/2 rounded-lg bg-ink px-2.5 py-1.5 text-[12px] text-white shadow-lg"
          style={{ left: `${((hover + 0.5) / n) * 100}%` }}>
          <span className="font-semibold tabular-nums">{days[hover].count}</span> read{days[hover].count === 1 ? "" : "s"} · {fmt(days[hover].date)}
        </div>
      )}
    </figure>
  );
}

/* ---------------- Classifier ---------------- */

function Slider({ label, value, onChange, hint }: { label: string; value: number; onChange: (v: number) => void; hint: string }) {
  return (
    <div>
      <div className="flex items-center justify-between"><span className="text-[13.5px] font-medium text-ink">{label}</span>
        <input type="number" min={0} max={1} step={0.01} value={value} onChange={(e) => onChange(Math.max(0, Math.min(1, Number(e.target.value))))} className="h-8 w-20 rounded-lg bg-[#f3f3f3] px-2 text-right text-[13px] tabular-nums outline-none focus:bg-white focus:ring-1 focus:ring-[#dcdcdc]" />
      </div>
      <input type="range" className="range mt-2 w-full" min={0.3} max={1} step={0.01} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />
      <div className="mt-1 text-[12px] text-faint">{hint}</div>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex gap-1 rounded-full bg-[#f3f3f3] p-1">
      {options.map(([v, l]) => (
        <button key={v} type="button" onClick={() => onChange(v)} className={cn("h-8 rounded-full px-3.5 text-[13px] font-medium transition", value === v ? "bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-mute hover:text-ink")}>{l}</button>
      ))}
    </div>
  );
}

function Classifier({ live, s, onSave }: { live: Live; s: SettingsT; onSave: (p: Partial<SettingsT>, m?: string) => void }) {
  const [t, setT] = useState(s.thresholds);
  useEffect(() => setT(s.thresholds), [s.thresholds]);
  const dirty = t.jev_min_p !== s.thresholds.jev_min_p;
  const seed = live.status?.seed_setup;
  const start = useStart(live);
  const running = live.progress?.kind;
  return (
    <Section id="classifier" title="Classifier" sub={<>The judge ({s.decision_model}) picks the folder from your filing guide; Jev grades the pick. Every post is filed: at or above the gate silently, below it with an Unsure mark.</>}>
      <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Slider label="Silent-filing gate (Jev)" value={t.jev_min_p} onChange={(v) => setT({ ...t, jev_min_p: v })} hint="Higher: fewer silent posts, each more likely right. Lower: more silent posts, more mistakes." />
        <div className="flex gap-2 pb-[22px]"><Btn kind="primary" size="sm" disabled={!dirty} onClick={() => onSave({ thresholds: { jev_min_p: t.jev_min_p } } as any, "Gate saved")}>Save</Btn>{dirty && <Btn kind="ghost" size="sm" onClick={() => setT(s.thresholds)}>Reset</Btn>}</div>
      </div>
      <div className="mt-4 rounded-2xl bg-[#f7f7f7] p-4">
        <div className="text-[14px] font-semibold text-ink">Accuracy test</div>
        <p className="mt-1 text-[13px] text-mute">Replays your posts as if new and grades them against the ones you filed by hand. About $0.40 the first time; after that only posts whose question changed (a new label, folder or guide line) are asked again.</p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Btn kind="primary" size="sm" disabled={!!running || !seed?.done} reason={reasonFor(live, { needsSeed: true })} onClick={() => start("/api/eval/run", {}, "Accuracy test started")}>Run accuracy test</Btn>
          {s.latest_eval && <a href="#eval" className="text-[13px] font-medium text-ink underline decoration-[#cfcfcf] underline-offset-4">Latest report · {ago(s.latest_eval.at)}</a>}
        </div>
      </div>
      <Details label="Filing guide"><GuideEditor live={live} /></Details>
      <Details label="Author rules"><Rules live={live} /></Details>
      <Details label="Model and mode options"><div className="grid gap-5 sm:grid-cols-3">
        <Field label="Unsure" hint="File a best guess with a mark, or leave disagreements in To sort">
          <Segmented value={s.unsure_mode ?? "to_sort"} options={[["to_sort", "To sort"], ["file_best_guess", "File best guess"]]} onChange={(v) => onSave({ unsure_mode: v }, v === "file_best_guess" ? "Unsure filing on" : "Unsure filing off")} />
        </Field>
        <Field label="Mode" hint={s.logprobs_supported == null ? "Auto uses probabilities until V1 says they’re missing" : `V1: logprobs ${s.logprobs_supported ? "available" : "not available"}`}>
          <Segmented value={s.policy_mode} options={[["auto", "Auto"], ["logprobs", "Logprobs"], ["nologprobs", "No logprobs"]]} onChange={(v) => onSave({ policy_mode: v })} />
        </Field>
        <Field label="Decision engine" hint={s.decision_engine === "v2" ? "Judge: one informed call with images, the filing guide, the author's history and your examples" : "Letter: the original one-letter Luna decision"}>
          <Segmented value={s.decision_engine ?? "v1"} options={[["v1", "Letter"], ["v2", "Judge"]]} onChange={(v) => onSave({ decision_engine: v }, v === "v2" ? "Judge engine on" : "Letter engine on")} />
        </Field>
        <Field label="Decision model" hint="Luna ≈ 0.1¢ per post · Sol ≈ 1.5¢ with images">
          <Segmented value={s.decision_model as any} options={(s.decision_models ?? ["gpt-6-luna", "gpt-5.4-mini"]).map((m) => [m, m] as [string, string])} onChange={(v) => onSave({ decision_model: v })} />
        </Field>
        <Field label="Reasoning" hint="Judge only. Low adds a few hundred output tokens per post">
          <Segmented value={s.decision_reasoning ?? "none"} options={[["none", "Off"], ["low", "Low"], ["medium", "Medium"]]} onChange={(v) => onSave({ decision_reasoning: v })} />
        </Field>
        <Field label="Judge sees" hint="Judge only">
          <div className="flex flex-wrap gap-1.5">
            <Segmented value={s.decision_images ? "on" : "off"} options={[["off", "No images"], ["on", "Images"]]} onChange={(v) => onSave({ decision_images: v === "on" })} />
            <Segmented value={s.decision_guide === false ? "off" : "on"} options={[["off", "No guide"], ["on", "Filing guide"]]} onChange={(v) => onSave({ decision_guide: v === "on" })} />
            <Segmented value={s.decision_user_examples === false ? "off" : "on"} options={[["off", "Nearest"], ["on", "Your labels first"]]} onChange={(v) => onSave({ decision_user_examples: v === "on" })} />
          </div>
        </Field>
        <Field label="Luna image detail" hint="High reads small on-screen text">
          <Segmented value={s.luna_image_detail} options={[["high", "High"], ["low", "Low"]]} onChange={(v) => onSave({ luna_image_detail: v })} />
        </Field>
      </div></Details>
      {!!seed?.total && <Details label="Maintenance"><div className="flex flex-wrap items-center gap-3">
        <Btn kind={seed?.done ? "outline" : "primary"} size="sm" disabled={!!running} reason={reasonFor(live)} onClick={() => start("/api/setup/seed", {}, "Preparing seed…")}>{seed?.done ? "Prepare seed again" : "Prepare seed · $0.24"}</Btn>
        <span className="text-[12.5px] tabular-nums text-mute">{running === "seed_setup" && live.progress ? `${live.progress.done}/${live.progress.total}` : seed ? `${seed.embedded}/${seed.total} embedded · ${seed.captioned}/${seed.images_total} captioned` : ""}</span>
      </div></Details>}
    </Section>
  );
}

/* ---------------- Filing guide ---------------- */

type Learned = { at: string; pair: string; rule: string; ids: string[] };
function GuideEditor({ live }: { live: Live }) {
  const [base, setBase] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [learned, setLearned] = useState<Learned[]>([]);
  const names = Object.fromEntries((live.data?.folders ?? []).map((f) => [f.slug, f.name]));
  const load = async () => { const g = await api<{ base: string; learned: Learned[] }>("GET", "/api/guide"); setBase(g.base); setSaved(g.base); setLearned(g.learned); };
  useEffect(() => { void load(); }, []);
  const save = async () => { try { const g = await api<{ base: string; learned: Learned[] }>("PUT", "/api/guide", { base }); setBase(g.base); setSaved(g.base); setLearned(g.learned); live.say("Guide saved"); } catch (e) { live.say((e as ApiError).message, "error"); } };
  const del = async (i: number) => { try { const g = await api<{ learned: Learned[] }>("DELETE", `/api/guide/learned/${i}`); setLearned(g.learned); live.say("Rule removed"); } catch (e) { live.say((e as ApiError).message, "error"); } };
  if (base == null) return <div className="skel h-24" />;
  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-faint">The judge reads this on every decision. Your words beat the folder descriptions when they conflict. The learned rules below are appended automatically.</p>
      <textarea value={base} onChange={(e) => setBase(e.target.value)} rows={14} spellCheck={false} className={cn(inputCls, "h-auto min-h-[200px] w-full resize-y py-2 font-mono text-[12.5px] leading-[1.5]")} />
      <div className="flex gap-2"><Btn kind="primary" size="sm" disabled={base === saved} onClick={save}>Save guide</Btn>{base !== saved && <Btn kind="ghost" size="sm" onClick={() => setBase(saved)}>Reset</Btn>}</div>
      <div>
        <div className="mb-2 text-[12px] font-semibold text-mute">Learned from you · {learned.length}</div>
        {learned.length === 0 ? <p className="text-[12.5px] text-faint">Nothing yet. Answer the Teach list, then press “Write the rules” there.</p>
          : <ul className="space-y-1.5">{learned.map((r, i) => (
            <li key={i} className="flex items-start gap-2 text-[13px] text-[#3a3a3a]"><span className="min-w-0 flex-1"><span className="text-faint">{r.pair.split("|").map((s) => names[s] ?? s).join(" or ")} · </span>{r.rule}</span>
              <button type="button" onClick={() => del(i)} className="shrink-0 text-[12px] text-faint underline decoration-[#dcdcdc] underline-offset-4 hover:text-ink">delete</button></li>
          ))}</ul>}
      </div>
    </div>
  );
}

/* ---------------- Rules ---------------- */

function Rules({ live }: { live: Live }) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [folders, setFolders] = useState<FolderX[]>([]);
  const [draft, setDraft] = useState<{ type: "author" | "domain" | "keyword"; value: string; folder: string }>({ type: "author", value: "", folder: "" });
  useEffect(() => { void api<{ rules: Rule[] }>("GET", "/api/rules").then((d) => setRules(d.rules)); void api<FolderX[]>("GET", "/api/folders").then(setFolders); }, []);
  const names = useMemo(() => Object.fromEntries(folders.map((f) => [f.slug, f.name])), [folders]);
  const { refresh } = useContext(SecCtx);
  const put = async (next: Rule[], msg: string) => {
    try { const d = await api<{ rules: Rule[] }>("PUT", "/api/rules", { rules: next }); setRules(d.rules); live.say(msg); refresh(); } catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const describe = (r: Rule) => r.when.author ? <>Author <b className="font-semibold text-ink">@{r.when.author}</b></> : r.when.domain ? <>Link to <b className="font-semibold text-ink">{r.when.domain}</b></> : <>Text contains <b className="font-semibold text-ink">{r.when.keyword}</b></>;
  return (
    <div>
      <p className="text-[12.5px] text-faint">Checked first, top to bottom; a match files the post with no AI calls. Suggested rules start off.</p>
      {!rules?.length && <p className="mt-2 text-[13px] text-mute">No author rules. The judge and the filing guide handle everything.</p>}
      <ul className="divide-y divide-[#f0f0f0]">
        {rules?.map((r, i) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
            <Toggle on={r.enabled !== false} onChange={(on) => put(rules.map((x, j) => (j === i ? { ...x, enabled: on } : x)), on ? "Rule on" : "Rule off")} />
            <div className="min-w-0 flex-1 text-[13.5px] text-mute">{describe(r)} → <span className="font-medium text-ink">{names[r.folder] ?? r.folder}</span>
              {r.suggested && <span className="ml-2 rounded-full bg-[#f3f3f3] px-2 py-0.5 text-[11px] font-medium text-mute">Suggested · {r.note}</span>}
            </div>
            <button type="button" aria-label="Remove rule" onClick={() => put(rules.filter((_, j) => j !== i), "Rule removed")} className="grid h-8 w-8 place-items-center rounded-full text-faint hover:bg-[#f3f3f3] hover:text-ink"><Trash2 size={14} /></button>
          </li>
        ))}
      </ul>
      <div className="mt-3 grid gap-2 border-t border-[#f0f0f0] pt-4 sm:grid-cols-[170px_minmax(0,1fr)_220px_auto]">
        <select className={inputCls} value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value as any })}><option value="author">Author</option><option value="domain">Domain</option><option value="keyword">Keyword or /regex/</option></select>
        <input className={inputCls} value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} placeholder={draft.type === "author" ? "handle" : draft.type === "domain" ? "github.com" : "shadcn"} />
        <select className={inputCls} value={draft.folder} onChange={(e) => setDraft({ ...draft, folder: e.target.value })}><option value="">Folder…</option>{folders.map((f) => <option key={f.slug} value={f.slug}>{f.name}</option>)}</select>
        <Btn kind="primary" disabled={!draft.value.trim() || !draft.folder || !rules} onClick={() => { void put([...(rules || []), { id: "", when: { [draft.type]: draft.value.trim().replace(/^@/, "") }, folder: draft.folder, enabled: true }], "Rule added"); setDraft({ ...draft, value: "" }); }}><Plus size={14} /> Add rule</Btn>
      </div>
    </div>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className={cn("relative h-[22px] w-[38px] shrink-0 rounded-full transition", on ? "bg-ink" : "bg-[#dedede]")}>
      <span className={cn("absolute top-[3px] h-4 w-4 rounded-full bg-white shadow transition-all", on ? "left-[19px]" : "left-[3px]")} />
    </button>
  );
}

/* ---------------- Folders ---------------- */

const folderForm = (f?: FolderX | null) => ({ name: f?.name ?? "", description: f?.description ?? "", typical: f?.typical ?? "", not_for: f?.not_for ?? "" });

function Folders({ live, s, onSave }: { live: Live; s: SettingsT | null; onSave: (p: Partial<SettingsT>, m?: string) => void }) {
  const [folders, setFolders] = useState<FolderX[] | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const blank = { name: "", description: "", typical: "", not_for: "", tag: "" };
  const [form, setForm] = useState(blank);
  const [retag, setRetag] = useState(false);
  const [minP, setMinP] = useState(s?.tag_min_p ?? 0.6);
  useEffect(() => { if (s) setMinP(s.tag_min_p); }, [s?.tag_min_p]); // eslint-disable-line react-hooks/exhaustive-deps
  const { meta, refresh } = useContext(SecCtx);
  const load = useCallback(() => api<FolderX[]>("GET", "/api/folders").then(setFolders), []);
  useEffect(() => { void load(); }, [load, live.data?.folders.length, live.lastRun?.id]);
  const submit = async () => {
    try {
      const { tag, ...f } = form;
      if (edit === "__new") await api("POST", "/api/folders", f);
      else {
        const before = folders?.find((x) => x.slug === edit)?.tag_info;
        if (JSON.stringify(f) !== JSON.stringify(folderForm(folders?.find((x) => x.slug === edit)))) await api("PATCH", `/api/folders/${edit}`, f);
        if (before && tag.trim() !== before.label) await api("PATCH", `/api/folders/${edit}/tag`, { label: tag.trim() || null });
      }
      live.say(edit === "__new" ? "Folder added" : "Folder saved"); setEdit(null); await load(); void live.reloadData(); refresh();
    } catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const setTag = async (f: FolderX, enabled: boolean) => {
    try { await api("PATCH", `/api/folders/${f.slug}/tag`, { enabled }); live.say(enabled ? `Tag “${f.tag_info!.label}” on` : `Tag “${f.tag_info!.label}” off`); await load(); void live.reloadData(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const editing = edit && edit !== "__new" ? folders?.find((x) => x.slug === edit) : null;
  const Form = () => (
    <div className="mt-3 grid gap-3 rounded-2xl bg-[#f7f7f7] p-4 sm:grid-cols-2">
      <Field label="Name"><input className={cn(inputCls, "bg-white")} maxLength={25} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
      <Field label="Typical"><input className={cn(inputCls, "bg-white")} value={form.typical} onChange={(e) => setForm({ ...form, typical: e.target.value })} placeholder="e.g. Ghostty configs, git tricks" /></Field>
      <div className="sm:col-span-2"><Field label="What it’s for" hint="Every layer reads this. Say what belongs here."><textarea className={cn(inputCls, "h-16 bg-white py-2")} maxLength={400} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field></div>
      <div className="sm:col-span-2"><Field label="Not for" hint="Name the look-alikes and where they go instead, e.g. “SwiftUI code (→ SwiftUI / iOS)”."><textarea className={cn(inputCls, "h-14 bg-white py-2")} maxLength={300} value={form.not_for} onChange={(e) => setForm({ ...form, not_for: e.target.value })} /></Field></div>
      {editing?.tag_info ? <Field label="Tag" hint={`Posts filed elsewhere that involve this topic get this tag. Renaming keeps it on every post. Default: ${editing.tag_info.derived}`}><input className={cn(inputCls, "bg-white")} maxLength={30} value={form.tag} placeholder={editing.tag_info.derived} onChange={(e) => setForm({ ...form, tag: e.target.value })} /></Field>
        : edit === "__new" ? <div className="self-end pb-2 text-[12.5px] text-faint sm:col-span-2">Gets a matching tag automatically (from its name); rename or switch it off after saving.</div> : null}
      <div className="flex gap-2 sm:col-span-2"><Btn kind="primary" size="sm" disabled={!form.name.trim() || !form.description.trim()} onClick={submit}>{edit === "__new" ? "Add folder" : "Save"}</Btn><Btn kind="ghost" size="sm" onClick={() => setEdit(null)}>Cancel</Btn></div>
    </div>
  );
  const pending = meta.folders?.summary ?? "";
  const [allF, setAllF] = useState(false);
  return (
    <Section id="folders" title="Folders" sub="What each folder is for and not for; every classifier layer reads these. Saving bumps the taxonomy version." right={<Btn size="sm" kind="secondary" onClick={() => { setEdit("__new"); setForm(blank); }}><Plus size={14} /> Add folder</Btn>}>
      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        <a href="#teach" className="flex items-center gap-3 rounded-2xl border border-[#ededed] px-4 py-3 transition hover:border-[#d4d4d4]">
          <ListChecks size={17} className="shrink-0 text-ink" /><span className="min-w-0 flex-1"><span className="block text-[13.5px] font-semibold text-ink">Teach</span><span className="block truncate text-[12.5px] text-mute">Posts the classifier isn’t sure about, one tap each</span></span></a>
        <a href="#taxonomy" className="flex items-center gap-3 rounded-2xl border border-[#ededed] px-4 py-3 transition hover:border-[#d4d4d4]">
          <FolderTree size={17} className="shrink-0 text-ink" /><span className="min-w-0 flex-1"><span className="block text-[13.5px] font-semibold text-ink">Taxonomy change</span><span className="block truncate text-[12.5px] text-mute">{!pending || /taxonomy change/.test(pending) ? "Turn cross-cutting folders into tags" : "Applied · review or roll back"}</span></span></a>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl bg-[#f7f7f7] p-4" data-testid="folder-tags-card">
        <div className="min-w-[220px] flex-1">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-ink"><Tags size={15} /> Folder tags</div>
          <p className="mt-1 text-[13px] text-mute">Every folder has a matching tag, so a post filed in one folder still shows under related topics (a Flutter bottom sheet also under Animation). New posts get the tags Jev is at least this sure about.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-[13px] font-medium text-ink" htmlFor="tag-min-p">Threshold</label>
          <input id="tag-min-p" type="number" min={0.3} max={0.95} step={0.05} value={minP} onChange={(e) => setMinP(Math.max(0.3, Math.min(0.95, Number(e.target.value))))}
            className="h-9 w-20 rounded-lg bg-white px-2 text-right text-[13px] tabular-nums outline-none ring-1 ring-[#e6e6e6] focus:ring-[#cfcfcf]" />
          {s && minP !== s.tag_min_p && <Btn size="sm" kind="primary" onClick={() => onSave({ tag_min_p: minP }, "Tag threshold saved")}>Save</Btn>}
          <Btn size="sm" kind="outline" className="bg-white" onClick={() => setRetag(true)}>Re-tag library…</Btn>
        </div>
      </div>
      <RetagDialog open={retag} onClose={() => setRetag(false)} live={live} />
      {edit === "__new" && Form()}
      <ul className="divide-y divide-[#f0f0f0]">
        {folders?.filter((f, i) => allF || i < 8 || edit === f.slug).map((f) => (
          <li key={f.slug} className="py-3">
            <div className="flex items-start gap-3">
              {f.covers?.[0] ? <img src={f.covers[0]} alt="" className="h-10 w-10 shrink-0 rounded-xl object-cover" /> : <span className="h-10 w-10 shrink-0 rounded-xl bg-[#f0f0f0]" />}
              <div className="min-w-0 flex-1"><div className="text-[14px] font-semibold text-ink">{f.name} <span className="font-normal tabular-nums text-faint">{f.count}</span>{f.origin !== "seed" && <span className="ml-2 text-[11.5px] font-medium text-faint">{f.origin}</span>}</div>
                <div className="line-clamp-2 text-[13px] text-mute">{f.description}{f.typical ? <span className="text-faint"> · {f.typical}</span> : null}</div>
                {f.not_for && <div className="line-clamp-1 text-[12.5px] text-faint"><span className="font-medium text-mute">Not for:</span> {f.not_for}</div>}
                {f.tag_info && (
                  <div className="mt-2 flex items-center gap-2" data-testid={`folder-tag-${f.slug}`}>
                    <Toggle on={f.tag_info.enabled} onChange={(v) => void setTag(f, v)} label={`Tag ${f.tag_info.label}`} />
                    <span className={cn("inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[12.5px] font-medium", f.tag_info.enabled ? "bg-[#f3f3f3] text-ink" : "bg-[#f7f7f7] text-faint line-through")}><Tags size={12} className="text-mute" />{f.tag_info.label}</span>
                    <span className="hidden text-[12px] text-faint sm:inline">{f.tag_info.enabled ? (live.data?.tagCounts[f.tag_info.label] ?? 0) > f.count ? `tag · +${(live.data?.tagCounts[f.tag_info.label] ?? 0) - f.count} from other folders` : "tag" : "tag off"}</span>
                  </div>
                )}</div>
              <Btn size="sm" kind="ghost" onClick={() => { setEdit(f.slug); setForm({ ...folderForm(f), tag: f.tag_info?.label ?? "" }); }}>Edit</Btn>
            </div>
            {edit === f.slug && Form()}
          </li>
        ))}
      </ul>
      {(folders?.length ?? 0) > 8 && <button type="button" onClick={() => setAllF((v) => !v)} className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mute hover:text-ink">{allF ? "Show fewer" : `Show all ${folders!.length} folders`}<ChevronDown size={13} className={cn("transition", allF && "rotate-180")} /></button>}
    </Section>
  );
}

/* ---------------- Schedule ---------------- */

const SCHED: [string, string][] = [["0", "Off"], ["10", "10 min"], ["30", "30 min"], ["60", "1 h"], ["360", "6 h"], ["720", "12 h"], ["1440", "24 h"]];
export const everyLabel = (m: number) => (m < 60 ? `${m} min` : `${m / 60} h`);
const inLabel = (ms: number) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 1 ? "any moment" : m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim(); };
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).replace(/\s?(am|pm)/i, (x) => " " + x.trim().toUpperCase());

function Schedule({ live, s, onSave }: { live: Live; s: SettingsT; onSave: (p: Partial<SettingsT>, m?: string) => void }) {
  const [budget, setBudget] = useState(String(s.budget_monthly_usd));
  useEffect(() => setBudget(String(s.budget_monthly_usd)), [s.budget_monthly_usd]);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  const st = live.status;
  const sch = st?.schedule;
  const mins = s.schedule_minutes ?? s.schedule_hours * 60;
  const pct = st ? Math.min(1, st.month_cost_usd / Math.max(0.01, st.budget_monthly_usd)) : 0;
  // a month = empty polls (one X read each) + what your new bookmarks cost, which doesn't depend on the interval
  const cm = sch?.cost;
  const polls = (m: number) => (m ? 30 * 24 * 60 / m : 0);
  const monthly = (m: number) => (cm && m ? polls(m) * cm.empty_poll + cm.new_cost_month : null);
  const est = monthly(mins);
  return (
    <Section id="schedule" title="Schedule" sub="Refresh on its own while the Pi is on. The clock counts from the last Refresh, yours or scheduled.">
      <Segmented value={String(mins)} options={SCHED} onChange={(v) => onSave({ schedule_minutes: Number(v) } as Partial<SettingsT>, Number(v) ? `Refresh every ${everyLabel(Number(v))}` : "Schedule off")} />
      <div className="mt-3 space-y-1 text-[13px] text-mute">
        {mins > 0 && sch && (sch.paused === "budget" ? <p className="text-ink">Paused: this month’s budget is used up.</p>
          : sch.paused === "x_not_connected" ? <p className="text-ink">Paused: X isn’t connected.</p>
          : sch.paused === "rate_limited" ? <p className="text-ink">Paused: X rate limit, retrying after it lifts.</p>
          : sch.next_at ? <p>Next Refresh <b className="font-semibold text-ink">{inLabel(Date.parse(sch.next_at) - Date.now())}</b>, at {clock(sch.next_at)} IST{sch.last_at ? <> · {everyLabel(mins)} after the last one at {clock(sch.last_at)}</> : null}.</p> : null)}
        {cm && <p>A Refresh that finds nothing costs {usd(cm.empty_poll, 3)} (one page of 10 X reads). Each new bookmark costs about {usd(cm.per_new, 3)} to read and file, however often you check: at your pace ({cm.new_per_month} in the last 30 days) that’s about {usd(cm.new_cost_month, 2)} a month.</p>}
        {cm && est != null && <p>Every {everyLabel(mins)}: about <b className="font-semibold text-ink">{usd(est, 2)} a month</b> ({usd(polls(mins) * cm.empty_poll, 2)} checking + {usd(cm.new_cost_month, 2)} for new bookmarks){est > s.budget_monthly_usd ? <span className="text-[#c4320a]"> · over your ${s.budget_monthly_usd} budget: it pauses when the budget runs out</span> : null}.</p>}
        {cm && <p className="text-faint">Checking cost per month: {SCHED.filter(([v]) => v !== "0").map(([v, l]) => `${l} ${usd(polls(Number(v)) * cm.empty_poll, 2)}`).join(" · ")}</p>}
      </div>
      <div className="mt-6 grid gap-4 border-t border-[#f0f0f0] pt-5 sm:grid-cols-[220px_1fr] sm:items-end">
        <Field label="Monthly budget (USD)" hint="Scheduled refreshes stop when this month’s spend reaches it">
          <div className="flex gap-2"><input className={inputCls} inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} /><Btn kind="secondary" disabled={Number(budget) === s.budget_monthly_usd || !(Number(budget) >= 0)} onClick={() => onSave({ budget_monthly_usd: Number(budget) }, "Budget saved")}>Save</Btn></div>
        </Field>
        <div className="pb-[22px]">
          <div className="flex items-baseline justify-between text-[13px]"><span className="text-mute">This month</span><span className="tabular-nums text-ink">{usd(st?.month_cost_usd ?? 0, 2)} <span className="text-faint">of ${s.budget_monthly_usd}</span></span></div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#efefef]"><div className={cn("h-full rounded-full", pct >= 1 ? "bg-[#e5484d]" : "bg-ink")} style={{ width: `${Math.max(1, pct * 100)}%` }} /></div>
        </div>
      </div>
    </Section>
  );
}

/* ---------------- Diagnostics ---------------- */

function Diagnostics({ live, s }: { live: Live; s: SettingsT | null }) {
  const [list, setList] = useState<{ id: string; title: string; cost: string; last: { at: string; ok: boolean; detail: string } | null }[]>([]);
  useEffect(() => { void api("GET", "/api/diagnostics").then(setList); }, [s?.diagnostics, live.lastRun?.id]);
  const start = useStart(live);
  return (
    <Section id="diagnostics" title="Diagnostics" sub="One-off checks of provider behaviour. Run each once after the keys are in.">
      <ul className="divide-y divide-[#f0f0f0]">
        {list.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
            <Dot tone={!d.last ? "idle" : d.last.ok ? "ok" : "bad"} />
            <div className="min-w-0 flex-1"><div className="text-[13.5px] font-medium text-ink">{d.title}</div>
              <div className="text-[12.5px] text-mute">{d.last ? <>{d.last.detail} <span className="text-faint">· {ago(d.last.at)}</span></> : <span className="text-faint">Not run · {d.cost}</span>}</div></div>
            <Btn size="sm" kind="outline" disabled={!!live.progress} reason={reasonFor(live)} reasonInline={false} onClick={() => start(`/api/diagnostics/${d.id}`)}>Run</Btn>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/* ---------------- Archive ---------------- */

function Archive({ live }: { live: Live }) {
  const [items, setItems] = useState<(Item & { archivedAt: string })[] | null>(null);
  const load = useCallback(() => api("GET", "/api/archive").then(setItems), []);
  useEffect(() => { void load(); }, [load, live.lastRun?.id]);
  return (
    <div>
      {!items?.length ? <p className="text-[13.5px] text-faint">Nothing archived.</p> : (
        <ul className="divide-y divide-[#f0f0f0]">
          {items.map((it) => { const v = visualOf(it); return (
            <li key={it.id} className="flex items-center gap-3 py-2.5">
              {v ? <img src={v.src} alt="" className="h-10 w-10 rounded-lg object-cover" /> : <span className="h-10 w-10 rounded-lg bg-[#f2f2f2]" />}
              <div className="min-w-0 flex-1"><div className="truncate text-[13.5px] font-medium text-ink">{it.author.name} <span className="font-normal text-faint">@{it.author.handle}</span></div><div className="truncate text-[12.5px] text-mute">{it.segments.map((x) => x.v).join("").slice(0, 120)}</div></div>
              <span className="hidden text-[12px] text-faint sm:inline">{ago(it.archivedAt)}</span>
              <a href={it.url} target="_blank" rel="noreferrer" className="grid h-8 w-8 place-items-center rounded-full hover:bg-[#f3f3f3]" aria-label="Open on X"><ExternalLink size={14} /></a>
              <Btn size="sm" kind="ghost" onClick={async () => { const r = await api("POST", `/api/items/${it.id}/restore`); live.patchItem(r.item); live.say("Restored to the library"); void load(); }}><RotateCcw size={13} /> Restore</Btn>
            </li>); })}
        </ul>
      )}
    </div>
  );
}
