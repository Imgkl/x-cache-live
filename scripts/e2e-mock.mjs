// End-to-end run of a *running* X-Cache server against the mock providers (npm run mocks).
// Usage: APP=http://127.0.0.1:8080 MOCK=http://127.0.0.1:9990 DATA_DIR=/tmp/xc-e2e node scripts/e2e-mock.mjs
// Uses fake keys only. Never point this at real provider bases.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const APP = process.env.APP || "http://127.0.0.1:8080";
const MOCK = process.env.MOCK || "http://127.0.0.1:9990";
const DATA = process.env.DATA_DIR || "/tmp/xc-e2e";
const KEYS = {
  x_client_id: "mock-client-id-QX7c",
  openai_api_key: "sk-proj-TESTSECRETopenai000000000001a2b",
  gemini_api_key: "AIzaSyTESTSECRETgemini00000000000003c4d",
  typesafe_api_key: "ts-TESTSECRETtypesafe0000000000005e6f",
};
const seen = []; // every API response body, for the leak check
const log = (...a) => console.log("•", ...a);
async function call(method, p, body) {
  const h = { Origin: APP };
  if (method !== "GET") h["X-XCache"] = "1";
  if (body !== undefined) h["Content-Type"] = "application/json";
  let r;
  for (let i = 0; ; i++) {
    try { r = await fetch(APP + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" }); break; }
    catch (e) { if (method !== "GET" || i >= 3) throw e; await new Promise((s) => setTimeout(s, 500)); }
  }
  const t = await r.text(); seen.push(t);
  let j = null; try { j = JSON.parse(t); } catch { /* */ }
  return { status: r.status, body: j, headers: r.headers };
}
const ok = async (m, p, b) => { const r = await call(m, p, b); if (r.status >= 400) throw new Error(`${m} ${p} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const control = (b) => fetch(MOCK + "/__control", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
const mockState = () => fetch(MOCK + "/__state").then((r) => r.json());
async function job(p, body) {
  const r = await call("POST", p, body);
  assert.equal(r.status, 202, `${p}: ${JSON.stringify(r.body)}`);
  for (let i = 0; i < 1200; i++) {
    const run = await ok("GET", `/api/runs/${r.body.run_id}`);
    if (run.status !== "running") return run;
    await new Promise((s) => setTimeout(s, 250));
  }
  throw new Error("timeout " + p);
}
const t0 = Date.now();

// 1. fresh install: seed import
let d = await ok("GET", "/api/data");
const seedCount = d.items.filter((i) => i.source === "seed").length;
log("seed items", d.items.length, "folders", d.folders.length); assert.ok(seedCount > 600);
let st = await ok("GET", "/api/status");
assert.equal(st.keys.openai.set, false);

// 2. keys → Settings, never echoed
for (const [k, v] of Object.entries(KEYS)) {
  const r = await ok("PUT", `/api/secrets/${k}`, { value: v });
  assert.equal(r.last4, v.slice(-4)); assert.ok(!JSON.stringify(r).includes(v));
}
const mode = fs.statSync(path.join(DATA, "secrets.json")).mode & 0o777;
log("secrets.json mode", mode.toString(8)); assert.equal(mode, 0o600);

// 3. Connect X (PKCE through the mock's authorize page)
const start = await call("GET", "/auth/x/start");
assert.equal(start.status, 302);
const auth = await fetch(start.headers.get("location"), { redirect: "manual" });
const cb = new URL(auth.headers.get("location"));
const done = await call("GET", cb.pathname + cb.search);
assert.match(done.headers.get("location") || "", /x=connected/);
st = await ok("GET", "/api/status"); log("connected as @" + st.x_user.username);

// 4. Test buttons
for (const k of Object.keys(KEYS)) { const r = await ok("POST", `/api/secrets/${k}/test`); assert.ok(r.ok, `${k} test: ${r.detail}`); log("test", k, "✓", r.detail); }

// 5. Prepare seed
let run = await job("/api/setup/seed");
st = await ok("GET", "/api/status");
log("seed setup", run.status, `embedded ${st.seed_setup.embedded}/${st.seed_setup.total} captioned ${st.seed_setup.captioned}/${st.seed_setup.images_total}`, "cost", run.cost_total);
assert.ok(st.seed_setup.done);

// 6. Diagnostics
for (const c of ["v1", "v2", "v3", "v4", "v6", "v11"]) { run = await job(`/api/diagnostics/${c}`); log("diag", c, run.status, run.result?.detail); }

// 7. Refresh with 12 new bookmarks
await control({ addNew: { n: 12 } });
run = await job("/api/sync/refresh");
log("refresh", run.status, JSON.stringify(run.stats), "cost", run.cost_total);
assert.equal(run.stats.new, 12);
d = await ok("GET", "/api/data");
const fresh = d.items.filter((i) => i.isNew);
log("new on wall", fresh.length, "to sort", d.items.filter((i) => i.state === "to_sort").length);
assert.equal(fresh.length, 12);
// seed untouched
assert.equal(d.items.filter((i) => i.source === "seed").length, seedCount);

// 8. To sort: file one with one tap
const review = await ok("GET", "/api/review");
log("review queue", review.items?.length ?? review.length);
const q = review.items ?? review;
if (q.length) { const it = q[0]; const top = it.top3?.[0]?.slug ?? d.folders[0].slug; const r = await ok("POST", `/api/items/${it.item.id}/file`, { slug: top }); log("filed", it.item.id, "→", r.item.folder, "top3", JSON.stringify(it.top3)); }

// 9. Unbookmark
const victim = fresh[fresh.length - 1].id;
run = null;
const nBefore = (await mockState()).bookmarks;
const ub = await ok("POST", `/api/items/${victim}/unbookmark`);
if (ub.run_id) { for (;;) { const r = await ok("GET", `/api/runs/${ub.run_id}`); if (r.status !== "running") { run = r; break; } await new Promise((s) => setTimeout(s, 200)); } }
let ms = await mockState();
assert.equal(ms.bookmarks, nBefore - 1); log("unbookmarked", victim, "cost", run?.cost_total);
const arch = await ok("GET", "/api/archive"); assert.ok(arch.some((a) => a.id === victim));

// 10. Fetch all reconciles removals made on x.com
const gone = d.items.find((i) => i.source === "seed").id;
await control({ removeIds: [gone] });
run = await job("/api/sync/fetch-all", { max_usd: 0.8 });
log("fetch all", run.status, JSON.stringify(run.stats), "cost", run.cost_total);
d = await ok("GET", "/api/data");
assert.ok(d.items.find((i) => i.id === gone)?.removedOnX, "removed flagged");

// 11. Dry run: nothing saved
await control({ addNew: { n: 3 } });
const before = (await ok("GET", "/api/data")).items.length;
run = await job("/api/sync/dry-run", { mode: "refresh" });
const after = (await ok("GET", "/api/data")).items.length;
log("dry run", run.status, "proposals", run.result?.proposals?.length, "items before/after", before, after);
assert.equal(before, after); assert.equal(run.result.proposals.length, 3);

// 12. Failure modes
await control({ faults: { "openai.responses": [{ status: 503, times: 3 }] } });
run = await job("/api/sync/refresh");
log("refresh with 3×503 from OpenAI", run.status, JSON.stringify(run.stats));
await control({ clearFaults: true });
await control({ addNew: { n: 2 }, faults: { "typesafe.systemone": [{ status: 500, times: 50 }] } });
run = await job("/api/sync/refresh");
log("refresh with TypeSafe down", run.status, JSON.stringify(run.stats), run.error ?? "");
await control({ clearFaults: true });
st = await ok("GET", "/api/status"); log("error items", st.error_count);
if (st.error_count) { const r = await call("POST", "/api/items/retry-errors"); if (r.status === 202) { for (;;) { const x = await ok("GET", `/api/runs/${r.body.run_id}`); if (x.status !== "running") { log("retry errors", x.status, JSON.stringify(x.stats)); break; } await new Promise((s) => setTimeout(s, 200)); } } }
await control({ addNew: { n: 1 }, faults: { "x.bookmarks": [{ status: 429, headers: { "x-rate-limit-reset": String(Math.floor(Date.now() / 1000) + 900) }, times: 1 }] } });
run = await job("/api/sync/refresh");
st = await ok("GET", "/api/status");
log("refresh with X 429", run.status, run.error ?? "", "rate_limited_until", st.rate_limited_until);
await control({ clearFaults: true });
// access token revoked on X's side, refresh still works → one refresh + retry, run succeeds
await control({ expireAll: true, addNew: { n: 1 } });
run = await job("/api/sync/refresh");
log("refresh after X dropped the access token", run.status, JSON.stringify(run.stats));
assert.equal(run.status, "ok");
// app access revoked on x.com: refresh fails with invalid_grant → disconnected, banner
await control({ faults: { "x.token": [{ status: 400, body: { error: "invalid_grant" }, times: 1 }] }, expireAll: true });
run = await job("/api/sync/refresh");
st = await ok("GET", "/api/status");
log("refresh with revoked X app", run.status, run.error ?? "", "x_connected", st.keys.x_connected);
assert.equal(st.keys.x_connected, false);
await control({ clearFaults: true });
if (!st.keys.x_connected) {
  const s2 = await call("GET", "/auth/x/start"); const a2 = await fetch(s2.headers.get("location"), { redirect: "manual" });
  const c2 = new URL(a2.headers.get("location")); await call("GET", c2.pathname + c2.search); log("reconnected X");
}

// 13. Re-classify preview (non-seed only)
const est = await ok("POST", "/api/classify/estimate", { scope: "to_sort" }).catch((e) => ({ error: e.message }));
log("reclassify estimate", JSON.stringify(est));

// 14. Accuracy test on the sample (mock)
run = await job("/api/eval/run", {});
log("eval", run.status, run.result?.summary, "cost", run.cost_total);
const ev = await ok("GET", "/api/eval/latest"); assert.ok(ev.report.layers); assert.equal(ev.report.has_items, true);

// 14b. Review labels: candidates from the eval's per-post answers; accept / undo / keep / other / bulk accept
let lab = await ok("GET", "/api/labels");
log("label review", JSON.stringify(lab.counts), "confirmed", lab.confirmed);
assert.equal(lab.available, true); assert.ok(lab.counts.total > 0 && lab.counts["1"] > 0);
const [c1, c2, c3] = lab.items;
let r1 = await ok("POST", `/api/labels/${c1.id}`, { action: "accept" }); assert.equal(r1.item.folder, c1.suggested); assert.equal(r1.item.labelSource, "user");
const u1 = await ok("POST", "/api/labels/undo", { batch: r1.batch }); assert.equal(u1.items[0].folder, c1.current);
await ok("POST", `/api/labels/${c2.id}`, { action: "keep" });
const other = d.folders.find((f) => ![c3.current, c3.suggested, "other"].includes(f.slug)).slug;
r1 = await ok("POST", `/api/labels/${c3.id}`, { action: "other", slug: other }); assert.equal(r1.item.folder, other);
const bulkR = await ok("POST", "/api/labels/bulk-accept", { tiers: [1] }); log("bulk accept (all three agree)", bulkR.n);
lab = await ok("GET", "/api/labels?summary=1"); assert.equal(lab.confirmed, 2 + bulkR.n); assert.equal(lab.counts["1"], 0);
run = await job("/api/eval/run", {});
const ev2 = await ok("GET", "/api/eval/latest"); log("eval again: graded against", ev2.report.user_labels, "labels confirmed by you"); assert.equal(ev2.report.user_labels, lab.confirmed + 1); // + the new post filed from To sort above

// 14c. Taxonomy change: plan → preview (nothing changes) → override → apply → tags → rollback → preview again (left pending)
// update 4 (plan topics-v3): Open source + Dev tips become tags; Misc and Indie tools / apps stay folders
const rsFresh = await ok("GET", "/api/taxonomy/restore");
log("taxonomy restore on a fresh install:", rsFresh.state?.status, rsFresh.state?.reason ?? ""); assert.equal(rsFresh.state.status, "skipped"); assert.equal(rsFresh.moves.length, 0);
assert.equal((await ok("GET", "/api/status")).restore, null);
let tx = await ok("GET", "/api/taxonomy/change");
assert.deepEqual(tx.plan.convert.map((c) => c.slug), ["open-source", "dev-tips"]); assert.deepEqual(tx.plan.dissolve, []);
log("taxonomy plan", tx.plan.convert.map((c) => `${c.name}→#${c.tag}`).join(", "), "| dissolve", tx.plan.dissolve.map((c) => c.name).join(","), "| add", tx.plan.add.map((a) => a.name).join(","), "| affected", tx.plan.affected, "≈", tx.plan.estimate_usd);
const foldersBefore = JSON.stringify((await ok("GET", "/api/data")).folders);
run = await job("/api/taxonomy/change/preview"); log("preview", run.status, JSON.stringify(run.result ?? run.stats));
assert.equal(JSON.stringify((await ok("GET", "/api/data")).folders), foldersBefore, "preview must not change folders");
tx = await ok("GET", "/api/taxonomy/change"); assert.equal(tx.change.status, "preview");
const pTo = tx.change.proposals.find((x) => x.final);
await ok("PATCH", `/api/taxonomy/change/${tx.change.id}`, { overrides: { [pTo.id]: "to_sort" } });
const ap = await ok("POST", `/api/taxonomy/change/${tx.change.id}/apply`);
log("apply", JSON.stringify({ moved: ap.moved, to_sort: ap.to_sort, tagged: ap.tagged, v: ap.taxonomy_version, backup: ap.backup }));
assert.ok(fs.existsSync(path.join(DATA, "config", ap.backup)) || fs.readdirSync(DATA, { recursive: true }).some((f) => String(f).endsWith(ap.backup)));
d = await ok("GET", "/api/data");
assert.ok(!d.folders.some((f) => ["open-source", "dev-tips"].includes(f.slug)));
assert.ok(["misc", "indie-tools-apps"].every((s) => d.folders.some((f) => f.slug === s)), "Misc and Indie tools / apps stay folders");
assert.deepEqual(d.featuredTags, ["Open source", "Dev tips"]); assert.ok(d.items.some((i) => i.tags.includes("Open source")));
await control({ addNew: { n: 3 } }); run = await job("/api/sync/refresh");
const jevQ = (await mockState()).calls?.filter?.((c) => c.route === "typesafe.systemone").pop();
if (jevQ) { assert.ok(jevQ.body.questions.includes("tag_open_source")); log("new posts: Jev asked", jevQ.body.questions.filter((q) => q.startsWith("tag_")).join(",")); }
const rb = await ok("POST", `/api/taxonomy/change/${tx.change.id}/rollback`); log("rollback → v" + rb.taxonomy_version, "restored", rb.restored);
d = await ok("GET", "/api/data"); assert.ok(d.folders.some((f) => f.slug === "open-source"));
run = await job("/api/taxonomy/change/preview"); log("preview again (left for review)", run.status);

// 14d. Folder-matching tags (update 3): derived per folder, implied by the folder, asked of Jev; Re-tag library
const tg = await ok("GET", "/api/tags");
log("folder tags", tg.folder_tags.length, tg.folder_tags.slice(0, 6).map((x) => `${x.slug}→${x.label}`).join(", "), "| Jev tag questions", tg.questions.length);
assert.ok(tg.folder_tags.some((x) => x.slug === "animations-motion" && x.label === "Animation"));
d = await ok("GET", "/api/data");
assert.equal(d.folders.find((f) => f.slug === "swiftui-ios").tag, "SwiftUI");
const animFolders = new Set(d.items.filter((i) => i.folder === "animations-motion" || i.tags.includes("Animation")).map((i) => i.folder));
log("Animation filter spans", animFolders.size, "folders; count", d.tagCounts.Animation);
assert.ok(animFolders.size > 1);
const lastJ = (await mockState()).calls?.filter?.((c) => c.route === "typesafe.systemone").pop();
if (lastJ) assert.ok(lastJ.body.questions.some((q) => q.startsWith("ft_")), "Jev asks folder tag questions");
let rt = await ok("GET", "/api/tags/retag/estimate");
log("re-tag estimate", JSON.stringify({ posts: rt.posts, to_ask: rt.to_ask, questions: rt.questions, tokens_per_post: rt.tokens_per_post, usd: rt.estimate_usd }));
const before14d = JSON.stringify((await ok("GET", "/api/data")).items.map((i) => [i.id, i.folder]));
run = await job("/api/tags/retag", { apply: false });
rt = await ok("GET", "/api/tags/retag/estimate");
log("re-tag dry run", run.status, "→ would add", rt.preview.tags_to_add, "tags to", rt.preview.posts_affected, "posts; left to ask", rt.to_ask);
assert.equal(rt.to_ask, 0); assert.ok(rt.preview.tags_to_add > 0);
const appl = await ok("POST", "/api/tags/retag/apply"); log("re-tag apply (stored answers, free)", JSON.stringify({ added: appl.tags_added, posts: appl.posts_affected }));
assert.equal(JSON.stringify((await ok("GET", "/api/data")).items.map((i) => [i.id, i.folder])), before14d, "re-tag never changes folders");

// 14e. Unbookmark queue (update 4): requested while another job runs → 202 Queued, cancellable, runs right after
{
  const live = (await ok("GET", "/api/data")).items.filter((i) => i.source === "sync" && !i.unbookmarkQueued);
  const [qa, qb] = [live[0].id, live[1].id];
  const nB = (await mockState()).bookmarks;
  await control({ latencyMs: 25 }); // keep the accuracy test running long enough to queue behind it
  const ev = await call("POST", "/api/eval/run", { fresh: true }); assert.equal(ev.status, 202); // reused answers would finish too soon
  const q1 = await call("POST", `/api/items/${qa}/unbookmark`); const q2 = await call("POST", `/api/items/${qb}/unbookmark`);
  assert.equal(q1.status, 202); assert.equal(q1.body.queued, true); assert.equal(q2.body.position, 2);
  assert.equal((await ok("GET", "/api/data")).items.find((i) => i.id === qa).unbookmarkQueued, true);
  assert.equal((await call("DELETE", `/api/items/${qb}/unbookmark`)).status, 200);
  log("unbookmark queued behind the accuracy test:", JSON.stringify(q1.body), "· second one cancelled");
  await control({ latencyMs: 0 });
  for (let i = 0; i < 400; i++) { const a = await ok("GET", "/api/archive"); if (a.some((x) => x.id === qa)) break; await new Promise((s) => setTimeout(s, 250)); }
  assert.ok((await ok("GET", "/api/archive")).some((x) => x.id === qa), "queued unbookmark ran after the job");
  assert.equal((await mockState()).bookmarks, nB - 1);
  assert.ok(!(await ok("GET", "/api/archive")).some((x) => x.id === qb));
  log("queued unbookmark ran right after the accuracy test; cancelled one untouched");
}

// 15. Final: fresh cards for screenshots
await control({ addNew: { n: 8 } });
run = await job("/api/sync/refresh");
log("final refresh", JSON.stringify(run.stats));
st = await ok("GET", "/api/status");
log("status: to_sort", st.to_sort_count, "new", st.new_count, "month cost", st.month_cost_usd);

// 15b. update 5: real API credits (X balance from GET /2/usage/credits; OpenAI spend only with an admin key)
const ADMIN = "sk-admin-TESTSECRETopenaiadmin00000000009z8y";
let cr = await ok("GET", "/api/credits");
const crx = cr.providers.find((p) => p.provider === "x"), cro = cr.providers.find((p) => p.provider === "openai");
assert.equal(crx.source, "balance"); assert.equal(crx.balance_usd, 23.41); assert.equal(cro.source, "tracked"); assert.equal(cro.admin_key.set, false);
assert.ok(cr.providers.every((p) => typeof p.tracked_month_usd === "number"));
const bad = await call("PUT", "/api/credits/openai-admin-key", { value: "sk-proj-notanadminkey000000000000" }); assert.equal(bad.status, 400);
await ok("PUT", "/api/credits/openai-admin-key", { value: ADMIN });
cr = await ok("POST", "/api/credits/refresh");
const cro2 = cr.providers.find((p) => p.provider === "openai");
assert.equal(cro2.source, "spend"); assert.equal(cro2.provider_month_usd, 0.3475); assert.equal(cro2.admin_key.last4, "9z8y");
log("credits:", cr.providers.map((p) => `${p.name} ${p.source}${p.balance_usd != null ? " $" + p.balance_usd : p.provider_month_usd != null ? " spent $" + p.provider_month_usd : ""} · tracked $${p.tracked_month_usd}`).join(" | "));

// 16. Leak check: no key value anywhere except data/secrets.json
const vals = [...Object.values(KEYS), ADMIN].filter((v) => v.length > 12);
const hits = [];
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name !== "secrets.json" && !/\.(webp|jpg|png|mp4)$/.test(e.name)) { const b = fs.readFileSync(p); for (const v of vals) if (b.includes(v)) hits.push(p); } } };
walk(DATA);
for (const t of seen) for (const v of vals) if (t.includes(v)) hits.push("api response");
const dist = path.resolve("web/dist"); if (fs.existsSync(dist)) walk(dist);
log("leak check: files scanned under", DATA, "+ web/dist + all API responses →", hits.length ? hits : "no key found");
assert.equal(hits.length, 0);
console.log(`\nE2E OK in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
