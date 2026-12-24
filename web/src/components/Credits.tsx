/** update 5: Activity › Credits. The provider's own number where it has an API for it (X balance; OpenAI spend with an
 *  admin key); otherwise what X-Cache measured, labelled as such, with a link to the provider's billing page. */
import { useEffect, useState } from "react";
import { ArrowUpRight, KeyRound, RotateCw } from "lucide-react";
import { api, ApiError, ago, exactTime, money, usd, type Credit, type Credits } from "../lib/api";
import type { Live } from "../hooks/useLive";
import { cn } from "../lib/utils";
import { Btn, Card, Dialog, inputCls } from "./ui";

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function CreditsCard({ live }: { live: Live }) {
  const [d, setD] = useState<Credits | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyDlg, setKeyDlg] = useState(false);
  const load = (force = false) => {
    setBusy(force);
    return api<Credits>(force ? "POST" : "GET", force ? "/api/credits/refresh" : "/api/credits")
      .then((x) => { setD(x); setErr(null); })
      .catch((e) => setErr((e as ApiError).message))
      .finally(() => setBusy(false));
  };
  useEffect(() => { void load(); }, [live.lastRun?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const st = live.status;
  const checked = d?.providers.map((p) => p.checked_at).filter(Boolean).sort().pop() ?? null;
  const spent = st?.month_cost_usd ?? 0, budget = st?.budget_monthly_usd ?? 5;
  const share = budget > 0 ? Math.min(1, spent / budget) : 0;
  return (
    <Card id="credits" title="Credits" className="credits" flush
      sub={<>What’s left with each provider, straight from the provider where it offers that. {checked ? <span title={exactTime(checked)}>Checked {ago(checked)}.</span> : null}</>}
      right={<Btn size="sm" kind="outline" onClick={() => void load(true)} disabled={busy}><RotateCw size={13} className={cn(busy && "animate-spin")} /> {busy ? "Checking…" : "Check now"}</Btn>}>
      <div data-testid="credits-card">
        {err && <p className="px-5 pb-5 text-[13px] text-[#c4320a] sm:px-7">{err}</p>}
        <div className="grid grid-cols-1 border-t border-[#f0f0f0] sm:grid-cols-2 lg:grid-cols-4">
          {(d?.providers ?? [null, null, null, null]).map((p, i) => (
            <div key={p?.provider ?? i} className={cn("min-w-0 px-5 py-5 sm:px-7 sm:py-6", i > 0 && "border-t border-[#f0f0f0] sm:border-t-0", i % 2 === 1 && "sm:border-l", i >= 2 && "sm:border-t lg:border-t-0", i > 0 && "lg:border-l", "border-[#f0f0f0]")}>
              {p ? <ProviderCredit p={p} onKey={() => setKeyDlg(true)} /> : <div className="space-y-3"><div className="skel h-3 w-16" /><div className="skel h-7 w-24" /><div className="skel h-3 w-32" /></div>}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-[#f0f0f0] bg-[#fbfbfb] px-5 py-4 text-[13px] sm:px-7">
          <span className="text-mute">X-Cache spent <b className="font-semibold tabular-nums text-ink">{money(spent)}</b> of your <b className="font-semibold tabular-nums text-ink">${budget}</b> monthly budget</span>
          <span className="relative h-1.5 min-w-[120px] flex-1 overflow-hidden rounded-full bg-[#ececec]"><span className={cn("absolute inset-y-0 left-0 rounded-full", share >= 1 ? "bg-[#e5484d]" : "bg-ink")} style={{ width: `${share * 100}%` }} /></span>
          <a href="#settings/schedule" className="font-medium text-ink underline decoration-[#d4d4d4] underline-offset-4 hover:decoration-ink">Change budget</a>
        </div>
      </div>
      <AdminKeyDialog open={keyDlg} onClose={() => setKeyDlg(false)} current={d?.providers.find((p) => p.provider === "openai")?.admin_key} live={live} onSaved={() => void load()} />
    </Card>
  );
}

function SourceTag({ p }: { p: Credit }) {
  const live = p.source !== "tracked";
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[11.5px] font-medium", live ? "text-[#0e8a4a]" : "text-faint")} title={live ? `Reported by ${p.name}` : "Measured by X-Cache from its own calls"}>
      <span className={cn("h-1.5 w-1.5 rounded-full", live ? "bg-[#16B364]" : "bg-[#cfcfcf]")} />
      {p.source === "balance" ? `Live from ${p.name}` : p.source === "spend" ? `Billed · ${p.name}` : "Tracked by X-Cache"}
    </span>
  );
}

function ProviderCredit({ p, onKey }: { p: Credit; onKey: () => void }) {
  const grant = p.free_grants.find((g) => g.expires_at);
  return (
    <div className="flex h-full flex-col" data-provider={p.provider}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-ink">{p.name}</span>
        <SourceTag p={p} />
      </div>
      {p.source === "balance" ? (<>
        <div className="mt-3 flex items-baseline gap-1.5"><span className="text-[30px] font-semibold leading-none tracking-[-0.04em] tabular-nums text-ink">{money(p.balance_usd)}</span><span className="text-[13px] text-mute">left</span></div>
        <div className="mt-2 text-[12.5px] leading-snug text-mute">
          {p.prepaid_usd != null && <>{money(p.prepaid_usd)} prepaid</>}{p.free_usd ? <> · {money(p.free_usd)} free</> : null}
          {grant?.expires_at && <span className="block text-faint">Free credit expires {fmtDate(grant.expires_at)}</span>}
        </div>
        <div className="mt-1 text-[12px] text-faint">X-Cache used {money(p.tracked_month_usd)} this month</div>
      </>) : p.source === "spend" ? (<>
        <div className="mt-3 flex items-baseline gap-1.5"><span className="text-[30px] font-semibold leading-none tracking-[-0.04em] tabular-nums text-ink">{money(p.provider_month_usd)}</span><span className="text-[13px] text-mute">billed this month</span></div>
        <div className="mt-2 text-[12.5px] leading-snug text-mute">Whole organisation, from OpenAI’s Costs API. The balance itself is only on their site.</div>
        <div className="mt-1 text-[12px] text-faint">X-Cache used {money(p.tracked_month_usd)} of it</div>
      </>) : (<>
        <div className="mt-3 flex items-baseline gap-1.5"><span className="text-[30px] font-semibold leading-none tracking-[-0.04em] tabular-nums text-ink">{p.tracked_month_usd > 0 && p.tracked_month_usd < 0.01 ? usd(p.tracked_month_usd) : money(p.tracked_month_usd)}</span><span className="text-[13px] text-mute">used this month</span></div>
        <div className="mt-2 text-[12.5px] leading-snug text-mute">{p.error ? <span className="text-[#b54708]">{p.error}. </span> : null}{p.provider === "x" || p.provider === "openai" ? p.note : p.provider === "gemini" ? "Google has no balance API for Gemini keys." : "TypeSafe has no balance API."}</div>
        <div className="mt-1 text-[12px] text-faint">{money(p.tracked_total_usd)} since install</div>
      </>)}
      <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 pt-4 text-[12.5px] font-medium">
        <a href={p.billing_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-ink hover:underline">{p.source === "balance" ? "Top up" : "See balance"}<ArrowUpRight size={13} /></a>
        {p.provider === "openai" && (p.admin_key?.set
          ? <button type="button" onClick={onKey} className="inline-flex items-center gap-1 text-mute hover:text-ink"><KeyRound size={12} />Admin key ••••{p.admin_key.last4}</button>
          : <button type="button" onClick={onKey} className="inline-flex items-center gap-1 text-mute hover:text-ink"><KeyRound size={12} />Add admin key</button>)}
      </div>
    </div>
  );
}

function AdminKeyDialog({ open, onClose, current, live, onSaved }: { open: boolean; onClose: () => void; current?: { set: boolean; last4: string | null }; live: Live; onSaved: () => void }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setV(""); }, [open]);
  const save = async () => {
    setBusy(true);
    try { await api("PUT", "/api/credits/openai-admin-key", { value: v.trim() }); live.say("OpenAI admin key saved"); onSaved(); onClose(); }
    catch (e) { live.say((e as ApiError).message, "error"); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try { await api("DELETE", "/api/credits/openai-admin-key"); live.say("OpenAI admin key removed"); onSaved(); onClose(); }
    catch (e) { live.say((e as ApiError).message, "error"); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title="OpenAI admin key (optional)"
      actions={<>{current?.set && <Btn kind="danger" disabled={busy} onClick={remove}>Remove</Btn>}<span className="flex-1" /><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn kind="primary" disabled={busy || !v.trim()} onClick={save}>Save</Btn></>}>
      <p>OpenAI has no API for your remaining balance. With an <b className="font-semibold text-ink">admin key</b>, X-Cache can read what OpenAI billed this month (Costs API). Your normal key can’t.</p>
      <p className="mt-2">Admin keys can manage your whole organisation, so only add one if you’re comfortable keeping it on this Pi. It stays in <code className="rounded bg-[#f3f3f3] px-1 text-[12.5px]">data/secrets.json</code> and is used for nothing else. Create one at <a className="font-medium text-ink underline underline-offset-4" href="https://platform.openai.com/settings/organization/admin-keys" target="_blank" rel="noreferrer">platform.openai.com › Admin keys</a>.</p>
      <input type="password" autoComplete="off" spellCheck={false} value={v} onChange={(e) => setV(e.target.value)} placeholder={current?.set ? `••••${current.last4} (paste to replace)` : "sk-admin-…"} aria-label="OpenAI admin key"
        className={cn(inputCls, "mt-4 h-10 font-mono text-[13px]")} />
    </Dialog>
  );
}
