import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import App from "./App";
import { useLive } from "./hooks/useLive";
import { SettingsPage } from "./pages/Settings";
import { ActivityPage } from "./pages/Activity";
import { EvalPage } from "./pages/EvalReport";
import { TeachPage } from "./pages/Teach";
import { TaxonomyPage } from "./pages/Taxonomy";
import { LoginPage } from "./pages/Login";
import { SetupPage } from "./pages/Setup";
import { SharedPostPage } from "./pages/SharedPost";
import { api, SHARED_POST } from "./lib/api";
import { setZone } from "./lib/time";
import "./index.css";

/** One live connection (SSE + status) shared by the wall and the #settings / #activity / #eval pages. */
const PAGE_IDS = new Set(["settings", "activity", "eval", "teach", "taxonomy", "setup"]);
/** The page part of the hash; Library's own state (#f=…, #open=…) is all "library". */
const pageOf = (h: string) => { const p = h.replace(/^#/, "").split(/[/?]/)[0]; return PAGE_IDS.has(p) ? p : p === "labels" ? "teach" : ""; };

/** `fresh`: a new install with nothing in it yet, known from the login check, so the setup page shows without a flash of the wall. */
function Root({ fresh }: { fresh: boolean }) {
  const live = useLive();
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    // Review labels lives in Teach now
    if (location.hash.replace(/^#/, "").startsWith("labels")) history.replaceState(null, "", "#teach");
    const f = () => {
      const next = location.hash;
      if (next.replace(/^#/, "").startsWith("labels")) { history.replaceState(null, "", "#teach"); }
      const changesPage = pageOf(next) !== pageOf(document.body.dataset.page ? `#${document.body.dataset.page}` : "");
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      if (changesPage && doc.startViewTransition && !reduce) doc.startViewTransition(() => flushSync(() => setHash(location.hash)));
      else setHash(location.hash);
    };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  const page = pageOf(hash);
  useEffect(() => { document.body.dataset.page = page; }, [page]);
  useEffect(() => { if (page !== "") window.scrollTo(0, 0); }, [page]);
  const setup = live.status ? live.status.setup : undefined; // undefined: not known yet
  // setup is over (or never was): its address leads to the library
  useEffect(() => { if (page === "setup" && setup === null) location.replace("#"); }, [page, setup]);
  if (page === "setup" || (page === "" && (setup === undefined ? fresh : setup?.front))) return <SetupPage live={live} />;
  if (page === "settings") return <SettingsPage live={live} />;
  if (page === "activity") return <ActivityPage live={live} />;
  if (page === "eval") return <EvalPage live={live} />;
  if (page === "teach") return <TeachPage live={live} />;
  if (page === "taxonomy") return <TaxonomyPage live={live} />;
  return <App live={live} />;
}

type Me = { configured: boolean; authed: boolean; setup: boolean; time_zone: string | null };

/** A shared post renders just that post; anything else waits for the login check first (no data loads before it). */
function Gate() {
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (!SHARED_POST) void api<Me>("GET", "/api/auth/me").then((m) => { setZone(m.time_zone); setMe(m); }).catch((e) => setErr(String(e.message || e))); }, []);
  if (SHARED_POST) return <SharedPostPage base={SHARED_POST} />;
  if (err) return <div className="grid min-h-screen place-items-center p-8 text-center text-[14px] text-mute">Couldn’t reach X-Cache: {err}</div>;
  if (!me) return null;
  if (!me.authed) return <LoginPage configured={me.configured} fresh={me.setup} />;
  return <Root fresh={me.setup} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Gate />
  </StrictMode>,
);
