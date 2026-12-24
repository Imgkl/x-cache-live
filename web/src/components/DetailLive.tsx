/** Detail view additions (§13.4): Move to…, Why here? (decision log §11.7), Unbookmark on X, Keep / Drop. */
import { jobName, reasonFor } from "../lib/reasons";
import { useEffect, useState } from "react";
import { ChevronDown, Bookmark, Clock, Info } from "lucide-react";
import type { Folder, Item } from "../types";
import { api, ApiError, usd, type Decision } from "../lib/api";
import type { Live } from "../hooks/useLive";
import { cn } from "../lib/utils";
import { Bar, Btn, Dialog } from "./ui";
import { FolderPicker } from "./ToSort";

export function MoveTo({ item, folder, folders, live, onFolder }: { item: Item; folder?: Folder; folders: Folder[]; live?: Live; onFolder: (s: string) => void }) {
  const [open, setOpen] = useState(false);
  const toSort = item.folder === "to-sort";
  const move = async (slug: string) => {
    setOpen(false);
    if (!live || slug === item.folder) return;
    try {
      const r = await api<{ item: Item }>("POST", `/api/items/${item.id}/move`, { slug });
      live.patchItem(r.item); void live.refreshStatus();
      live.say(`Moved to ${folders.find((f) => f.slug === slug)?.name}`);
    } catch (e) { live.say((e as ApiError).message, "error"); }
  };
  return (
    <span data-picker className="relative inline-flex">
      {folder && !toSort ? (
        <span className="inline-flex h-8 items-center rounded-full bg-ink text-[13px] font-medium text-white">
          <button type="button" onClick={() => onFolder(folder.slug)} className="inline-flex h-8 items-center gap-2 rounded-l-full pl-1 pr-2 transition hover:bg-black">
            {folder.covers?.[0] && <img src={folder.covers[0]} alt="" className="h-6 w-6 rounded-full object-cover" />}{folder.name}
          </button>
          {live && <button type="button" onClick={() => setOpen((v) => !v)} aria-label="Move to…" title="Move to…" className="grid h-8 w-8 place-items-center rounded-r-full border-l border-white/15 transition hover:bg-black"><ChevronDown size={14} /></button>}
        </span>
      ) : (
        <button type="button" onClick={() => setOpen((v) => !v)} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-ink ring-1 ring-inset ring-[#dcdcdc] hover:bg-[#f7f7f7]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#16B364]" /> To sort · Move to… <ChevronDown size={13} />
        </button>
      )}
      {open && <FolderPicker folders={folders} current={item.folder} onPick={move} onClose={() => setOpen(false)} />}
    </span>
  );
}

export function DetailLive({ item, folders, live, onClose }: { item: Item; folders: Folder[]; live?: Live; onClose: () => void }) {
  const [why, setWhy] = useState(false);
  const [decs, setDecs] = useState<Decision[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const names = Object.fromEntries([...folders.map((f) => [f.slug, f.name]), ["other", "Other"]]);
  useEffect(() => { if (item.isNew && live) void api("POST", `/api/items/${item.id}/seen`).catch(() => {}); }, [item.id, item.isNew, live]);
  useEffect(() => { if (why && !decs) void api<Decision[]>("GET", `/api/items/${item.id}/decisions`).then(setDecs).catch(() => setDecs([])); }, [why, decs, item.id]);
  if (!live) return null;
  const d = decs?.[0];
  const act = async (path: string, msg: string) => {
    try { const r = await api<{ item: Item }>("POST", path); if (r?.item) { if (path.endsWith("drop")) { live.removeItem(item.id); onClose(); } else live.patchItem(r.item); } live.say(msg); void live.refreshStatus(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const unbookmark = async () => {
    setConfirm(false);
    try {
      const r = await api<{ queued?: boolean; position?: number }>("POST", `/api/items/${item.id}/unbookmark`);
      if (r?.queued) { live.say(`Queued: it runs as soon as ${live.progress ? "the current job" : "the queue"} finishes${r.position && r.position > 1 ? ` (#${r.position} in line)` : ""}`); return; }
      live.say("Removing the bookmark on X…"); onClose();
    }
    catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const cancelQueued = async () => {
    try { await api("DELETE", `/api/items/${item.id}/unbookmark`); live.patchItem({ ...item, unbookmarkQueued: undefined }); live.say("Unbookmark cancelled"); }
    catch (e) { live.say((e as ApiError).message, "error"); }
  };
  return (
    <div className="mt-6 space-y-4">
      {item.unsure && (
        <div className="rounded-2xl border border-[#ededed] p-4">
          <div className="text-[13.5px] font-semibold text-ink">Unsure</div>
          <p className="mt-0.5 text-[13px] text-mute">Filed as a best guess. One tap confirms it, or moves it.</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <Btn size="sm" kind="primary" onClick={async () => {
              const r = await api<{ item: Item }>("POST", `/api/items/${item.id}/move`, { slug: item.folder });
              live.patchItem(r.item); void live.refreshStatus(); live.say("Looks right");
            }}>Looks right</Btn>
            {item.suggested && item.suggested !== item.folder && (
              <Btn size="sm" kind="secondary" onClick={async () => {
                const r = await api<{ item: Item }>("POST", `/api/items/${item.id}/move`, { slug: item.suggested });
                live.patchItem(r.item); live.say(`Moved to ${folders.find((f) => f.slug === item.suggested)?.name ?? item.suggested}`);
              }}>{folders.find((f) => f.slug === item.suggested)?.name ?? item.suggested}</Btn>
            )}
          </div>
        </div>
      )}
      {item.removedOnX && (
        <div className="rounded-2xl border border-[#ededed] p-4">
          <div className="text-[13.5px] font-semibold text-ink">Removed on X</div>
          <p className="mt-0.5 text-[13px] text-mute">This post is no longer in your X bookmarks. Keep it here, or drop it from the library (it goes to the Archive).</p>
          <div className="mt-3 flex gap-1.5"><Btn size="sm" kind="primary" onClick={() => act(`/api/items/${item.id}/keep`, "Kept")}>Keep</Btn><Btn size="sm" kind="secondary" onClick={() => act(`/api/items/${item.id}/drop`, "Dropped to the Archive")}>Drop</Btn></div>
        </div>
      )}
      <div className="rounded-2xl border border-[#ededed]">
        <button type="button" onClick={() => setWhy((v) => !v)} aria-expanded={why} className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-[13.5px] font-semibold text-ink">
          <span className="inline-flex items-center gap-2"><Info size={14} className="text-mute" /> Why here?</span>
          <span className="inline-flex items-center gap-2 text-[12px] font-normal text-faint">{whyLabel(item)}<ChevronDown size={14} className={cn("transition", why && "rotate-180")} /></span>
        </button>
        {why && (
          <div className="border-t border-[#f0f0f0] px-4 pb-4 pt-3 text-[13px]">
            {item.source === "seed" && !d ? <p className="text-mute">Filed by you before X-Cache started sorting. The classifier learns from these as labelled examples; it never re-files them on its own.</p>
              : !decs ? <div className="skel h-24" />
              : !d ? <p className="text-mute">You filed this one yourself.</p>
              : <DecisionView d={d} names={names} state={item.state} />}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {item.unbookmarkQueued
          ? <span data-testid="queued-detail" className="inline-flex h-8 items-center gap-2 rounded-full bg-[#f3f3f3] pl-3 pr-1 text-[13px] font-medium text-ink" title="Runs as soon as the current job finishes">
              <Clock size={13} /> Unbookmark queued{live.progress ? ` · waiting for ${jobName(live.progress)}` : ""}
              <button type="button" onClick={cancelQueued} className="h-6 rounded-full bg-white px-2.5 text-[12px] font-medium text-ink shadow-[0_0_0_1px_rgba(0,0,0,.08)] hover:bg-[#fafafa]">Cancel</button>
            </span>
          : <Btn size="sm" kind="outline" onClick={() => setConfirm(true)} disabled={!live.status?.keys.x_connected} reason={reasonFor(live, { needsX: true })}><Bookmark size={13} /> Unbookmark on X</Btn>}
        {item.decision?.outcome === "error" && <Btn size="sm" kind="secondary" onClick={() => api("POST", `/api/items/${item.id}/retry`).then(() => live.say("Retrying…")).catch((e) => live.say(e.message, "error"))}>Retry classification</Btn>}
      </div>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Unbookmark on X?"
        actions={<><Btn kind="ghost" onClick={() => setConfirm(false)}>Cancel</Btn><Btn kind="primary" onClick={unbookmark}>Unbookmark · $0.005</Btn></>}>
        Removes this post from your bookmarks on x.com (X charges $0.005) and moves it to the Archive here.{live.progress ? ` Another job is running (${jobName(live.progress)}), so this waits in a queue and runs right after; you can cancel it until then.` : ""} You can restore it from Settings › Archive, but it won’t be re-bookmarked on X.
      </Dialog>
    </div>
  );
}

function whyLabel(item: Item) {
  const o = item.decision?.outcome;
  if (item.state === "confirmed") return "you filed it";
  if (o === "rule") return "rule";
  if (o === "auto_filed") return `auto-filed · ${Math.round((item.decision?.confidence ?? 0) * 100)}%`;
  if (o === "to_sort") return "not sure";
  if (o === "error") return "classifier error";
  return item.source === "seed" ? "your original filing" : "";
}

function DecisionView({ d, names, state }: { d: Decision; names: Record<string, string>; state?: string }) {
  const top = (probs: Record<string, number> | null | undefined, n = 3) => Object.entries(probs || {}).sort((a, b) => b[1] - a[1]).slice(0, n);
  const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="grid grid-cols-[92px_1fr] gap-3 py-2"><div className="text-[12px] font-semibold text-mute">{label}</div><div className="min-w-0">{children}</div></div>
  );
  const Prob = ({ slug, p, strong }: { slug: string; p: number; strong?: boolean }) => (
    <div className="flex items-center gap-2"><span className={cn("w-36 truncate", strong ? "font-semibold text-ink" : "text-mute")}>{names[slug] ?? slug}</span><Bar value={p} tone={strong ? "ink" : "faint"} /><span className="tabular-nums text-faint">{p.toFixed(2)}</span></div>
  );
  return (
    <div>
      <div className="mb-2 text-[13px] text-ink">
        {d.outcome === "auto_filed" && d.policy_version.endsWith("+unsure") && <>Filed as a best guess in <b className="font-semibold">{names[d.final_slug!]}</b>, marked Unsure (Jev {d.confidence?.toFixed(2)}).</>}
        {d.outcome === "auto_filed" && !d.policy_version.endsWith("+unsure") && d.policy_version.startsWith("p2") && <>Auto-filed in <b className="font-semibold">{names[d.final_slug!]}</b>: the judge decided and Jev agreed (confidence {d.confidence?.toFixed(2)}).</>}
        {d.outcome === "auto_filed" && !d.policy_version.startsWith("p2") && <>Auto-filed in <b className="font-semibold">{names[d.final_slug!]}</b>: every layer agreed (confidence {d.confidence?.toFixed(2)}).</>}
        {d.outcome === "rule" && <>Filed by a rule in <b className="font-semibold">{names[d.final_slug!]}</b>.</>}
        {d.outcome === "to_sort" && <>Sent to To sort. Best guess: <b className="font-semibold">{names[d.final_slug!] ?? "—"}</b>.</>}
        {d.outcome === "error" && <>A classifier layer failed; the post waits in To sort.</>}
        {state === "confirmed" && <span className="text-mute"> You confirmed the folder afterwards.</span>}
      </div>
      {d.reasons.length > 0 && <ul className="mb-2 list-disc pl-4 text-mute">{d.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      <div className="divide-y divide-[#f3f3f3]">
        {d.rules && <Row label="Rule">{d.rules.rule_id}</Row>}
        {d.knn && <Row label="Similar posts"><div className="space-y-1">{top(d.knn.vote_share).map(([s, p], i) => <Prob key={s} slug={s} p={p} strong={i === 0} />)}</div><div className="mt-1 text-[12px] text-faint">top {d.knn.k} neighbours · share {d.knn.share?.toFixed(2)}</div></Row>}
        {d.luna && d.luna.mode === "judge" && <Row label="Judge">
          <div className="text-ink"><b className="font-semibold">{names[d.luna.choice] ?? d.luna.choice}</b>{d.luna.runner_up && <span className="text-mute"> · runner-up {names[d.luna.runner_up] ?? d.luna.runner_up}</span>}{d.luna.self_confidence && <span className="text-faint"> · {d.luna.self_confidence} confidence</span>}</div>
          {d.luna.reason && <p className="mt-1 text-mute">{d.luna.reason}</p>}
          <div className="mt-1 text-[12px] text-faint">{d.luna.model}{d.luna.reasoning && d.luna.reasoning !== "none" ? ` · reasoning ${d.luna.reasoning}` : ""}{d.luna.images_used ? ` · ${d.luna.images_used} image${d.luna.images_used === 1 ? "" : "s"}` : ""}{d.luna.examples?.length ? ` · ${d.luna.examples.length} examples` : ""}</div>
        </Row>}
        {d.luna && d.luna.mode !== "judge" && <Row label={`Luna`}>{d.luna.probs ? <div className="space-y-1">{top(d.luna.probs).map(([s, p], i) => <Prob key={s} slug={s} p={p} strong={i === 0} />)}</div> : <div className="text-ink">{names[d.luna.choice]} <span className="text-faint">(no logprobs)</span></div>}<div className="mt-1 text-[12px] text-faint">{d.luna.model}</div></Row>}
        {d.jev && <Row label="Jev ×2"><div className="space-y-1"><Prob slug={d.jev.pass1.choice} p={d.jev.pass1.probabilities[d.jev.pass1.choice] ?? 0} strong /><Prob slug={d.jev.pass2.choice} p={d.jev.pass2.probabilities[d.jev.pass2.choice] ?? 0} strong={d.jev.agree} /></div><div className="mt-1 text-[12px] text-faint">{d.jev.agree ? "both passes agree" : "the passes disagree"} · {d.jev.model}</div></Row>}
      </div>
      <div className="mt-2 text-[12px] text-faint">{d.policy_version} · taxonomy v{d.taxonomy_version} · cost {usd(d.cost_usd, 5)} · {new Date(d.created_at).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST</div>
    </div>
  );
}
