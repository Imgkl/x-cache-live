/** Taxonomy change (#taxonomy): turn folders that cut across topics into tags. Reviewable: plan → Preview (Luna + Jev re-read the
 *  affected posts against the new folder list) → per-post overrides → Apply all (version++, taxonomy.yaml backed up) → Roll back. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, ChevronDown, FolderTree, RotateCcw, Tag } from "lucide-react";
import type { Folder, Item } from "../types";
import { api, ApiError, ago, usd } from "../lib/api";
import { exactTime } from "../lib/time";
import type { Live } from "../hooks/useLive";
import { cn, previewText, visualOf } from "../lib/utils";
import { Btn, Card, Dialog, Page, Stat as UStat, Toast } from "../components/ui";
import { Avatar } from "../components/Pin";
import { FolderPicker } from "../components/ToSort";
import { useStart } from "../components/Sync";
import { reasonFor } from "../lib/reasons";

type Desc = { description: string; typical: string; not_for: string };
type Plan = {
  id: string; applicable: boolean; affected: number; yours?: number; relabel?: "all" | null; estimate_usd: number; taxonomy_version: number;
  merge?: { slug: string; into: string; name: string; into_name: string; tag: string; criteria: string; active: boolean; posts: number }[];
  rename?: { slug: string; from: string; to: string; tag: string }[];
  kind_tags?: { key: string; label: string; criteria: string }[];
  convert: { slug: string; name: string; tag: string; criteria: string; active: boolean; posts: number }[];
  dissolve: { slug: string; name: string; why: string; active: boolean; posts: number }[];
  add: (Desc & { slug: string; name: string; exists: boolean })[];
  describe: { slug: string; name: string; before: Desc; after: Desc; changed: boolean }[];
  keep: { slug: string; name: string; note: string }[];
  folders_after: { slug: string; name: string }[];
};
type Prop = {
  id: string; from: string; tags: string[]; target: string | null; final: string | null; agree: "all" | "two" | "none"; suggested: string | null;
  votes: { luna: string | null; jev: string | null; knn: string | null }; jev_p: number | null; moved_since: boolean; error?: string; item: Item;
  runner_up?: string | null; reason?: string | null; sure?: boolean; yours?: boolean;
};
type Change = {
  id: number; status: "preview" | "applied" | "rolled_back"; created_at: string; applied_at: string | null; rolled_back_at: string | null;
  from_version: number; to_version: number | null; stale: boolean; overrides: Record<string, string>; proposals: Prop[];
  result: { moved: number; to_sort: number; tagged: number; kept_yours: number; overrides: number; merged?: number; unsure?: number } | null; backup: string | null;
  plan?: string; relabel?: "all" | null;
};
const TO_SORT = "__to_sort";

export function TaxonomyPage({ live }: { live: Live }) {
  const [d, setD] = useState<{ plan: Plan; change: Change | null } | null>(null);
  const [confirm, setConfirm] = useState<null | "apply" | "rollback">(null);
  const [busy, setBusy] = useState(false);
  const start = useStart(live);
  const [restore, setRestore] = useState<{ status: string; at: string; misc?: number; indie?: number } | null>(null);
  const load = useCallback(async () => {
    try { setD(await api("GET", "/api/taxonomy/change")); } catch (e) { live.say((e as ApiError).message, "error"); }
    try { setRestore((await api<{ state: any }>("GET", "/api/taxonomy/restore")).state); } catch { /* older server */ }
  }, [live]);
  useEffect(() => { void load(); }, [load, live.lastRun?.id]);
  const plan = d?.plan, ch = d?.change;
  const covers = useMemo(() => Object.fromEntries((live.data?.folders ?? []).map((f) => [f.slug, f.covers ?? []])), [live.data]);
  const names = useMemo(() => {
    const m: Record<string, string> = Object.fromEntries((live.data?.folders ?? []).map((f) => [f.slug, f.name]));
    for (const f of plan?.folders_after ?? []) m[f.slug] = f.name;
    for (const f of [...(plan?.convert ?? []), ...(plan?.dissolve ?? [])]) m[f.slug] = f.name;
    return m;
  }, [live.data, plan]);
  const pickable: Folder[] = useMemo(() => [
    { slug: TO_SORT, name: "To sort", description: "", count: 0, design: false, hue: 0 },
    ...(plan?.folders_after ?? []).filter((f) => f.slug !== "other").map((f) => ({ slug: f.slug, name: f.name, description: "", count: 0, design: false, hue: 0, covers: covers[f.slug] })),
  ], [plan, covers]);

  const preview = ch?.status === "preview" ? ch : null;
  const applied = ch?.status === "applied" ? ch : null;
  const previewing = live.progress?.kind === "reclassify" && /Proposing|Starting/.test(live.progress.stage);
  const groups = useMemo(() => {
    if (!ch) return [];
    const g = new Map<string, Prop[]>();
    for (const p of ch.proposals) { const k = p.final ?? TO_SORT; g.set(k, [...(g.get(k) ?? []), p]); }
    return [...g.entries()].sort((a, b) => (a[0] === TO_SORT ? 1 : b[0] === TO_SORT ? -1 : b[1].length - a[1].length));
  }, [ch]);
  const toSortN = groups.find(([k]) => k === TO_SORT)?.[1].length ?? 0;
  const movesN = (ch?.proposals.length ?? 0) - toSortN;

  const override = async (id: string, slug: string | null) => {
    if (!preview) return;
    try { await api("PATCH", `/api/taxonomy/change/${preview.id}`, { overrides: { [id]: slug === TO_SORT ? "to_sort" : slug } }); await load(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
  };
  const doApply = async () => {
    setBusy(true);
    try { const r = await api<{ moved: number; to_sort: number; taxonomy_version: number }>("POST", `/api/taxonomy/change/${preview!.id}/apply`); setConfirm(null); live.say(`Applied · ${r.moved} posts re-filed, ${r.to_sort} to To sort · taxonomy v${r.taxonomy_version}`); await load(); void live.reloadData(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
    finally { setBusy(false); }
  };
  const doRollback = async () => {
    setBusy(true);
    try { const r = await api<{ taxonomy_version: number }>("POST", `/api/taxonomy/change/${applied!.id}/rollback`); setConfirm(null); live.say(`Rolled back · taxonomy v${r.taxonomy_version}`); await load(); void live.reloadData(); }
    catch (e) { live.say((e as ApiError).message, "error"); }
    finally { setBusy(false); }
  };

  const restored = restore?.status === "applied";
  const tagNames = [...(plan?.convert ?? []).map((c) => c.name), ...(plan?.merge ?? []).map((m) => m.name)].join(" and ");
  const relabel = plan?.relabel === "all";
  const yoursDiffer = ch?.proposals.filter((p) => p.yours && p.target && p.target !== p.from).length ?? 0;
  // one sentence: what will happen
  const sub = !plan ? "Loading…"
    : applied ? <>Applied {ago(applied.applied_at)} · taxonomy v{applied.to_version}.{restored && <> Misc and Indie tools / apps were brought back as folders {ago(restore!.at)} (<a href="#activity/restore" className="underline decoration-[#cfcfcf] underline-offset-4">see what moved</a>).</>}</>
    : preview && relabel ? <>Every post was re-read under the new folders. Apply moves <b className="font-semibold text-ink">{movesN}</b> posts, keeps the <b className="font-semibold text-ink">{plan.yours ?? 0}</b> you filed by hand where they are ({yoursDiffer} of those would differ; the next accuracy test lists them in Review labels), and turns {tagNames} into tags. Nothing changes until you press Apply.</>
    : preview ? <>Apply moves <b className="font-semibold text-ink">{movesN}</b> posts into their topic folder (or Misc), sends <b className="font-semibold text-ink">{toSortN}</b> to To sort, and turns {tagNames} into tags. Nothing changes until you press Apply.</>
    : relabel ? <>Folders become topics only; what kind of save a post is becomes a tag. {tagNames} become tags, {(plan.rename ?? []).length} folders are renamed, and every post is re-filed under the new rules. Nothing changes until you press Apply.</>
    : <>{tagNames} become tags and their posts go to a topic folder; Misc and Indie tools / apps stay folders. Nothing changes until you press Apply.</>;

  return (
    <Page live={live} title="Taxonomy change" sub={sub}>
      {plan && !applied && !preview && <PlanCards plan={plan} />}

      {plan && applied && (
        <Card title="Applied" sub={<>{exactTime(applied.applied_at!)} · v{applied.from_version} → v{applied.to_version}{applied.backup ? <> · previous folders saved as <code className="rounded bg-[#f3f3f3] px-1.5 py-0.5 text-[12px]">{applied.backup}</code></> : null}</>}>
          <div className="grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-4">
            {([["Re-filed", applied.result?.moved], ["To sort", applied.result?.to_sort], ["Tagged", applied.result?.tagged], ["Your choices kept", applied.result?.kept_yours]] as const).map(([l, n]) => (
              <UStat key={l} label={l} value={n ?? 0} />
            ))}
          </div>
          <div className="mt-6 flex flex-wrap gap-2">
            <Btn kind="primary" disabled={!!live.progress} reason={reasonFor(live)} onClick={() => start("/api/eval/run", {}, "Accuracy test started")}>Re-run accuracy test · up to $0.40</Btn>
            {toSortN > 0 && <a href="#" className="inline-flex h-9 items-center rounded-full bg-[#f3f3f3] px-4 text-[13.5px] font-medium text-ink hover:bg-[#e9e9e9]">Library · {live.status?.to_sort_count ?? toSortN} to sort</a>}
            <Btn kind="danger" disabled={restored} reason={restored ? "Undo the folder restore in Activity first" : null} onClick={() => setConfirm("rollback")}><RotateCcw size={14} /> Roll back</Btn>
          </div>
        </Card>
      )}

      {plan && !applied && plan.applicable && !preview && (
        <Card title="Preview"
          sub={<>{relabel ? "The judge and Jev re-read all" : "Luna and Jev re-read the"} {plan.affected} {relabel ? "posts" : "affected posts"} against the new folder list{relabel ? " and the filing guide" : ""}, about {usd(plan.estimate_usd, 2)}. Nothing is moved.</>}>
          {!preview && <Btn kind="primary" disabled={!!live.progress} reason={previewing ? null : reasonFor(live)} onClick={() => start("/api/taxonomy/change/preview", { plan: plan.id }, "Preview started")}>{previewing && live.progress ? `Proposing… ${live.progress.done}/${live.progress.total}` : `Preview proposals · ${usd(plan.estimate_usd, 2)}`}</Btn>}
        </Card>
      )}

      {preview && (
        <section data-testid="tax-decide" className="rounded-[24px] bg-white p-5 shadow-[0_0_0_1px_rgba(0,0,0,.055),0_1px_2px_rgba(0,0,0,.03),0_12px_32px_-20px_rgba(0,0,0,.10)] sm:p-7">
          {preview.stale && <p className="mb-4 rounded-2xl bg-[#fff6f2] px-4 py-3 text-[13px] text-[#c4320a]">Folders changed since this preview. Preview again before applying.</p>}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="grid flex-1 grid-cols-3 gap-6 sm:max-w-[440px]">
              <UStat label="Re-filed" value={movesN} />
              <UStat label="To sort" value={toSortN} />
              <UStat label="Folders" value={groups.filter(([k]) => k !== TO_SORT).length} />
            </div>
            <div className="flex flex-wrap items-start gap-2">
              <Btn size="lg" kind="secondary" disabled={busy} onClick={async () => { await api("POST", `/api/taxonomy/change/${preview.id}/discard`); live.say("Preview discarded; nothing changed"); await load(); }}>Discard</Btn>
              <Btn size="lg" kind="primary" data-testid="tax-apply" disabled={preview.stale || !!live.progress} reason={preview.stale ? "Folders changed since this preview: preview again" : reasonFor(live)} onClick={() => setConfirm("apply")}><Check size={16} /> Apply</Btn>
            </div>
          </div>
          <p className="mt-6 border-t border-[#f2f2f2] pt-4 text-[12.5px] leading-[1.5] text-faint">A post moves when at least two of Luna, Jev and your similar posts agree; otherwise it waits in To sort. Open a folder below to change any post. <button type="button" disabled={!!live.progress} onClick={() => start("/api/taxonomy/change/preview", undefined, "Preview started")} className="font-medium text-mute underline decoration-[#d6d6d6] underline-offset-4 hover:text-ink disabled:opacity-40">Preview again</button></p>
        </section>
      )}

      {ch && ch.status !== "rolled_back" && groups.length > 0 && (
        <section className="overflow-hidden rounded-[24px] bg-white shadow-[0_0_0_1px_rgba(0,0,0,.055),0_1px_2px_rgba(0,0,0,.03)]">
          {groups.map(([k, ps]) => (
            <Group key={k} slug={k} name={k === TO_SORT ? "To sort" : names[k] ?? k} props={ps} names={names} cover={covers[k]?.[0]} pickable={pickable} editable={!!preview}
              overrides={ch.overrides} onOverride={override} />
          ))}
        </section>
      )}

      <Dialog open={confirm === "apply"} onClose={() => setConfirm(null)} title="Apply the taxonomy change?"
        actions={<><Btn kind="ghost" onClick={() => setConfirm(null)}>Cancel</Btn><Btn kind="primary" disabled={busy} onClick={doApply}>Apply all</Btn></>}>
        {plan && <ul className="list-disc space-y-1 pl-4">
          <li>{tagNames} become tags{plan.dissolve.length ? <>; {plan.dissolve.map((c) => c.name).join(", ")} is removed</> : null}{plan.add.some((a) => !a.exists) ? <>; {plan.add.filter((a) => !a.exists).map((a) => a.name).join(", ")} is added</> : null}{(plan.rename ?? []).length ? <>; {plan.rename!.map((r) => `${r.from} → ${r.to}`).join(", ")}</> : null}.{!relabel && " Misc and Indie tools / apps stay folders."}</li>
          <li>{relabel ? <>{movesN} posts move under the new rules; the {plan.yours ?? 0} you filed by hand stay put. Low-confidence moves get the Unsure mark.</> : <>{movesN} posts move to their topic folder and {toSortN} wait in To sort. Posts from the converted folders keep their new tag.</>}</li>
          <li>Sharper descriptions for {plan.describe.filter((x) => x.changed).length} folders. Taxonomy v{plan.taxonomy_version} → v{plan.taxonomy_version + 1}; taxonomy.yaml is backed up first and you can roll back.</li>
        </ul>}
      </Dialog>
      <Dialog open={confirm === "rollback"} onClose={() => setConfirm(null)} title="Roll back?"
        actions={<><Btn kind="ghost" onClick={() => setConfirm(null)}>Cancel</Btn><Btn kind="danger" disabled={busy} onClick={doRollback}>Roll back</Btn></>}>
        Puts the old folders, descriptions and every post moved by this change back where they were. Posts added since go to To sort if their folder disappears.
      </Dialog>
      {!plan?.applicable && !applied && plan && (
        <Card title="Nothing to change" sub="These folders are already tags." >
          <a href="#settings/folders" className="text-[13.5px] font-medium text-ink underline decoration-[#cfcfcf] underline-offset-4">Edit folders in Settings</a>
        </Card>
      )}
      <Toast toast={live.toast} />
    </Page>
  );
}


function PlanCards({ plan }: { plan: Plan }) {
  const [all, setAll] = useState(false);
  const [openD, setOpenD] = useState(false);
  const changed = plan.describe.filter((x) => x.changed);
  return (
    <>
      <div className="grid gap-5 lg:grid-cols-3">
        <Card title="Become tags" sub="Still searchable and filterable, on top of a topic folder.">
          <ul className="space-y-3">
            {(plan.merge ?? []).map((m) => (
              <li key={m.slug} className="text-[13.5px]">
                <div className="flex flex-wrap items-center gap-1.5"><span className="text-mute line-through decoration-[#cfcfcf]">{m.name}</span><ArrowRight size={13} className="text-faint" />
                  <span className="font-semibold text-ink">{m.into_name}</span><span className="inline-flex h-6 items-center gap-1 rounded-full bg-ink px-2.5 text-[12px] font-medium text-white"><Tag size={11} /> {m.tag}</span><span className="ml-auto tabular-nums text-faint">{m.posts}</span></div>
                <p className="mt-1 text-[12.5px] leading-[1.45] text-faint">{m.criteria}</p>
              </li>
            ))}
            {(plan.kind_tags ?? []).map((k) => (
              <li key={k.key} className="text-[13.5px]">
                <div className="flex flex-wrap items-center gap-1.5"><span className="text-mute">new</span><ArrowRight size={13} className="text-faint" />
                  <span className="inline-flex h-6 items-center gap-1 rounded-full bg-ink px-2.5 text-[12px] font-medium text-white"><Tag size={11} /> {k.label}</span></div>
                <p className="mt-1 text-[12.5px] leading-[1.45] text-faint">{k.criteria}</p>
              </li>
            ))}
            {plan.convert.map((c) => (
              <li key={c.slug} className="text-[13.5px]">
                <div className="flex flex-wrap items-center gap-1.5"><span className="text-mute line-through decoration-[#cfcfcf]">{c.name}</span><ArrowRight size={13} className="text-faint" />
                  <span className="inline-flex h-6 items-center gap-1 rounded-full bg-ink px-2.5 text-[12px] font-medium text-white"><Tag size={11} /> {c.tag}</span><span className="ml-auto tabular-nums text-faint">{c.posts}</span></div>
                <p className="mt-1 text-[12.5px] leading-[1.45] text-faint">{c.criteria}</p>
              </li>
            ))}
          </ul>
        </Card>
        {plan.dissolve.length > 0 ? <Card title="Removed" sub="No tag: it carries no information.">
          <ul className="space-y-3">{plan.dissolve.map((c) => (
            <li key={c.slug} className="text-[13.5px]"><div className="flex items-center"><span className="text-mute line-through decoration-[#cfcfcf]">{c.name}</span><span className="ml-auto tabular-nums text-faint">{c.posts}</span></div><p className="mt-1 text-[12.5px] leading-[1.45] text-faint">{c.why}</p></li>
          ))}</ul>
        </Card> : <Card title="Stay folders" sub="Real homes, not tags.">
          <ul className="space-y-3">{plan.keep.map((k) => (
            <li key={k.slug} className="text-[13.5px]"><div className="flex items-center gap-1.5 font-semibold text-ink"><FolderTree size={14} /> {k.name}</div><p className="mt-1 text-[12.5px] leading-[1.45] text-faint">{k.note}</p></li>
          ))}</ul>
        </Card>}
        <Card title={(plan.rename ?? []).length ? "Renamed and added" : "Added"} sub={(plan.rename ?? []).length ? "Topic names, no kinds." : "A topic home for posts that only had a type folder."}>
          <ul className="space-y-3">{(plan.rename ?? []).map((r) => (
            <li key={r.slug} className="text-[13.5px]"><div className="flex flex-wrap items-center gap-1.5"><span className="text-mute">{r.from}</span><ArrowRight size={13} className="text-faint" /><span className="font-semibold text-ink">{r.to}</span></div></li>
          ))}{plan.add.map((a) => (
            <li key={a.slug} className="text-[13.5px]"><div className="flex items-center gap-1.5 font-semibold text-ink"><FolderTree size={14} /> {a.name}</div><p className="mt-1 text-[12.5px] leading-[1.45] text-mute">{a.description}</p></li>
          ))}</ul>
          {plan.dissolve.length > 0 && plan.keep.map((k) => <p key={k.slug} className="mt-4 border-t border-[#f2f2f2] pt-3 text-[12.5px] leading-[1.45] text-faint"><span className="font-medium text-mute">{k.name} stays.</span> {k.note}</p>)}
        </Card>
      </div>
      <Card title="Sharper descriptions" sub={<>What each folder is for, what it’s not for, and typical posts; every layer reads these. {changed.length} folders updated. Editable later in <a href="#settings/folders" className="underline decoration-[#cfcfcf] underline-offset-4">Settings › Folders</a>.</>}>
        <button type="button" aria-expanded={openD} onClick={() => setOpenD((v) => !v)} className="inline-flex items-center gap-1 text-[13px] font-medium text-ink">{openD ? "Hide" : `Show the ${changed.length} descriptions`}<ChevronDown size={14} className={cn("transition", openD && "rotate-180")} /></button>
        {openD && <ul className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {(all ? changed : changed.slice(0, 4)).map((x) => (
            <li key={x.slug} className="text-[13px] leading-[1.5]">
              <div className="font-semibold text-ink">{x.name}</div>
              <p className="text-[#3a3a3a]">{x.after.description}</p>
              {x.after.not_for && <p className="text-mute"><span className="font-medium">Not for:</span> {x.after.not_for}</p>}
              {x.after.typical && <p className="text-faint"><span className="font-medium">Typical:</span> {x.after.typical}</p>}
              {x.before.description !== x.after.description && <p className="mt-1 text-[12px] text-faint"><span className="font-medium">Was:</span> <span className="line-through decoration-[#d6d6d6]">{x.before.description}</span></p>}
            </li>
          ))}
        </ul>}
        {openD && changed.length > 4 && <button type="button" onClick={() => setAll((v) => !v)} className="mt-4 text-[13px] font-medium text-mute underline decoration-[#d6d6d6] underline-offset-4 hover:text-ink">{all ? "Show fewer" : `Show all ${changed.length}`}</button>}
      </Card>
    </>
  );
}

function Group({ slug, name, props, names, cover, pickable, editable, overrides, onOverride }: {
  slug: string; name: string; props: Prop[]; names: Record<string, string>; cover?: string; pickable: Folder[]; editable: boolean;
  overrides: Record<string, string>; onOverride: (id: string, slug: string | null) => void;
}) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const shown = all ? props : props.slice(0, 8);
  const mine = props.filter((p) => p.id in overrides).length;
  return (
    <div className="border-b border-[#f2f2f2] last:border-0" data-testid={`tax-group-${slug}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-4 px-5 py-4 text-left transition hover:bg-[#fafafa] sm:px-7">
        {slug === TO_SORT ? <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#f3f3f3] text-[15px] text-faint">?</span> : cover ? <img src={cover} alt="" className="h-10 w-10 shrink-0 rounded-xl object-cover" /> : <span className="h-10 w-10 shrink-0 rounded-xl bg-[#f0f0f0]" />}
        <span className="min-w-0 flex-1"><span className="block truncate text-[14.5px] font-semibold tracking-[-0.01em] text-ink">{name}</span>
          <span className="block truncate text-[12.5px] text-faint">{slug === TO_SORT ? (editable ? "No two layers agreed; you’ll file these from To sort" : "No two layers agreed; sent to To sort") : slug === "misc" ? "Memes, jokes, random articles" : `${props.length} post${props.length === 1 ? "" : "s"} ${editable ? "move" : "moved"} here`}{mine ? ` · ${mine} changed by you` : ""}</span></span>
        <span className="grid h-7 min-w-7 place-items-center rounded-full bg-[#f3f3f3] px-2.5 text-[12.5px] font-semibold tabular-nums text-ink">{props.length}</span>
        <ChevronDown size={16} className={cn("shrink-0 text-faint transition", open && "rotate-180")} />
      </button>
      {open && <div className="px-5 pb-5 sm:px-7">
      <ul className="divide-y divide-[#f2f2f2]">
        {shown.map((p) => {
          const it = p.item, v = visualOf(it), text = previewText(it).replace(/\s*\n+\s*/g, " ");
          const mine = p.id in overrides;
          return (
            <li key={p.id} className="flex items-center gap-3 py-2.5">
              {v ? <img src={v.src} alt="" className="h-11 w-11 shrink-0 rounded-xl object-cover" style={{ background: it.tint || "#f2f2f2" }} /> : <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#f3f3f3] text-[10px] text-mute">Aa</span>}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[12.5px]"><Avatar src={it.author.avatar} name={it.author.name} size={14} square={it.author.square} /><span className="truncate font-semibold text-ink">{it.author.name}</span>
                  <span className="hidden truncate text-faint sm:inline">· from {names[p.from] ?? p.from}</span></div>
                <p className="truncate text-[13px] text-[#4a4a4a]">{text || it.caption}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px]">
                  {p.tags.map((t) => <span key={t} className="inline-flex h-5 items-center gap-1 rounded-full bg-[#f3f3f3] px-2 font-medium text-ink"><Tag size={10} />{t}</span>)}
                  {mine ? <span className="font-medium text-ink">Changed by you</span> : p.moved_since ? <span className="text-mute">You moved it since the preview</span>
                    : p.final ? <span className="text-faint">{p.agree === "all" ? "Luna, Jev and similar posts agree" : `${[p.votes.luna === p.final && "Luna", p.votes.jev === p.final && "Jev", p.votes.knn === p.final && "similar posts"].filter(Boolean).join(" + ")} agree`}</span>
                    : p.suggested ? <span className="text-faint">Best guess: {names[p.suggested] ?? p.suggested}</span> : null}
                  {p.error && <span className="text-[#c4320a]">{p.error}</span>}
                </div>
              </div>
              {editable && !p.moved_since && (
                <div className="relative flex shrink-0 items-center gap-1">
                  {mine && <Btn size="sm" kind="ghost" onClick={() => onOverride(p.id, null)}>Reset</Btn>}
                  {!mine && slug === TO_SORT && p.suggested && <Btn size="sm" kind="secondary" className="hidden sm:inline-flex" onClick={() => onOverride(p.id, p.suggested)}>{names[p.suggested] ?? p.suggested}</Btn>}
                  <Btn size="sm" kind="outline" onClick={() => setPick(pick === p.id ? null : p.id)}>Change <ChevronDown size={13} /></Btn>
                  {pick === p.id && <FolderPicker align="right" folders={pickable} current={p.final ?? TO_SORT} onPick={(s) => { setPick(null); onOverride(p.id, s); }} onClose={() => setPick(null)} />}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {props.length > 8 && <button type="button" onClick={() => setAll((v) => !v)} className="mt-3 text-[13px] font-medium text-mute underline decoration-[#d6d6d6] underline-offset-4 hover:text-ink">{all ? "Show fewer" : `Show all ${props.length}`}</button>}
      </div>}
    </div>
  );
}
