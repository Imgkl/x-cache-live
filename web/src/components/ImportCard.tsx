/** Bringing in the bookmarks for the first time: how far it is, what came of it, and what's next. On the wall until dismissed. */
import { useRef, useState } from "react";
import { Check } from "lucide-react";
import { api, ApiError, usd } from "../lib/api";
import type { Live } from "../hooks/useLive";
import type { Item } from "../types";
import { count, estimate, timeLeft, X_MOST } from "../lib/setup";
import { Btn } from "./ui";

/** Starts (or continues) the import. Without a limit X's whole list is read; posts already here are skipped. */
export async function startImport(live: Live, limit: number | null) {
  await api("POST", "/api/sync/fetch-all", limit ? { limit } : undefined);
  await live.refreshStatus();
}

export function ImportCard({ live, items }: { live: Live; items: Item[] }) {
  const imp = live.status?.setup?.import;
  const [busy, setBusy] = useState(false);
  const since = useRef<{ run: number; at: number; done: number } | null>(null);
  const running = imp?.status === "running";
  const failed = !!imp && !running && imp.status !== "ok" && imp.status !== "partial";
  if (!imp || (failed && !items.length)) return null; // nothing came in: the setup page says why
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); } catch (e) { live.say((e as ApiError).message, "error"); } finally { setBusy(false); void live.refreshStatus(); }
  };
  const p = running && live.progress?.id === imp.run_id ? live.progress : null;
  if (p && p.total > 0 && since.current?.run !== imp.run_id) since.current = { run: imp.run_id, at: Date.now(), done: p.done };
  const sorted = items.filter((i) => i.folder !== "to-sort");
  const folders = new Set(sorted.map((i) => i.folder)).size;
  const unsure = items.filter((i) => i.unsure).length, waiting = items.length - sorted.length;
  const rest = estimate(Math.max(0, X_MOST - items.length));

  let title: string, sub: React.ReactNode, actions: React.ReactNode = null;
  if (running) {
    title = imp.limit ? `Bringing in your latest ${imp.limit} bookmarks` : "Bringing in your bookmarks";
    sub = p && p.total > 0
      ? <span className="tabular-nums">{p.done} of {p.total}, {timeLeft(p.done, p.total, since.current, Date.now())}. You can close this page.</span>
      : "Reading your bookmarks from X. You can close this page.";
  } else if (failed) {
    title = `Stopped after ${count(items.length, "post")}`;
    sub = <>{imp.error === "server restarted" ? "X-Cache was restarted." : `${imp.error ?? "Something went wrong"}.`.replace(/\.\.$/, ".")} What’s here is saved. Continue picks up the ones that are missing.</>;
    actions = <>
      <Btn kind="primary" disabled={busy || !!live.progress} onClick={() => act(() => startImport(live, imp.limit))}>Continue</Btn>
      {imp.status === "failed" && <a href="#settings/connections" className="inline-flex h-9 items-center rounded-full px-4 text-[13.5px] font-medium text-ink transition hover:bg-[#f3f3f3]">Check the keys</a>}
    </>;
  } else if (!items.length) {
    title = "X sent no bookmarks";
    sub = "Save a post on x.com, then press Refresh at the top.";
    actions = <Btn kind="secondary" disabled={busy} onClick={() => act(() => api("POST", "/api/setup/close"))}>Done</Btn>;
  } else {
    title = `${count(items.length, "post")} sorted into ${count(folders, "folder")}`;
    sub = <>
      {unsure > 0 ? <>{count(unsure, "is", "are")} marked Unsure: a best guess to check. <a href="#teach" className="font-medium text-ink underline decoration-[#cfcfcf] underline-offset-4 hover:decoration-ink">Go through them in Teach</a>, and later posts are sorted better. </> : "Move any that’s in the wrong place, and later posts are sorted better. "}
      {waiting > 0 && <>{count(waiting, "post fits", "posts fit")} no folder and {waiting === 1 ? "waits" : "wait"} in To sort. </>}
      {imp.status === "partial" && imp.error ? `${imp.error}. ` : ""}
      {imp.more && `X has more of your bookmarks: up to ${X_MOST - items.length}, about ${rest.minutes} minutes and ${usd(rest.usd, 2)}.`}
    </>;
    actions = <>
      {imp.more && <Btn kind="primary" disabled={busy || !!live.progress} onClick={() => act(() => startImport(live, null))}>Bring in the rest</Btn>}
      <Btn kind={imp.more ? "ghost" : "primary"} disabled={busy} onClick={() => act(() => api("POST", "/api/setup/close"))}>Done</Btn>
    </>;
  }
  const pct = p && p.total > 0 ? (p.done / p.total) * 100 : null;
  return (
    <section data-testid="import-card" aria-live="polite" className="rise overflow-hidden rounded-[24px] shadow-[0_0_0_1px_rgba(0,0,0,.07)]">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 px-5 py-5 sm:px-6">
        <div className="flex min-w-0 flex-1 basis-[320px] gap-3.5">
          {!running && !failed && items.length > 0 && <span className="mt-px grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#16B364] text-white"><Check size={14} strokeWidth={3} /></span>}
          {failed && <span className="mt-[9px] h-2 w-2 shrink-0 rounded-full bg-[#e5484d]" />}
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold leading-[1.45] tracking-[-0.02em] text-ink">{title}</h2>
            <p className="mt-0.5 max-w-[680px] text-[13.5px] leading-[1.55] text-mute">{sub}</p>
          </div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {running && (
        <div className="h-1 overflow-hidden bg-[#f1f1f1]" role="progressbar" aria-valuenow={p?.done} aria-valuemax={p?.total || undefined} aria-label={title}>
          {pct != null ? <div className="h-full bg-[#16B364] transition-[width] duration-500 ease-out" style={{ width: `${pct}%` }} /> : <div className="indeterminate h-full w-1/3 bg-[#16B364]" />}
        </div>
      )}
    </section>
  );
}
