/** Live library state: /api/data + /api/status, kept fresh over SSE (/api/events) without reloads (§13). */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Data, Item } from "../types";
import { api, type Status, type Progress, type Run } from "../lib/api";

export type Live = {
  data: Data | null; status: Status | null; error: string | null;
  progress: (Progress & { kind: string; id: number }) | null;
  /** ids added live in this session, in arrival order (for the enter animation) */
  arrived: string[];
  lastRun: Run | null;
  refreshStatus: () => Promise<void>;
  reloadData: () => Promise<void>;
  patchItem: (it: Item) => void;
  removeItem: (id: string) => void;
  toast: { text: string; tone: "ok" | "error" } | null;
  say: (text: string, tone?: "ok" | "error") => void;
};

const order = (items: Item[]) => {
  const s = [...items].sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
  s.forEach((it, i) => { it.saved = i; });
  return s;
};

export function useLive(): Live {
  const [data, setData] = useState<Data | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Live["progress"]>(null);
  const [arrived, setArrived] = useState<string[]>([]);
  const [lastRun, setLastRun] = useState<Run | null>(null);
  const [toast, setToast] = useState<Live["toast"]>(null);
  const toastTimer = useRef<number>(0);

  const say = useCallback((text: string, tone: "ok" | "error" = "ok") => {
    setToast({ text, tone });
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), tone === "error" ? 7000 : 4000);
  }, []);
  const refreshStatus = useCallback(async () => {
    try { const s = await api<Status>("GET", "/api/status"); setStatus(s); if (s.running_run) setProgress({ ...s.running_run.progress, kind: s.running_run.kind, id: s.running_run.id }); } catch { /* keep last */ }
  }, []);
  const reloadData = useCallback(async () => {
    try { const d = await api<Data>("GET", "/api/data"); d.items = order(d.items); setData(d); setError(null); }
    catch (e) { setError(String((e as Error).message || e)); }
  }, []);
  // folder tiles (covers, counts) come from the server: refresh just those shortly after a post changes folder or leaves
  const foldersTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshFolders = useCallback(() => {
    if (foldersTimer.current) return; // already due: posts coming in one after the other mustn't keep putting it off
    foldersTimer.current = setTimeout(async () => {
      foldersTimer.current = null;
      try { const d = await api<Pick<Data, "folders" | "allCovers">>("GET", "/api/data/folders"); setData((cur) => (cur ? { ...cur, ...d } : cur)); } catch { /* keep last */ }
    }, 800);
  }, []);
  const patchItem = useCallback((it: Item) => setData((d) => {
    if (!d) return d;
    const i = d.items.findIndex((x) => x.id === it.id);
    if (i < 0 || d.items[i].folder !== it.folder) refreshFolders();
    const items = i >= 0 ? d.items.map((x) => (x.id === it.id ? it : x)) : [it, ...d.items];
    return { ...d, items: order(items) };
  }), [refreshFolders]);
  const addItems = useCallback((its: Item[]) => {
    refreshFolders();
    const ids = new Set(its.map((i) => i.id));
    setData((d) => (d ? { ...d, items: order([...its, ...d.items.filter((x) => !ids.has(x.id))]) } : d));
    setArrived((a) => [...a, ...ids]);
  }, [refreshFolders]);
  const removeItem = useCallback((id: string) => { refreshFolders(); setData((d) => (d ? { ...d, items: order(d.items.filter((x) => x.id !== id)) } : d)); }, [refreshFolders]);

  useEffect(() => { void reloadData(); void refreshStatus(); }, [reloadData, refreshStatus]);

  useEffect(() => {
    let es: EventSource | null = null;
    let retry = 0;
    let closed = false;
    // a post on its own shows at once; hundreds in a row are added a few at a time, so the wall isn't moving all the time
    let waiting: Item[] = [], shownAt = 0, timer: ReturnType<typeof setTimeout> | null = null, importing = false;
    const show = () => { if (timer) clearTimeout(timer); timer = null; if (waiting.length) { addItems(waiting); waiting = []; shownAt = Date.now(); } };
    const connect = () => {
      es = new EventSource("/api/events");
      es.addEventListener("hello", () => { retry = 0; });
      es.addEventListener("run.started", (e) => {
        const d = JSON.parse((e as MessageEvent).data);
        setProgress({ done: 0, total: 0, stage: "Starting", kind: d.kind, id: d.run_id });
        void refreshStatus();
      });
      es.addEventListener("run.progress", (e) => {
        const d = JSON.parse((e as MessageEvent).data);
        importing = d.kind === "fetch_all";
        setProgress({ done: d.done, total: d.total, stage: d.stage, kind: d.kind, id: d.run_id });
      });
      es.addEventListener("item.added", (e) => {
        const { item } = JSON.parse((e as MessageEvent).data);
        if (!item) return;
        waiting.push(item);
        const wait = importing ? shownAt + 4000 - Date.now() : 0;
        if (wait <= 0) show(); else timer ??= setTimeout(show, wait);
      });
      es.addEventListener("item.updated", (e) => {
        const { item, archived } = JSON.parse((e as MessageEvent).data);
        if (!item) return;
        if (archived || item.status === "archived") removeItem(item.id); else patchItem(item);
      });
      // taxonomy change applied / rolled back: folders and many posts changed at once
      es.addEventListener("data.changed", () => { void reloadData(); void refreshStatus(); });
      es.addEventListener("run.finished", (e) => {
        const { run } = JSON.parse((e as MessageEvent).data);
        importing = false; show();
        setProgress(null);
        if (run) {
          const r: Run = { ...run, params: JSON.parse(run.params_json || "{}"), stats: JSON.parse(run.stats_json || "{}"), cost_total: (run.cost_x || 0) + (run.cost_openai || 0) + (run.cost_gemini || 0) + (run.cost_typesafe || 0) };
          setLastRun(r);
          if (r.kind === "fetch_all") void reloadData(); // it can put older posts between the ones already here
        }
        void refreshStatus();
      });
      es.onerror = () => {
        es?.close();
        if (closed) return;
        retry = Math.min(retry + 1, 6);
        setTimeout(() => { if (!closed) { void refreshStatus(); connect(); } }, 1000 * 2 ** retry);
      };
    };
    connect();
    return () => { closed = true; if (timer) clearTimeout(timer); es?.close(); };
  }, [patchItem, addItems, removeItem, refreshStatus, reloadData]);

  // "Refreshed 2 h ago" and isNew expiry tick
  const [, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick((t) => t + 1), 30_000); return () => clearInterval(id); }, []);

  return { data, status, error, progress, arrived, lastRun, refreshStatus, reloadData, patchItem, removeItem, toast, say };
}
