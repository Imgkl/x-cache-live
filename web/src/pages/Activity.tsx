/** Activity (#activity, §13.6): every run with its costs; expand for items, decisions, API calls, errors. */
import { useEffect, useState } from "react";
import { Activity as ActivityIcon, ChevronDown } from "lucide-react";
import { api, ago, usd, type Run, type RunDetail } from "../lib/api";
import { exactTime } from "../lib/time";
import type { Live } from "../hooks/useLive";
import { cn, previewText, visualOf } from "../lib/utils";
import type { Item } from "../types";
import { Btn, Card, Dot, Empty, Page, Select, Toast } from "../components/ui";
import { CreditsCard } from "../components/Credits";
import { AccuracyCard } from "../components/AccuracyCard";

const KIND: Record<string, string> = {
  refresh: "Refresh", fetch_all: "Fetch all", dry_run: "Dry run", reclassify: "Re-classify", unbookmark: "Unbookmark", seed_setup: "Prepare seed",
  eval: "Accuracy test", suggest: "Suggest folders", test: "Key test", retry: "Retry", file: "File",
};
const OUT: Record<string, string> = { auto_filed: "Auto-filed", rule: "Rule", to_sort: "To sort", error: "Error", other: "Other" };

function statLine(r: Run) {
  const s = r.stats || {};
  const p: string[] = [];
  if (r.params?.purpose === "taxonomy_restore") return `${s.misc ?? 0} back to Misc · ${s.indie ?? 0} back to Indie tools / apps · ${s.user_labels ?? 0} confirmed labels kept · no API calls`;
  if (r.params?.purpose === "retag") return s.posts != null ? `${s.asked ?? 0} asked · ${s.reused ?? 0} reused · ${s.tags_to_add ?? 0} tags ${s.applied ? "added" : "would be added"} to ${s.posts_affected ?? 0} posts${s.errors ? ` · ${s.errors} errors` : ""}` : "";
  if (r.params?.purpose === "learn") return s.rules == null ? "" : s.boundaries ? `${s.rules} rules rewritten on ${s.boundaries} boundaries${s.total != null ? ` · ${s.total} in the guide` : ""}` : "No new answers since the last time · rules unchanged";
  if (r.params?.purpose === "taxonomy_preview") return s.posts != null ? `${s.posts} posts re-read · ${(s.all_three ?? 0) + (s.two_of_three ?? 0)} would move · ${s.to_sort ?? 0} to To sort${s.errors ? ` · ${s.errors} errors` : ""}` : "";
  if (r.kind === "test") return s.check ? `Diagnostic ${String(s.check).toUpperCase()}` : r.params?.key ? `${r.params.key} key` : "";
  if (r.kind === "unbookmark") return r.status === "ok" ? `Removed post ${r.params?.item ?? ""} from your X bookmarks` : "";
  if (s.new != null) p.push(`${s.new} new`);
  if (s.repaired) p.push(`${s.repaired} fixed`);
  if (s.auto_filed) p.push(`${s.auto_filed} auto-filed`);
  if (s.rule_filed) p.push(`${s.rule_filed} by rule`);
  if (s.unsure) p.push(`${s.unsure} filed unsure`);
  if (s.to_sort) p.push(`${s.to_sort} to sort`);
  if (s.moved != null) p.push(`${s.moved} moved`);
  if (s.removed_flagged) p.push(`${s.removed_flagged} removed on X`);
  if (s.embedded != null) p.push(`${s.embedded} embedded`);
  if (s.captioned != null) p.push(`${s.captioned} captioned`);
  if (s.items != null && r.kind === "eval") p.push(`${s.items} posts`);
  if (s.errors) p.push(`${s.errors} errors`);
  if (s.x_resources != null) p.push(`${s.x_resources} read from X`);
  return p.join(" · ");
}

export function ActivityPage({ live }: { live: Live }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [kind, setKind] = useState("");
  useEffect(() => { void api<Run[]>("GET", `/api/runs?limit=100${kind ? `&kind=${kind}` : ""}`).then(setRuns); }, [kind, live.lastRun?.id, live.progress?.id]);
  // #activity/restore (link in the "folders restored" banner) opens that entry
  const wantRestore = typeof location !== "undefined" && /^#activity\/restore/.test(location.hash);
  useEffect(() => {
    if (!wantRestore || !runs) return;
    const r = runs.find((x) => x.params?.purpose === "taxonomy_restore");
    if (r) { setOpen(r.id); setTimeout(() => document.getElementById(`run-${r.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" }), 50); }
  }, [wantRestore, runs]);
  const kinds = ["", "refresh", "fetch_all", "dry_run", "reclassify", "unbookmark", "seed_setup", "eval", "test"] as const;
  return (
    <Page live={live} title="Activity" sub="How well it files, every run with what it did and cost, and what’s left with each provider.">
      <AccuracyCard live={live} />
      <CreditsCard live={live} />
      <Card flush title="Runs" sub={runs ? `${runs.length}${runs.length === 100 ? "+" : ""} ${kind ? KIND[kind].toLowerCase() + " " : ""}run${runs.length === 1 ? "" : "s"}, newest first. Open one for its items, decisions and API calls.` : undefined}
        right={<Select label="Show runs" value={kind} onChange={setKind} options={kinds.map((k) => [k, k ? KIND[k] : "All runs"] as [string, string])} />}>
        {!runs ? <div className="space-y-px border-t border-[#f0f0f0] p-5 sm:p-7">{[0, 1, 2, 3].map((i) => <div key={i} className="skel mb-3 h-5" style={{ width: `${70 - i * 9}%` }} />)}</div>
          : !runs.length ? <div className="border-t border-[#f0f0f0]"><Empty icon={<ActivityIcon size={20} />} title={kind ? `No ${KIND[kind].toLowerCase()} runs yet` : "No runs yet"} sub="Press Refresh in the header to fetch your newest bookmarks; every run shows up here with its cost." /></div> : (
          <div className="text-[13.5px]">
            <div className="hidden grid-cols-[minmax(0,210px)_110px_minmax(0,1fr)_96px] gap-4 border-y border-[#f0f0f0] bg-[#fbfbfb] px-7 py-2.5 text-[11.5px] font-semibold uppercase tracking-[.06em] text-faint sm:grid"><span>Run</span><span>When</span><span>Result</span><span className="pr-6 text-right">Cost</span></div>
            {runs.map((r) => (
              <div key={r.id} id={`run-${r.id}`} className="scroll-mt-28 border-t border-[#f3f3f3] first:border-t-0 sm:first:border-t-0">
                <button type="button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}
                  className={cn("grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-5 py-3.5 text-left transition hover:bg-[#fafafa] sm:grid-cols-[minmax(0,210px)_110px_minmax(0,1fr)_96px] sm:px-7", open === r.id && "bg-[#fafafa]")}>
                  <div className="flex min-w-0 items-center gap-3">
                    <Dot tone={r.status === "running" ? "new" : r.status === "ok" ? "ok" : r.status === "partial" ? "idle" : "bad"} />
                    <div className="min-w-0"><div className="truncate font-medium text-ink">{r.params?.purpose === "taxonomy_preview" ? "Taxonomy preview" : r.params?.purpose === "taxonomy_restore" ? "Folders restored" : r.params?.purpose === "retag" ? (r.params?.apply ? "Re-tag library" : "Re-tag preview") : KIND[r.kind] ?? r.kind}{r.trigger === "schedule" && <span className="ml-1.5 text-[11.5px] font-medium text-faint">scheduled</span>}</div>
                      <div className="text-[12.5px] text-mute sm:hidden">{ago(r.started_at)} · {usd(r.cost_total)}</div>
                      <div className="truncate text-[12.5px] text-mute sm:hidden">{r.status === "failed" ? <span className="text-[#c4320a]">{r.error}</span> : statLine(r)}</div></div>
                  </div>
                  <span className="hidden whitespace-nowrap text-mute sm:block" title={exactTime(r.started_at)}>{ago(r.started_at)}</span>
                  <span className="hidden min-w-0 truncate text-mute sm:block">{r.status === "failed" ? <span className="text-[#c4320a]">{r.error}</span> : r.status === "partial" && r.error ? <>{statLine(r)} · <span className="text-[#b54708]">{r.error}</span></> : statLine(r) || (r.status === "running" ? "Running…" : "–")}</span>
                  <span className="flex items-center justify-end gap-2 tabular-nums text-ink"><span className="hidden sm:inline">{usd(r.cost_total)}</span><ChevronDown size={15} className={cn("text-faint transition", open === r.id && "rotate-180")} /></span>
                </button>
                {open === r.id && <div className="border-t border-[#f3f3f3] bg-[#fafafa] px-5 pb-6 sm:px-7">{r.params?.purpose === "taxonomy_preview" && <a href="#taxonomy" className="mt-4 inline-block text-[13px] font-medium text-ink underline underline-offset-4">Open the taxonomy change</a>}<RunDetailView id={r.id} live={live} /></div>}
              </div>
            ))}
          </div>
        )}
      </Card>
      <Toast toast={live.toast} />
    </Page>
  );
}

function RunDetailView({ id, live }: { id: number; live: Live }) {
  const [d, setD] = useState<(RunDetail & { api_calls?: any[] }) | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  useEffect(() => { void api<RunDetail>("GET", `/api/runs/${id}`).then(setD); }, [id]);
  if (!d) return <p className="pt-3 text-[13px] text-faint">Loading…</p>;
  const names = Object.fromEntries((live.data?.folders ?? []).map((f) => [f.slug, f.name]));
  const fname = (s: string | null) => (s ? names[s] ?? s : "–");
  const proposals: any[] = d.result?.proposals ?? [];
  const changes: any[] = d.result?.mode === "preview" ? d.result.changes ?? [] : [];
  return (
    <div className="space-y-5 pt-3 text-[13px]">
      <div className="grid gap-3 sm:grid-cols-4">
        {(["x", "openai", "gemini", "typesafe"] as const).map((p) => (
          <div key={p} className="rounded-xl bg-white px-3.5 py-2.5 ring-1 ring-[#ededed]"><span className="text-mute">{{ x: "X", openai: "OpenAI", gemini: "Gemini", typesafe: "TypeSafe" }[p]}</span> <span className="float-right tabular-nums text-ink">{usd((d as any)[`cost_${p}`])}</span></div>
        ))}
      </div>
      <div className="text-mute">Started {exactTime(d.started_at)}{d.finished_at && <> · took {Math.max(1, Math.round((Date.parse(d.finished_at) - Date.parse(d.started_at)) / 1000))} s</>} · run #{d.id}</div>
      {d.error && <div className="rounded-xl bg-[#fff6f2] px-3 py-2 text-[#c4320a] ring-1 ring-[#f0d6cc]">{d.error}</div>}
      {d.result?.detail && <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-[#efefef]">{d.result.detail}</div>}
      {d.params?.purpose === "taxonomy_restore" && <RestoreMoves live={live} />}
      {d.result?.summary && <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-[#efefef]">{d.result.summary} · <a className="underline" href="#eval">Open report</a></div>}

      {proposals.length > 0 && (
        <div>
          <div className="mb-2 font-semibold text-ink">Dry run: what would have happened <span className="font-normal text-faint">· nothing was saved</span></div>
          <ul className="divide-y divide-[#efefef] rounded-xl bg-white ring-1 ring-[#efefef]">
            {proposals.map((p) => (
              <li key={p.id} className="flex items-start gap-3 px-3 py-2.5">
                {p.image ? <img src={p.image} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" onError={(e) => (e.currentTarget.style.visibility = "hidden")} /> : <span className="h-10 w-10 shrink-0 rounded-lg bg-[#f2f2f2]" />}
                <div className="min-w-0 flex-1"><div className="truncate text-ink"><b className="font-semibold">@{p.author?.handle}</b> <span className="text-mute">{p.text}</span></div>
                  <div className="text-[12px] text-mute">{OUT[p.outcome] ?? p.outcome} → <b className="font-semibold text-ink">{fname(p.final ?? p.top3?.[0]?.slug ?? null)}</b>{p.confidence != null && ` · ${Math.round(p.confidence * 100)}%`} · {usd(p.cost)}</div></div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {changes.length > 0 && (
        <div>
          <div className="mb-2 flex items-center justify-between"><span className="font-semibold text-ink">Re-classify preview</span>
            <Btn size="sm" kind="primary" disabled={!sel.size} onClick={async () => { await api("POST", `/api/classify/apply/${d.id}`, { item_ids: [...sel] }); live.say(`Applied ${sel.size} change(s)`); setSel(new Set()); void live.reloadData(); }}>Apply selected ({sel.size})</Btn></div>
          <ul className="divide-y divide-[#efefef] rounded-xl bg-white ring-1 ring-[#efefef]">
            {changes.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-3 py-2">
                <input type="checkbox" disabled={!c.moves} checked={sel.has(c.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(c.id); else n.delete(c.id); setSel(n); }} />
                <span className="min-w-0 flex-1 truncate text-mute">{c.id} · {fname(c.from)} → <b className="font-semibold text-ink">{fname(c.to)}</b> · {OUT[c.outcome] ?? c.outcome}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {d.decisions.length > 0 && (
        <div>
          <div className="mb-2 font-semibold text-ink">Decisions ({d.decisions.length})</div>
          <ul className="max-h-[320px] divide-y divide-[#efefef] overflow-auto rounded-xl bg-white ring-1 ring-[#efefef]">
            {d.decisions.map((x, i) => (
              <li key={i} className="flex items-baseline gap-3 px-3 py-2">
                <span className={cn("w-[84px] shrink-0 text-[12px] font-medium", x.outcome === "error" ? "text-[#c4320a]" : "text-mute")}>{OUT[x.outcome] ?? x.outcome}</span>
                <span className="min-w-0 flex-1 truncate"><b className="font-semibold text-ink">{fname(x.final_slug)}</b> <span className="text-faint">{x.reasons.join(" · ")}</span></span>
                <span className="tabular-nums text-mute">{usd(x.cost_usd)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {d.calls.length > 0 && (
        <div>
          <div className="mb-2 font-semibold text-ink">API calls</div>
          <div className="overflow-x-auto rounded-xl bg-white ring-1 ring-[#efefef]">
            <table className="w-full text-[12.5px]">
              <thead className="text-mute"><tr className="border-b border-[#f0f0f0]"><th className="px-3 py-2 text-left font-semibold">Provider</th><th className="text-left font-semibold">Endpoint</th><th className="font-semibold">Status</th><th className="font-semibold">Calls</th><th className="font-semibold">Avg ms</th><th className="px-3 text-right font-semibold">Cost</th></tr></thead>
              <tbody>{d.calls.map((c, i) => (
                <tr key={i} className="border-b border-[#f6f6f6] last:border-0"><td className="px-3 py-1.5 text-ink">{c.provider}</td><td className="text-mute">{c.endpoint}</td><td className={cn("text-center tabular-nums", (c.http_status ?? 0) >= 400 && "text-[#c4320a]")}>{c.http_status ?? "–"}{c.max_attempt > 1 && <span className="text-faint"> ×{c.max_attempt}</span>}</td><td className="text-center tabular-nums">{c.n}</td><td className="text-center tabular-nums text-mute">{c.avg_ms}</td><td className="px-3 text-right tabular-nums">{usd(c.cost)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}
      {d.result?.failures?.length > 0 && <div><div className="mb-2 font-semibold text-ink">Failures</div><ul className="space-y-1 text-mute">{d.result.failures.map((f: string, i: number) => <li key={i}>{f}</li>)}</ul></div>}
    </div>
  );
}

type Move = { id: number; item_id: string; to_slug: string; prev_folder: string | null; prev_state: string; created_at: string; undone_at: string | null; item: Item | null };

/** update 4: every post the restore moved back, each with Undo; plus Undo whole restore. */
function RestoreMoves({ live }: { live: Live }) {
  const [d, setD] = useState<{ state: any; moves: Move[] } | null>(null);
  const [busy, setBusy] = useState<number | "all" | null>(null);
  const [all, setAll] = useState(false);
  const load = () => api<{ state: any; moves: Move[] }>("GET", "/api/taxonomy/restore").then(setD);
  useEffect(() => { void load(); }, []);
  if (!d) return <p className="text-faint">Loading moves…</p>;
  const names = Object.fromEntries((live.data?.folders ?? []).map((f) => [f.slug, f.name]));
  const fname = (s: string | null) => (s ? names[s] ?? ({ misc: "Misc", "indie-tools-apps": "Indie tools / apps" } as Record<string, string>)[s] ?? s : "To sort");
  const undo = async (m: Move) => {
    setBusy(m.id);
    try { const r = await api<{ item: Item }>("POST", `/api/taxonomy/restore/moves/${m.id}/undo`); if (r.item) live.patchItem(r.item); live.say("Moved back"); await load(); }
    catch (e) { live.say((e as Error).message, "error"); } finally { setBusy(null); }
  };
  const undoAll = async () => {
    setBusy("all");
    try { const r = await api<{ undone: number; kept_yours: number; kept_folders?: string[] }>("POST", "/api/taxonomy/restore/undo"); live.say(`Restore undone: ${r.undone} posts moved back${r.kept_yours ? `, ${r.kept_yours} you changed since were left alone` : ""}${r.kept_folders?.length ? `; ${r.kept_folders.map(fname).join(" and ")} kept (you filed posts there)` : ""}`); await load(); void live.reloadData(); void live.refreshStatus(); }
    catch (e) { live.say((e as Error).message, "error"); } finally { setBusy(null); }
  };
  const st = d.state;
  const shown = all ? d.moves : d.moves.slice(0, 60);
  const undone = st?.status === "undone";
  return (
    <div data-testid="restore-moves">
      <div className="mb-2 rounded-xl bg-white px-3 py-2.5 ring-1 ring-[#efefef]">
        {undone ? <>This restore was undone. Misc and Indie tools / apps are tags again.</>
          : <>Misc and Indie tools / apps are folders again. {d.moves.length} posts the taxonomy change had moved out went back to their folder. <b className="font-semibold text-ink">{st?.user_labels ?? 0} confirmed labels were kept</b>{st?.kept_user ? ` (including ${st.kept_user} posts from these folders that you had filed yourself; they stay where you put them)` : ""}. No API calls, $0.</>}
      </div>
      <div className="mb-2 flex items-center justify-between"><span className="font-semibold text-ink">Moved back ({d.moves.length})</span>
        {!undone && <Btn size="sm" kind="danger" disabled={busy !== null} onClick={undoAll}>{busy === "all" ? "Undoing…" : "Undo whole restore"}</Btn>}</div>
      <ul className="divide-y divide-[#efefef] rounded-xl bg-white ring-1 ring-[#efefef]">
        {shown.map((m) => {
          const v = m.item ? visualOf(m.item) : null;
          return (
            <li key={m.id} className="flex items-center gap-3 px-3 py-2.5">
              {v ? <img src={v.src} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" onError={(e) => (e.currentTarget.style.visibility = "hidden")} /> : <span className="h-10 w-10 shrink-0 rounded-lg bg-[#f2f2f2]" />}
              <div className="min-w-0 flex-1">
                <div className="truncate text-ink">{m.item ? <><b className="font-semibold">@{m.item.author.handle}</b> <span className="text-mute">{previewText(m.item)}</span></> : <span className="text-faint">{m.item_id} (no longer in the library)</span>}</div>
                <div className="text-[12px] text-mute">{fname(m.prev_folder)} → <b className="font-semibold text-ink">{fname(m.to_slug)}</b>{m.undone_at && <span className="text-faint"> · undone</span>}</div>
              </div>
              {!m.undone_at && !undone && <Btn size="sm" kind="outline" disabled={busy !== null} onClick={() => undo(m)}>{busy === m.id ? "…" : "Undo"}</Btn>}
            </li>
          );
        })}
      </ul>
      {d.moves.length > shown.length && <button type="button" onClick={() => setAll(true)} className="mt-2 text-[13px] font-medium text-ink underline underline-offset-4">Show all {d.moves.length}</button>}
    </div>
  );
}
