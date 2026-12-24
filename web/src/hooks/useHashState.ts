import { useCallback, useEffect, useMemo, useState } from "react";

export type Sort = "saved" | "newest" | "oldest" | "liked";
export type Filters = {
  folders: string[];
  kinds: string[];
  tags: string[];
  authors: string[];
  years: string[];
  q: string;
  mode: "pins" | "images";
  sort: Sort;
  open?: string;
  seed?: number;
  unsure?: boolean;
};

const SORTS: Sort[] = ["saved", "newest", "oldest", "liked"];
const empty: Filters = { folders: [], kinds: [], tags: [], authors: [], years: [], q: "", mode: "pins", sort: "saved" };

function parse(hash: string): Filters {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const list = (k: string) => (p.get(k) || "").split(",").map((s) => s.trim()).filter(Boolean);
  const sort = p.get("sort") as Sort;
  return {
    folders: list("f"),
    kinds: list("k").map((k) => (k === "images" ? "photos" : k)),
    tags: list("t"),
    authors: list("a"),
    years: list("y"),
    q: p.get("q") || "",
    mode: p.get("mode") === "images" ? "images" : "pins",
    sort: SORTS.includes(sort) ? sort : "saved",
    open: p.get("open") || undefined,
    seed: p.get("seed") ? Number(p.get("seed")) : undefined,
    unsure: p.get("u") === "1",
  };
}

function serialize(f: Filters) {
  const p = new URLSearchParams();
  if (f.folders.length) p.set("f", f.folders.join(","));
  if (f.kinds.length) p.set("k", f.kinds.join(","));
  if (f.tags.length) p.set("t", f.tags.join(","));
  if (f.authors.length) p.set("a", f.authors.join(","));
  if (f.years.length) p.set("y", f.years.join(","));
  if (f.q) p.set("q", f.q);
  if (f.mode === "images") p.set("mode", "images");
  if (f.sort !== "saved") p.set("sort", f.sort);
  if (f.open) p.set("open", f.open);
  if (f.seed != null) p.set("seed", String(f.seed));
  if (f.unsure) p.set("u", "1");
  return p.toString();
}

export function useHashState() {
  const [filters, setFilters] = useState<Filters>(() => parse(location.hash));

  useEffect(() => {
    const on = () => setFilters(parse(location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const write = useCallback((next: Filters | ((prev: Filters) => Filters)) => {
    setFilters((prev) => {
      const n = typeof next === "function" ? next(prev) : next;
      const s = serialize(n);
      const target = s ? `#${s}` : "";
      if (location.hash !== target) history.replaceState(null, "", target || location.pathname + location.search);
      return n;
    });
  }, []);

  const toggle = useCallback((key: "folders" | "kinds" | "tags" | "authors" | "years", value: string) => {
    write((prev) => {
      const set = new Set(prev[key]);
      if (set.has(value)) set.delete(value); else set.add(value);
      return { ...prev, [key]: [...set], seed: undefined };
    });
  }, [write]);

  const clear = useCallback(() => write((f) => ({ ...empty, mode: f.mode, sort: f.sort })), [write]);

  const refineCount = useMemo(
    () => filters.kinds.length + filters.tags.length + filters.authors.length + filters.years.length,
    [filters],
  );

  return { filters, setFilters: write, toggle, clear, refineCount };
}
