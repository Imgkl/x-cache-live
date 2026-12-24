/**
 * First-time setup (#setup): connect X, add three keys, choose the folders, bring in the bookmarks. Four steps on one page; what's
 * done is read from the server, so it can be left at any point and carried on later, on any device. Only a new install has it.
 */
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { ArrowUpRight, Check, ChevronDown, Copy, Plus, X } from "lucide-react";
import { api, ApiError, usd, type KeyState, type Status } from "../lib/api";
import type { Live } from "../hooks/useLive";
import { copyText } from "../lib/clipboard";
import { addressHelp, count, estimate, X_MOST } from "../lib/setup";
import { cn } from "../lib/utils";
import { startImport } from "../components/ImportCard";
import { Logo } from "../components/Logo";
import { Btn, inputCls, Toast } from "../components/ui";

const field = cn(inputCls, "h-10 text-[14px]");
const works = (k?: KeyState) => !!k?.set && k.ok !== false;
const AI = [
  { name: "openai_api_key", id: "openai", label: "OpenAI", does: "Picks the folder and describes the pictures.", get: "https://platform.openai.com/api-keys", billing: "https://platform.openai.com/settings/organization/billing", note: "Needs a few dollars of credit.", ph: "sk-…" },
  { name: "gemini_api_key", id: "gemini", label: "Google Gemini", does: "Finds posts that are alike, for sorting and for search.", get: "https://aistudio.google.com/apikey", billing: "https://aistudio.google.com/billing", note: "Turn billing on: on the free plan Google may use what you send to improve its products.", ph: "Paste the key" },
  { name: "typesafe_api_key", id: "typesafe", label: "TypeSafe", does: "Checks each pick and adds the tags.", get: "https://console.typesafe.ai/keys", billing: "https://console.typesafe.ai", note: "Needs a little credit.", ph: "Paste the key" },
] as const;

export function SetupPage({ live }: { live: Live }) {
  const st = live.status;
  // what x.com answered, brought back in the address: /#setup?x=connected or ?x_error=…
  const [xError, setXError] = useState<string | null>(() => new URLSearchParams(location.hash.split("?")[1] || "").get("x_error"));
  useEffect(() => { if (location.hash.includes("?")) history.replaceState(null, "", "#setup"); document.title = "Set up X-Cache"; return () => { document.title = "X-Cache"; }; }, []);
  const [picked, setPicked] = useState<number | null>(null); // a step opened by hand; otherwise the first unfinished one is open
  const keys = AI.filter((k) => works(st?.keys[k.id])).length;
  const posts = live.data?.items.length ?? 0;
  const done = [!!st?.keys.x_connected, keys === AI.length, !!st?.setup?.folders || posts > 0, posts > 0];
  const next = done.indexOf(false);
  const open = picked ?? (next < 0 ? 3 : next);
  const toggle = (i: number) => setPicked(open === i ? -1 : i);
  const missing = [!done[0] && "connect X", !done[1] && "add the three keys"].filter(Boolean).join(" and ");
  const skip = async () => { try { await api("POST", "/api/setup/skip"); await live.refreshStatus(); } catch { /* setup is over: the library shows anyway */ } location.hash = ""; };
  const kept = live.data?.folders.length ?? 0;
  return (
    <div className="min-h-screen bg-white pb-28">
      <header className="flex h-16 items-center justify-between px-4 sm:px-8">
        <Logo height={16} className="block text-ink" />
        <Btn kind="ghost" onClick={skip}>{posts ? "Open the library" : "Skip for now"}</Btn>
      </header>
      {st && (
        <main className="mx-auto w-full max-w-[680px] px-4 pt-8 sm:px-8 sm:pt-14">
          <h1 className="rise text-[30px] font-semibold leading-[1.06] tracking-[-0.038em] text-ink sm:text-[40px]">Set up X-Cache</h1>
          <p className="rise mt-3 max-w-[520px] text-[15px] leading-[1.55] text-mute">Four steps, then your bookmarks start coming in. Your keys are kept on this machine only. You can stop anywhere and carry on later.</p>
          <ol className="mt-9 border-b border-[#ededed] sm:mt-11">
            <Step n={1} title="Connect X" done={done[0]} open={open === 0} onToggle={() => toggle(0)}
              sum={done[0] ? `Connected as @${st.x_user?.username}` : "So X-Cache can read your bookmarks"}>
              <ConnectX live={live} st={st} error={xError} clear={() => setXError(null)} />
            </Step>
            <Step n={2} title="Add three AI keys" done={done[1]} open={open === 1} onToggle={() => toggle(1)}
              sum={done[1] ? "OpenAI, Google Gemini and TypeSafe all work" : keys ? `${keys} of 3 added` : "They read each post and decide where it goes"}>
              <p className="text-[14px] leading-[1.55] text-mute">You pay each of them directly. Together they come to about {usd(0.002, 3)} a post.</p>
              <div className="mt-2 divide-y divide-[#f0f0f0]">{AI.map((k) => <KeyField key={k.id} k={k} state={st.keys[k.id]} live={live} />)}</div>
            </Step>
            <Step n={3} title="Choose your folders" done={done[2]} open={open === 2} onToggle={() => toggle(2)}
              sum={done[2] ? `${count(kept, "folder")}` : "Start from the ones here, or add your own"}>
              {posts ? <p className="text-[14px] leading-[1.55] text-mute">There are posts in them now. <a href="#settings/folders" className="font-medium text-ink underline decoration-[#cfcfcf] underline-offset-4 hover:decoration-ink">Add or reword folders in Settings</a>.</p>
                : <Folders live={live} onSaved={() => setPicked(null)} />}
            </Step>
            <Step n={4} title="Bring in your bookmarks" done={done[3]} open={open === 3} onToggle={() => toggle(3)}
              sum={done[3] ? `${count(posts, "post")} so far` : "A few first, or all at once"}>
              {posts || live.progress?.kind === "fetch_all"
                ? <Btn kind="primary" onClick={() => { location.hash = ""; }}>Open the library</Btn>
                : <BringIn live={live} st={st} missing={missing} />}
            </Step>
          </ol>
        </main>
      )}
      <Toast toast={live.toast} />
    </div>
  );
}

function Step({ n, title, sum, done, open, onToggle, children }: { n: number; title: string; sum: ReactNode; done: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <li className="border-t border-[#ededed]" data-testid={`step-${n}`} data-done={done}>
      <h2>
        <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={`step-${n}-body`} className="group flex w-full items-center gap-3.5 py-5 text-left">
          <span className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-full text-[13px] font-semibold tabular-nums transition-colors duration-300", done ? "bg-[#16B364] text-white" : open ? "bg-ink text-white" : "bg-[#f1f1f1] text-mute")}>
            {done ? <Check size={15} strokeWidth={3} className="pop-in" aria-label="Done" /> : n}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold leading-tight tracking-[-0.02em] text-ink">{title}</span>
            <span className="mt-1 block text-[13.5px] font-normal text-mute">{sum}</span>
          </span>
          <ChevronDown size={18} className={cn("shrink-0 text-faint transition duration-300 group-hover:text-ink", open && "rotate-180")} />
        </button>
      </h2>
      <div id={`step-${n}-body`} className={cn("grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(.2,.75,.2,1)]", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        {/* the small side padding keeps focus rings from being cut off by overflow-hidden */}
        <div className="-mx-1 overflow-hidden px-1"><div className="pb-8 pt-1 sm:pl-[42px]">{open && children}</div></div>
      </div>
    </li>
  );
}

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-ink underline decoration-[#cfcfcf] underline-offset-4 hover:decoration-ink">{children}<ArrowUpRight size={14} /></a>;
}

/** Something to copy letter for letter. */
function Copyable({ text, label, onFail }: { text: string; label: string; onFail: () => void }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="flex items-center gap-1 rounded-xl bg-[#f6f6f6] py-1 pl-3 pr-1">
      <code className="min-w-0 flex-1 break-all py-1.5 text-[13px] leading-snug text-ink">{text}</code>
      <button type="button" aria-label={label} title={label} onClick={async () => { if (await copyText(text)) { setOk(true); setTimeout(() => setOk(false), 1400); } else onFail(); }}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-mute transition hover:bg-[#e9e9e9] hover:text-ink">{ok ? <Check size={15} className="text-[#0e8a4a]" /> : <Copy size={15} />}</button>
    </div>
  );
}

function Err({ children }: { children: ReactNode }) { return <p role="alert" className="text-[13.5px] leading-[1.5] text-[#c4320a]">{children}</p>; }

/* ---------------- 1 · X ---------------- */

function ConnectX({ live, st, error, clear }: { live: Live; st: Status; error: string | null; clear: () => void }) {
  const [cb, setCb] = useState<string | null>(null);
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { void api<{ current: string }>("GET", "/api/x/callback-url").then((r) => setCb(r.current)).catch(() => {}); }, []);
  const saved = st.keys.x_client_id;
  const noCopy = () => live.say("Couldn’t copy. Select the text and copy it by hand", "error");
  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null); clear();
    try { if (id.trim()) await api("PUT", "/api/secrets/x_client_id", { value: id.trim() }); location.href = "/auth/x/start?from=setup"; }
    catch (x) { setErr((x as ApiError).message.replace(/^value: /, "")); setBusy(false); }
  };
  if (st.keys.x_connected) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-[14px] text-mute">
        <span>X-Cache reads the bookmarks of <b className="font-semibold text-ink">@{st.x_user?.username}</b>.</span>
        <Btn size="sm" kind="outline" onClick={async () => { await api("POST", "/api/x/disconnect"); void live.refreshStatus(); }}>Use another account</Btn>
      </div>
    );
  }
  const help = addressHelp(location.origin);
  return (
    <form onSubmit={connect} className="space-y-6">
      {help && <Address help={help} noCopy={noCopy} />}
      <Do title="Make an app at X">
        Open the <Ext href="https://console.x.com">X developer console</Ext>, signed in to the account whose bookmarks you want, and create an app. The name and description can be anything.
      </Do>
      <Do title="Let it sign you in">
        In the app’s authentication settings choose <b className="font-semibold text-ink">Native App</b> and add this callback address. The website can be your X profile. If it asks about permissions, choose Read and write.
        <div className="mt-2.5">{cb && <Copyable text={cb} label="Copy the callback address" onFail={noCopy} />}</div>
      </Do>
      <Do title="Add some credit">X charges about $0.004 for each bookmark it hands over with its pictures. $5 covers everything it will give you.</Do>
      <Do title="Paste the app’s Client ID">
        It’s under Keys and tokens. You don’t need any of the other keys there.
        <div className="mt-2.5 flex flex-wrap gap-2">
          <input aria-label="X Client ID" className={cn(field, "min-w-[200px] flex-1 font-mono text-[13px]")} value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" spellCheck={false} autoCapitalize="none"
            placeholder={saved.set ? `Saved, ends in ${saved.last4}` : "Client ID"} />
          <Btn type="submit" kind="primary" className="h-10 px-5" disabled={busy || (!id.trim() && !saved.set)}>{busy ? "Opening x.com…" : "Connect X"}</Btn>
        </div>
        {(err || error) && <div className="mt-2.5"><Err>{err ?? `X didn’t connect: ${error}.`.replace(/\.\.$/, ".")}</Err></div>}
      </Do>
    </form>
  );
}

function Do({ title, children }: { title: string; children: ReactNode }) {
  return <div><h3 className="text-[14px] font-semibold tracking-[-0.01em] text-ink">{title}</h3><div className="mt-1 text-[14px] leading-[1.55] text-mute">{children}</div></div>;
}

/** X documents https addresses and http://127.0.0.1 only. Said before anything is registered there, not after it fails. */
function Address({ help, noCopy }: { help: NonNullable<ReturnType<typeof addressHelp>>; noCopy: () => void }) {
  return (
    <div className="rounded-2xl border border-[#f0dcc0] bg-[#fffaf2] p-4 text-[14px] leading-[1.55] text-[#5c4a2f]" data-testid="address-help">
      {help.kind === "localhost"
        ? <>X takes 127.0.0.1, not localhost. <a href={help.open} className="font-medium text-ink underline underline-offset-4">Open X-Cache at {help.open.replace("http://", "")}</a> and carry on there.</>
        : <>
          <b className="font-semibold text-ink">Open X-Cache another way for this step.</b> X only promises to work with https addresses and with 127.0.0.1, and this page is at {help.origin}. Either of these does it; then sign in there and carry on.
          <div className="mt-3 font-medium text-ink">With an SSH tunnel, run this on your computer</div>
          <div className="mt-1.5"><Copyable text={help.tunnel} label="Copy the tunnel command" onFail={noCopy} /></div>
          <div className="mt-1.5">and open <a className="font-medium text-ink underline underline-offset-4" href={help.open}>{help.open}</a>.</div>
          <div className="mt-3 font-medium text-ink">With Tailscale, run this on the server</div>
          <div className="mt-1.5"><Copyable text={help.serve} label="Copy the Tailscale command" onFail={noCopy} /></div>
          <div className="mt-1.5">and open the https address it prints.</div>
        </>}
    </div>
  );
}

/* ---------------- 2 · keys ---------------- */

function KeyField({ k, state, live }: { k: (typeof AI)[number]; state: KeyState; live: Live }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const ok = works(state) && !replace;
  /** Saved and tried out in one go, right after pasting. Without a value: the saved one is tried again. */
  const check = async (value: string) => {
    setBusy(true); setErr(null);
    try {
      if (value) await api("PUT", `/api/secrets/${k.name}`, { value });
      const r = await api<{ ok: boolean; detail: string }>("POST", `/api/secrets/${k.name}/test`);
      if (r.ok) { setV(""); setReplace(false); }
    } catch (e) { setErr((e as ApiError).message.replace(/^value: /, "")); }
    await live.refreshStatus();
    setBusy(false);
  };
  const failed = err ?? (state.set && state.ok === false && !busy ? `${k.label} didn’t accept it: ${state.detail || "no reason given"}` : null);
  return (
    <div className="py-5 last:pb-0" data-testid={`key-${k.id}`}>
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink">{k.label}</h3>
        {ok ? <span className="flex items-center gap-1.5 text-[13px] text-mute"><Check size={14} strokeWidth={2.6} className="text-[#0e8a4a]" />Works<span className="hidden tabular-nums text-faint sm:inline">ends in {state.last4}</span>
          <button type="button" onClick={() => setReplace(true)} className="ml-1.5 font-medium text-ink underline decoration-[#cfcfcf] underline-offset-4 hover:decoration-ink">Replace</button></span>
          : <span className="text-[13.5px]"><Ext href={k.get}>Get a key</Ext></span>}
      </div>
      <p className="mt-1 text-[13.5px] leading-[1.5] text-mute">{k.does}{!ok && <> {k.note} <a href={k.billing} target="_blank" rel="noreferrer" className="underline decoration-[#cfcfcf] underline-offset-4 hover:text-ink">Billing</a></>}</p>
      {!ok && (
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void check(v.trim()); }}>
          <input type="password" aria-label={`${k.label} key`} className={cn(field, "min-w-[200px] flex-1 font-mono text-[13px]")} value={v} placeholder={state.set ? `Saved, ends in ${state.last4}` : k.ph} autoComplete="off" spellCheck={false} disabled={busy}
            onChange={(e) => setV(e.target.value)} onPaste={(e) => { const t = e.clipboardData.getData("text").trim(); if (!t) return; e.preventDefault(); setV(t); void check(t); }} />
          <Btn type="submit" kind="secondary" className="h-10 px-5" disabled={busy || (!v.trim() && !state.set)}>{busy ? "Checking…" : !v.trim() && state.set ? "Try again" : "Add"}</Btn>
        </form>
      )}
      {!ok && failed && <div className="mt-2.5"><Err>{failed}</Err></div>}
    </div>
  );
}

/* ---------------- 3 · folders ---------------- */

type Choice = { slug: string; name: string; description: string; typical: string; on: boolean; added: boolean; fixed: boolean };

function Folders({ live, onSaved }: { live: Live; onSaved: () => void }) {
  const [list, setList] = useState<Choice[] | null>(null);
  const [form, setForm] = useState<{ name: string; description: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { void api<Choice[]>("GET", "/api/setup/folders").then(setList).catch((e) => setErr((e as ApiError).message)); }, []);
  const on = useMemo(() => list?.filter((f) => f.on).length ?? 0, [list]);
  if (!list) return err ? <Err>{err}</Err> : null;
  const set = (slug: string, v: boolean) => setList(list.map((f) => (f.slug === slug ? { ...f, on: v } : f)));
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const name = form!.name.trim(), description = form!.description.trim();
    if (list.some((f) => f.on && f.name.toLowerCase() === name.toLowerCase())) { setErr(`There’s already a folder called ${name}`); return; }
    setErr(null);
    setList([...list.filter((f) => !f.fixed), { slug: `new:${name}`, name, description, typical: "", on: true, added: true, fixed: false }, ...list.filter((f) => f.fixed)]);
    setForm(null);
  };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const fresh = list.filter((f) => f.slug.startsWith("new:") && f.on);
      await api("PUT", "/api/setup/folders", { keep: list.filter((f) => f.on && !f.slug.startsWith("new:")).map((f) => f.slug), add: fresh.map(({ name, description }) => ({ name, description })) });
      await Promise.all([live.reloadData(), live.refreshStatus()]);
      onSaved();
    } catch (e) { setErr((e as ApiError).message); setBusy(false); }
  };
  return (
    <div>
      <p className="text-[14px] leading-[1.55] text-mute">Switch off what you don’t need. Once posts are in, you can add and reword folders in Settings, but not remove one.</p>
      <ul className="mt-3 divide-y divide-[#f3f3f3]" data-testid="folder-choice">
        {list.map((f) => {
          const isNew = f.slug.startsWith("new:");
          return (
            <li key={f.slug}>
              <button type="button" role="checkbox" aria-checked={f.on} disabled={f.fixed} title={f.description} onClick={() => (isNew ? setList(list.filter((x) => x !== f)) : set(f.slug, !f.on))}
                className={cn("group flex w-full items-start gap-3 py-2.5 text-left sm:items-center", f.fixed && "cursor-default")}>
                <span className={cn("mt-px grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full transition sm:mt-0", f.on ? (f.fixed ? "bg-[#c9c9c9] text-white" : "bg-ink text-white") : "ring-1 ring-inset ring-[#cfcfcf] group-hover:ring-[#8f8f8f]")}>{f.on && <Check size={11} strokeWidth={3.5} />}</span>
                <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
                  <span className={cn("block text-[14px] font-semibold leading-tight tracking-[-0.01em] transition-colors sm:w-[128px] sm:shrink-0", f.on ? "text-ink" : "text-faint")}>{f.name}</span>
                  <span className={cn("mt-0.5 block truncate text-[13px] transition-colors sm:mt-0", f.on ? "text-mute" : "text-[#c2c2c2]")}>{f.fixed ? "always there: jokes, chatter and what fits nowhere else" : f.typical || f.description}</span>
                </span>
                {isNew && <X size={15} className="mt-0.5 shrink-0 text-mute sm:mt-0" aria-label="Remove" />}
              </button>
            </li>
          );
        })}
      </ul>
      {form ? (
        <form onSubmit={add} className="mt-3 grid gap-2 rounded-2xl bg-[#f7f7f7] p-3.5 sm:grid-cols-[180px_1fr_auto]">
          <input aria-label="Folder name" autoFocus className={cn(field, "bg-white")} maxLength={25} placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input aria-label="What goes in it" className={cn(field, "bg-white")} maxLength={400} placeholder="What goes in it, in a few words" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <span className="flex gap-1"><Btn type="submit" kind="secondary" className="h-10 bg-white" disabled={!form.name.trim() || !form.description.trim()}>Add</Btn><Btn kind="ghost" className="h-10" onClick={() => { setForm(null); setErr(null); }}>Cancel</Btn></span>
        </form>
      ) : <Btn kind="ghost" className="-ml-2 mt-2 px-3" disabled={on >= 25} reason="25 folders is the most there can be" onClick={() => setForm({ name: "", description: "" })}><Plus size={15} /> Add your own</Btn>}
      {err && <div className="mt-3"><Err>{err}</Err></div>}
      <div className="mt-5"><Btn kind="primary" className="h-10 px-5" disabled={busy || !!form || on < 2} onClick={save}>{busy ? "Saving…" : `Use these ${on} folders`}</Btn></div>
    </div>
  );
}

/* ---------------- 4 · bookmarks ---------------- */

const AMOUNTS: { limit: number | null; label: string; sub: string }[] = [
  { limit: 50, label: "The latest 50", sub: "See how they’re sorted first. The rest is one click after that." },
  { limit: 200, label: "The latest 200", sub: "" },
  { limit: null, label: "All of them", sub: `X hands out the latest ${X_MOST} at most.` },
];

function BringIn({ live, st, missing }: { live: Live; st: Status; missing: string }) {
  const [limit, setLimit] = useState<number | null>(st.setup?.import ? st.setup.import.limit : 50);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const last = st.setup?.import;
  const failed = err ?? (last && last.status !== "running" && last.error ? (last.error === "server restarted" ? "X-Cache was restarted before anything was saved" : last.error) : null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await startImport(live, limit); window.scrollTo(0, 0); location.hash = ""; }
    catch (e) { setErr((e as ApiError).message); setBusy(false); }
  };
  return (
    <div>
      <div role="radiogroup" aria-label="How many bookmarks" className="divide-y divide-[#f0f0f0] overflow-hidden rounded-2xl border border-[#e6e6e6]">
        {AMOUNTS.map((a) => {
          const e = estimate(a.limit ?? X_MOST), on = limit === a.limit;
          return (
            <label key={a.label} className={cn("flex cursor-pointer items-start gap-3 px-4 py-3.5 transition has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2", on ? "bg-[#f7f7f7]" : "hover:bg-[#fafafa]")}>
              <input type="radio" name="amount" checked={on} onChange={() => setLimit(a.limit)} className="sr-only" />
              <span className={cn("mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full transition", on ? "bg-ink" : "ring-1 ring-inset ring-[#cfcfcf]")}>{on && <span className="h-1.5 w-1.5 rounded-full bg-white" />}</span>
              <span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold tracking-[-0.01em] text-ink">{a.label}</span>{a.sub && <span className="mt-0.5 block text-[13px] leading-[1.45] text-mute">{a.sub}</span>}</span>
              <span className="shrink-0 text-right text-[13px] leading-[1.45] tabular-nums text-mute">{a.limit ? "" : "up to "}{e.minutes} min<span className="block text-faint">{usd(e.usd, 2)}</span></span>
            </label>
          );
        })}
      </div>
      {failed && <div className="mt-4"><Err>{failed}{/[.!?]$/.test(failed) ? "" : "."}</Err></div>}
      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Btn kind="primary" className="h-10 px-5" disabled={busy || !!missing || !!live.progress} onClick={go}>{busy ? "Starting…" : "Bring them in"}</Btn>
        <span className="text-[13px] text-mute">{missing ? `First ${missing}.` : "It carries on when you close the page."}</span>
      </div>
    </div>
  );
}
