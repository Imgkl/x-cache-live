/** Header additions (§13.1): Refresh, "Refreshed 2 h ago", sync menu, progress bar, banners. */
import type { ReactNode } from "react";
import { reasonFor } from "../lib/reasons";
import { useEffect, useRef, useState } from "react";
import { Activity, Check, ChevronDown, CloudDownload, FlaskConical, FolderTree, Gauge, LayoutGrid, RotateCw, Settings, Sparkles, Tags } from "lucide-react";
import { api, ApiError, ago, usd, type Status } from "../lib/api";
import { exactTime, until } from "../lib/time";
import type { Live } from "../hooks/useLive";
import { cn } from "../lib/utils";
import { Btn, Dialog } from "./ui";
import { AppHeader, PageTabs } from "./Header";

const KIND_LABEL: Record<string, string> = { refresh: "Refreshing", fetch_all: "Fetching all", dry_run: "Dry run", reclassify: "Re-classifying", taxonomy_preview: "Previewing taxonomy change", unbookmark: "Unbookmarking", seed_setup: "Preparing seed", eval: "Accuracy test", test: "Checking", suggest: "Suggesting folders" };

export function useStart(live: Live) {
  return async (path: string, body?: unknown, okText?: string) => {
    try {
      const r = await api<{ run_id: number }>("POST", path, body);
      if (okText) live.say(okText);
      void live.refreshStatus();
      return r.run_id;
    } catch (e) {
      const err = e as ApiError;
      live.say(err.code === "busy" ? "Another run is in progress. Try again when it finishes" : err.message, "error");
      return null;
    }
  };
}

/** Pages reachable from every header (top nav + sync menu). */
export const PAGES: { id: string; label: string; tab: string; mobile: string; icon: ReactNode; nav: boolean; parent?: string }[] = [
  { id: "", label: "Library", tab: "Library", mobile: "Library", icon: <LayoutGrid size={15} />, nav: true },
  { id: "teach", label: "Teach", tab: "Teach", mobile: "Teach", icon: <Sparkles size={15} />, nav: true },
  { id: "activity", label: "Activity", tab: "Activity", mobile: "Activity", icon: <Activity size={15} />, nav: true },
  { id: "settings", label: "Settings", tab: "Settings", mobile: "Settings", icon: <Settings size={15} />, nav: true },
  // reached from Activity (the accuracy card) and Settings; the tab row marks their parent
  { id: "eval", label: "Accuracy", tab: "Accuracy", mobile: "Accuracy", icon: <Gauge size={15} />, nav: false, parent: "activity" },
  { id: "taxonomy", label: "Taxonomy change", tab: "Taxonomy", mobile: "Taxonomy", icon: <FolderTree size={15} />, nav: false, parent: "settings" },
];

export function useHashPage() {
  const [p, setP] = useState(() => location.hash.replace(/^#/, "").split(/[/?]/)[0]);
  useEffect(() => {
    const f = () => setP(location.hash.replace(/^#/, "").split(/[/?]/)[0]);
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  return PAGES.some((x) => x.id === p) ? p : "";
}

/** The header every page shares (update 5: same component as Library, plus the centred page tabs). */
export function TopNav({ live }: { live?: Live }) {
  return <><AppHeader live={live} /><PageTabs /></>;
}

export function SyncControls({ live }: { live: Live }) {
  const page = useHashPage();
  const st = live.status;
  const running = !!live.progress;
  const start = useStart(live);
  const [menu, setMenu] = useState(false);
  const [dlg, setDlg] = useState<null | "fetch" | "dry" | "reclassify" | "retag">(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, [menu]);
  const refreshed = st?.last_refresh_at;
  const label = refreshed ? `Refreshed ${ago(refreshed)}` : "Never refreshed";
  const tip = refreshed ? exactTime(refreshed) : st?.snapshot_at ? `Snapshot ${exactTime(st.snapshot_at)}` : "";
  return (
    <div ref={ref} className="relative flex items-center">
      <button type="button" disabled={running || !st?.keys.x_connected} onClick={() => start("/api/sync/refresh")}
        title={reasonFor(live, { needsX: true }) ?? "Refresh: fetch new bookmarks (about $0.01, plus $0.005 for each new post)"}
        className="inline-flex h-10 items-center gap-2 rounded-l-full pl-3 pr-2 text-[13.5px] font-medium text-ink transition hover:bg-[#f3f3f3] disabled:cursor-default disabled:hover:bg-transparent">
        <RotateCw size={16} strokeWidth={2.2} className={cn(running && live.progress?.kind !== "test" && "animate-spin [animation-duration:1.1s]")} />
        <span className="hidden lg:inline">Refresh</span>
      </button>
      <span title={tip} className="hidden whitespace-nowrap pr-1 text-[12.5px] tabular-nums text-faint min-[1420px]:inline">{running ? stageText(live) : label}</span>
      <button type="button" onClick={() => setMenu((v) => !v)} aria-label="Sync menu" aria-expanded={menu}
        className="grid h-10 w-8 place-items-center rounded-r-full text-mute transition hover:bg-[#f3f3f3] hover:text-ink"><ChevronDown size={15} /></button>
      {menu && (
        <div className="pop-menu absolute right-0 top-12 z-50 w-64 rounded-2xl bg-white p-1.5 shadow-[0_0_0_1px_rgba(0,0,0,.06),0_24px_60px_-16px_rgba(0,0,0,.25)]">
          <div className="px-3 pb-2 pt-1.5 text-[12px] text-faint" title={tip}>{label}{st && st.month_cost_usd > 0 ? ` · ${usd(st.month_cost_usd, 2)} this month` : ""}</div>
          <MenuItem icon={<CloudDownload size={15} />} label="Fetch all…" hint="up to $0.80" disabled={running || !st?.keys.x_connected} reason={reasonFor(live, { needsX: true })} onClick={() => { setMenu(false); setDlg("fetch"); }} />
          <MenuItem icon={<FlaskConical size={15} />} label="Dry run…" disabled={running || !st?.keys.x_connected} reason={reasonFor(live, { needsX: true })} onClick={() => { setMenu(false); setDlg("dry"); }} />
          <MenuItem icon={<Sparkles size={15} />} label="Re-classify…" disabled={running} reason={reasonFor(live)} onClick={() => { setMenu(false); setDlg("reclassify"); }} />
          <MenuItem icon={<Tags size={15} />} label="Re-tag library…" disabled={running && !isRetag(live)} reason={reasonFor(live)} onClick={() => { setMenu(false); setDlg("retag"); }} />
          <div className="mx-2 my-1 h-px bg-[#efefef]" />
          {PAGES.filter((x) => x.nav || x.id === "eval").map((x) => (
            <MenuItem key={x.id} icon={x.icon} label={x.label} active={page === x.id}
              onClick={() => { setMenu(false); location.hash = x.id; }} />
          ))}
        </div>
      )}
      <Dialog open={dlg === "fetch"} onClose={() => setDlg(null)} title="Fetch all bookmarks?"
        actions={<><Btn kind="ghost" onClick={() => setDlg(null)}>Cancel</Btn><Btn kind="primary" onClick={() => { setDlg(null); void start("/api/sync/fetch-all", undefined, "Fetch all started"); }}>Fetch all</Btn></>}>
        Reads up to 800 of your most recent bookmarks from X ($0.001 each, so up to $0.80), adds anything missing, and marks posts you removed on X. Each new post adds about $0.005 for its author, pictures and sorting.
      </Dialog>
      <DryRunDialog open={dlg === "dry"} onClose={() => setDlg(null)} onStart={(mode) => { setDlg(null); void start("/api/sync/dry-run", { mode }, "Dry run started. Results will be in Activity"); }} />
      <ReclassifyDialog open={dlg === "reclassify"} onClose={() => setDlg(null)} live={live} />
      <RetagDialog open={dlg === "retag"} onClose={() => setDlg(null)} live={live} />
    </div>
  );
}

function stageText(live: Live) {
  const p = live.progress!;
  if (p.total > 0) return p.stage;
  return KIND_LABEL[p.kind] ?? p.stage;
}

function MenuItem({ icon, label, hint, onClick, disabled, active, reason }: { icon: React.ReactNode; label: string; hint?: string; onClick: () => void; disabled?: boolean; active?: boolean; reason?: string | null }) {
  const why = disabled ? reason : null;
  return (
    <button type="button" disabled={disabled} onClick={onClick} aria-current={active ? "page" : undefined} title={why ?? undefined}
      className={cn("flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium text-ink hover:bg-[#f5f5f5] disabled:cursor-not-allowed disabled:hover:bg-transparent", !why && "disabled:opacity-35", active && "bg-[#f5f5f5]")}>
      <span className={cn(active ? "text-ink" : "text-mute", why && "self-start pt-0.5 opacity-40")}>{icon}</span><span className="min-w-0 flex-1"><span className={cn(why && "opacity-40")}>{label}</span>{why && <span className="block text-[11.5px] font-normal leading-snug text-mute">{why}</span>}</span>{hint && !why && <span className="text-[12px] font-normal text-faint">{hint}</span>}{active && <Check size={14} className="text-ink" />}
    </button>
  );
}

function DryRunDialog({ open, onClose, onStart }: { open: boolean; onClose: () => void; onStart: (m: "refresh" | "fetch_all") => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Dry run"
      actions={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn kind="outline" onClick={() => onStart("fetch_all")}>Fetch all</Btn><Btn kind="primary" onClick={() => onStart("refresh")}>Refresh</Btn></>}>
      Runs the whole pipeline and shows where each new post would go, without saving anything. X reads and AI calls still cost the usual amount ($0.001 per post read, plus about $0.005 for each new one).
    </Dialog>
  );
}

function ReclassifyDialog({ open, onClose, live }: { open: boolean; onClose: () => void; live: Live }) {
  const [scope, setScope] = useState<"to_sort" | "all_sync">("to_sort");
  const [est, setEst] = useState<{ items: number; usd: number } | null>(null);
  const start = useStart(live);
  useEffect(() => { if (open) { setEst(null); void api("POST", "/api/classify/estimate", { scope }).then(setEst).catch(() => setEst(null)); } }, [open, scope]);
  return (
    <Dialog open={open} onClose={onClose} title="Re-classify"
      actions={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn>
        <Btn kind="outline" disabled={!est?.items} onClick={() => { onClose(); void start("/api/classify/reclassify", { scope, dry: true }, "Preview started. Results will be in Activity"); }}>Preview</Btn>
        <Btn kind="primary" disabled={!est?.items} onClick={() => { onClose(); void start("/api/classify/reclassify", { scope, dry: false }, "Re-classifying"); }}>Apply</Btn></>}>
      <div className="grid grid-cols-2 gap-1 rounded-full bg-[#f3f3f3] p-1">
        {(["to_sort", "all_sync"] as const).map((s) => (
          <button key={s} type="button" onClick={() => setScope(s)}
            className={cn("h-8 rounded-full text-[13px] font-medium transition", scope === s ? "bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-mute hover:text-ink")}>
            {s === "to_sort" ? "To sort" : "All new posts"}
          </button>
        ))}
      </div>
      <p className="mt-4">{est ? <>{est.items} posts · about <b className="font-semibold text-ink">{usd(est.usd, 4)}</b>.</> : "Counting…"} Posts you filed yourself are never re-classified automatically. Apply only moves a post when every layer is confident; Preview changes nothing.</p>
    </Dialog>
  );
}

type RetagEst = {
  posts: number; answered: number; to_ask: number; questions: number; tags: string[]; tokens_per_post: number; estimate_usd: number;
  preview: { answered: number; posts_affected: number; tags_to_add: number; by_tag: Record<string, number> };
};
const isRetag = (live: Live) => !!live.progress && /^Re-tagging|^Nothing new to ask/.test(live.progress.stage);

/** Re-tag library: shows the cost first, then asks Jev only the yes/no tag questions for every post. Folders never change.
 *  Answers are kept per post, so a stopped run resumes and a preview can be applied later for free. */
export function RetagDialog({ open, onClose, live }: { open: boolean; onClose: () => void; live: Live }) {
  const [est, setEst] = useState<RetagEst | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const start = useStart(live);
  const running = isRetag(live);
  const busy = !!live.progress && !running;
  const load = () => api<RetagEst>("GET", "/api/tags/retag/estimate").then((e) => { setEst(e); setErr(null); }).catch((e) => setErr((e as ApiError).message));
  useEffect(() => { if (open) { setEst(null); void load(); } }, [open]);
  useEffect(() => { if (open && !running) void load(); }, [live.lastRun?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const cost = est ? (est.to_ask ? `≈ ${usd(est.estimate_usd, 3)}` : "free") : "";
  const applyStored = async () => {
    try { const r = await api<{ tags_added: number; posts_affected: number }>("POST", "/api/tags/retag/apply"); live.say(`Added ${r.tags_added} tags to ${r.posts_affected} posts`); void live.reloadData(); void load(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const p = live.progress;
  const top = est ? Object.entries(est.preview.by_tag).sort((a, b) => b[1] - a[1]).slice(0, 8) : [];
  return (
    <Dialog open={open} onClose={onClose} title="Re-tag library?"
      actions={<><Btn kind="ghost" onClick={onClose}>{running ? "Close" : "Cancel"}</Btn>
        <Btn kind="outline" disabled={!est || running || busy} reason={running ? reasonFor(live) : !est ? "Counting posts…" : null} onClick={() => void start("/api/tags/retag", { apply: false }, "Re-tag preview started")}>Preview only</Btn>
        <Btn kind="primary" data-testid="retag-start" disabled={!est || running || busy} reason={running ? reasonFor(live) : !est ? "Counting posts…" : null} reasonInline={false} onClick={() => void start("/api/tags/retag", { apply: true }, "Re-tagging started")}>Re-tag · {cost || "…"}</Btn></>}>
      {err ? <p className="text-[#c4373a]">{err}</p> : !est ? <p>Estimating…</p> : (
        <div className="space-y-4" data-testid="retag-dialog">
          <p>Asks Jev {est.questions} yes/no tag questions (one per folder tag, plus Free resource, GitHub repo…) about each of your posts and adds the tags it’s sure about. <b className="font-semibold text-ink">Folders never change.</b></p>
          <div className="grid grid-cols-3 gap-2 rounded-2xl bg-[#f7f7f7] p-3 text-center">
            <div><div className="text-[18px] font-semibold tabular-nums text-ink">{est.to_ask}</div><div className="text-[12px] text-mute">posts to ask</div></div>
            <div><div className="text-[18px] font-semibold tabular-nums text-ink">{est.tokens_per_post.toLocaleString("en-US")}</div><div className="text-[12px] text-mute">tokens / post</div></div>
            <div><div className="text-[18px] font-semibold tabular-nums text-ink">{est.to_ask ? usd(est.estimate_usd, 3) : "$0"}</div><div className="text-[12px] text-mute">estimated cost</div></div>
          </div>
          <p className="text-[13px] text-mute">{est.answered > 0 && est.to_ask > 0 ? `${est.answered} of ${est.posts} posts already answered; it picks up where it stopped. ` : ""}Preview asks the same questions and shows what would be added; apply it afterwards for free.</p>
          {running && p && (
            <div className="flex items-center gap-3 text-[13px] text-mute">
              <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-[#efefef]"><span className="absolute inset-y-0 left-0 rounded-full bg-ink transition-[width] duration-500" style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%` }} /></span>
              <span className="tabular-nums">{p.done}/{p.total}</span>
            </div>
          )}
          {est.preview.answered > 0 && (
            <div className="rounded-2xl border border-[#ededed] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1 text-[13.5px] text-ink"><b className="font-semibold">{est.preview.tags_to_add}</b> tags would be added to <b className="font-semibold">{est.preview.posts_affected}</b> posts <span className="text-mute">(from {est.preview.answered} answered)</span></span>
                {est.preview.tags_to_add > 0 && <Btn size="sm" kind="secondary" disabled={running || busy} onClick={applyStored}>Apply these · free</Btn>}
              </div>
              {top.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{top.map(([t, n]) => <span key={t} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#f3f3f3] px-2.5 text-[12.5px] font-medium text-ink">{t}<span className="tabular-nums text-faint">+{n}</span></span>)}</div>}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

export function ProgressLine({ live }: { live: Live }) {
  const p = live.progress;
  if (!p) return null;
  const pct = p.total > 0 ? Math.max(4, (p.done / p.total) * 100) : null;
  return (
    <div className="absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-transparent" title={`${p.stage}${p.total ? ` (${p.done}/${p.total})` : ""}`} role="progressbar" aria-valuenow={p.done} aria-valuemax={p.total || undefined}>
      {pct != null
        ? <div className="h-full bg-ink transition-[width] duration-500 ease-out" style={{ width: `${pct}%` }} />
        : <div className="indeterminate h-full w-1/3 bg-ink" />}
    </div>
  );
}

export function Banners({ st, posts }: { st: Status | null; posts: number }) {
  if (!st) return null;
  const out: { key: string; text: React.ReactNode; action?: React.ReactNode }[] = [];
  const failed = (["openai", "gemini", "typesafe"] as const).filter((k) => st.keys[k].ok === false);
  // on a new install the wall itself (empty) or the import card (stopped) says what to do next
  if (st.setup && (!posts || st.setup.import?.status === "failed")) return null;
  if (!st.keys.x_connected) out.push({ key: "x", text: <>X isn’t connected, so Refresh is off.{posts ? " Your saved posts are all here." : ""}</>, action: <a href="#settings" className="font-semibold text-ink underline decoration-[#cfcfcf] underline-offset-4 hover:decoration-ink">Open Settings</a> });
  else if (st.keys.x_client_id.ok === false) out.push({ key: "xk", text: <>X: {st.keys.x_client_id.detail || "key failed"}</>, action: <a href="#settings" className="font-semibold text-ink underline underline-offset-4">Settings</a> });
  for (const k of failed) out.push({ key: k, text: <>Key failed: {k === "openai" ? "OpenAI" : k === "gemini" ? "Gemini" : "TypeSafe"}{st.keys[k].detail ? ` (${st.keys[k].detail.replace(/^.*\((HTTP \d+)\).*$/, "$1")})` : ""}</>, action: <a href="#settings" className="font-semibold text-ink underline underline-offset-4">Fix in Settings</a> });
  if (st.schedule?.paused === "budget") out.push({ key: "b", text: <>Budget reached ({usd(st.month_cost_usd, 2)} of ${st.budget_monthly_usd}); scheduled refresh paused.</>, action: <a href="#settings/schedule" className="font-semibold text-ink underline underline-offset-4">Change budget</a> });
  if (st.rate_limited_until && Date.parse(st.rate_limited_until) > Date.now()) out.push({ key: "rl", text: <>X rate limit, resumes at {until(st.rate_limited_until)}.</> });
  const rs = st.restore;
  if (!out.length && !rs) return null;
  return (
    <div className="space-y-2 px-4 pt-2 sm:px-8">
      {rs && <RestoreBanner rs={rs} />}
      {out.map((b) => (
        <div key={b.key} className="rise flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-2xl border border-[#ededed] px-4 py-2.5 text-[13.5px] text-mute">
          <span className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-[#e5484d]" />{b.text}</span>{b.action}
        </div>
      ))}
    </div>
  );
}

/** update 4: Misc + Indie tools / apps came back as folders. Shown once, until dismissed. */
function RestoreBanner({ rs }: { rs: NonNullable<Status["restore"]> }) {
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const n = (k: number) => `${k} post${k === 1 ? "" : "s"}`;
  return (
    <div data-testid="restore-banner" className="rise flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-2xl border border-[#d9ead9] bg-[#f6fbf6] px-4 py-3 text-[13.5px] text-ink">
      <span className="flex items-center gap-2.5"><span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#16B364] text-white"><Check size={12} strokeWidth={3} /></span>
        <span>Restored <b className="font-semibold">Misc</b> ({n(rs.misc)}) and <b className="font-semibold">Indie tools</b> ({n(rs.indie)}). Your {rs.user_labels} confirmed labels were kept.</span></span>
      <span className="flex items-center gap-1">
        <a href="#activity/restore" className="inline-flex h-8 items-center rounded-full bg-ink px-3.5 text-[13px] font-medium text-white hover:bg-black">See what moved</a>
        <button type="button" onClick={() => { setGone(true); void api("POST", "/api/taxonomy/restore/dismiss"); }} className="inline-flex h-8 items-center rounded-full px-3 text-[13px] font-medium text-mute hover:bg-white hover:text-ink">Dismiss</button>
      </span>
    </div>
  );
}
