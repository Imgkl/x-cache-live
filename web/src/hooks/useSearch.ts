/** Search ranks by meaning (Gemini, on the server); exact words (names, tools, phrases) add a boost.
 *  Until the meaning answer arrives (~0.5 s) the word matches show on their own. */
import { useEffect, useMemo, useState } from "react";
import type { Folder, Item } from "../types";
import { api } from "../lib/api";
import { indexItems, keywordSearch, rankResults, type Rel, type Result } from "../lib/search";

export type SearchResult = { results: Result[]; words: string[]; loading: boolean; semantic: boolean };

const memo = new Map<string, Rel>();

export function useSearch(q: string, items: Item[], folders: Folder[]): SearchResult {
  const docs = useMemo(() => indexItems(items, folders), [items, folders]);
  const query = q.trim();
  const { hits, near, words } = useMemo(() => keywordSearch(docs, query), [docs, query]);
  const want = query.length >= 2 && !/^@\S*$/.test(query);
  const [rel, setRel] = useState<{ q: string; r: Rel | null } | null>(null);
  useEffect(() => {
    if (!want) return;
    const k = query.toLowerCase();
    if (memo.has(k)) { setRel({ q: query, r: memo.get(k)! }); return; }
    const t = setTimeout(() => {
      void api<Rel>("GET", `/api/search/related?q=${encodeURIComponent(query)}`)
        .then((r) => { if (r.available) memo.set(k, r); setRel({ q: query, r }); })
        .catch(() => setRel({ q: query, r: null }));
    }, 250);
    return () => clearTimeout(t);
  }, [query, want]);
  const r = want && rel?.q === query ? rel.r : null;
  const results = useMemo(() => rankResults(hits, r, items, near), [r, hits, near, items]);
  return { results, words, loading: want && rel?.q !== query, semantic: !!r?.available };
}
