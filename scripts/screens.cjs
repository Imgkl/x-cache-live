// Playwright screenshots of the running app (mock data). node scripts/screens.cjs [outDir]
// Needs playwright (PLAYWRIGHT_PATH or /workspace/pwtools/node_modules/playwright).
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "/workspace/pwtools/node_modules/playwright");
const APP = process.env.APP || "http://127.0.0.1:8080";
const MOCK = process.env.MOCK || "http://127.0.0.1:9990";
const out = process.argv[2] || "screenshots";
const control = (b) => fetch(MOCK + "/__control", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shoot(p, name, full = false, clip) { await p.screenshot({ path: `${out}/${name}.png`, fullPage: full, ...(clip ? { clip } : {}) }); console.log("saved", name); }
const post = (path, body) => fetch(APP + path, { method: "POST", headers: { "X-XCache": "1", Origin: APP, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());
const waitIdle = async () => { for (let i = 0; i < 400; i++) { const s = await (await fetch(APP + "/api/status")).json(); if (!s.running_run) return; await sleep(500); } };
const PHASE = process.env.PHASE || "all"; // "old" = v1 shots, "new" = review labels / taxonomy / nav / tags

(async () => {
  const b = await chromium.launch();
  if (PHASE === "tags") { await tagShots(b); await b.close(); return; }
  if (PHASE === "restore") { await restoreShots(b); await b.close(); return; }
  if (PHASE === "taxonomy") { await taxonomyShots(b); await b.close(); return; }
  if (PHASE === "polish") { await polishShots(b); await b.close(); return; }
  if (PHASE !== "new") await oldShots(b);
  if (PHASE !== "old") await newShots(b);
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });

const VIEWS = [["desktop", { width: 1440, height: 900 }, false], ["mobile", { width: 390, height: 844 }, true]];
const ctxFor = (b, vp, mobile) => b.newContext({ viewport: vp, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, timezoneId: "Asia/Kolkata" });

const patch = (path, body) => fetch(APP + path, { method: "PATCH", headers: { "X-XCache": "1", Origin: APP, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());

/** Update 4: Misc + Indie tools / apps restored (banner, tiles, Activity with per-post Undo), disabled-button reasons,
 *  queued unbookmark, simplified Taxonomy change screen. Run against a data dir where the old change was applied. */
async function restoreShots(b) {
  const d = await (await fetch(APP + "/api/data")).json();
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    await p.goto(APP + "/", { waitUntil: "networkidle" }); await sleep(1800);
    await shoot(p, `50-home-restore-banner-${tag}`);
    for (const slug of ["misc", "indie-tools-apps"]) {
      await p.goto(APP + `/#f=${slug}`, { waitUntil: "networkidle" }); await sleep(1500);
      await shoot(p, `51-home-tile-${slug === "misc" ? "misc" : "indie"}-${tag}`);
    }
    await p.goto(APP + "/#activity/restore", { waitUntil: "networkidle" }); await sleep(1800);
    await shoot(p, `52-activity-restore-${tag}`);
    await p.getByTestId("restore-moves").scrollIntoViewIfNeeded(); await sleep(400);
    await shoot(p, `53-activity-restore-moves-${tag}`);
    await ctx.close();
  }
  // simplified Taxonomy change screen (a fresh preview with the new plan)
  await post("/api/taxonomy/change/preview"); await sleep(500); await waitIdle();
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    await p.goto(APP + "/#taxonomy", { waitUntil: "networkidle" }); await sleep(1600);
    await shoot(p, `54-taxonomy-simple-${tag}`);
    const g = p.getByTestId("tax-group-misc"); if (await g.count()) { await g.getByRole("button").first().click(); await sleep(600); await g.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -80)); await sleep(400); await shoot(p, `55-taxonomy-misc-open-${tag}`); }
    await ctx.close();
  }
  // a job runs: disabled buttons say why; an unbookmark waits in the queue
  const target = d.items.find((i) => i.source === "sync" && i.media?.length) || d.items.find((i) => i.source === "sync");
  await control({ latencyMs: 60 });
  await post("/api/eval/run"); await sleep(800);
  const q = await post(`/api/items/${target.id}/unbookmark`); console.log("queued", JSON.stringify(q));
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    await p.goto(APP + "/", { waitUntil: "networkidle" }); await sleep(1600);
    const chip = p.getByTestId("queued-chip").first(); if (await chip.count()) { await chip.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -160)); await sleep(500); }
    await shoot(p, `56-card-unbookmark-queued-${tag}`);
    await p.goto(APP + `/#open=${target.id}`, { waitUntil: "networkidle" }); await sleep(1400);
    const qd = p.getByTestId("queued-detail").first(); if (await qd.count()) { await qd.scrollIntoViewIfNeeded(); await sleep(400); }
    await shoot(p, `57-detail-unbookmark-queued-${tag}`);
    await p.goto(APP + "/#settings/classifier", { waitUntil: "networkidle" }); await sleep(1400);
    const rb = p.locator("[data-reason]").filter({ hasText: "Run accuracy test" }).first();
    if (await rb.count()) { await rb.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -200)); await rb.hover(); await sleep(900); }
    await shoot(p, `58-disabled-reason-settings-${tag}`);
    await p.getByRole("button", { name: "Sync menu" }).click(); await sleep(600);
    await shoot(p, `59-disabled-reason-sync-menu-${tag}`);
    await ctx.close();
  }
  await fetch(APP + `/api/items/${target.id}/unbookmark`, { method: "DELETE", headers: { "X-XCache": "1", Origin: APP } });
  await control({ latencyMs: 0 }); await waitIdle();
}

/** Update 4: the simplified Taxonomy change screen with a pending preview (topics-v3: Misc is a valid target). */
async function taxonomyShots(b) {
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    await p.goto(APP + "/#taxonomy", { waitUntil: "networkidle" }); await sleep(1600);
    await shoot(p, `60-taxonomy-preview-simple-${tag}`);
    const g = p.locator('[data-testid^="tax-group-"]').filter({ hasText: "Misc" }).first();
    if (await g.count()) { await g.getByRole("button").first().click(); await sleep(600); await g.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -80)); await sleep(400); await shoot(p, `61-taxonomy-group-open-${tag}`); }
    else { const g2 = p.locator('[data-testid^="tax-group-"]').first(); await g2.getByRole("button").first().click(); await sleep(600); await shoot(p, `61-taxonomy-group-open-${tag}`); }
    await p.getByTestId("tax-apply").click(); await sleep(700);
    await shoot(p, `62-taxonomy-apply-confirm-${tag}`);
    await ctx.close();
  }
}

/** Update 3: folder-matching tags. Animation filter across folders, detail tags, Settings › Folders toggles, Re-tag dialog. */
async function tagShots(b) {
  const OFF = process.env.OFF_TAG || "career-growth";
  const d = await (await fetch(APP + "/api/data")).json();
  const cross = d.items.find((i) => i.folder === "swiftui-ios" && i.tags.includes("Animation") && i.media?.length) || d.items.find((i) => i.folder !== "animations-motion" && i.tags.includes("Animation"));
  // one tag switched off so the toggles show both states (and the re-tag question set changes → a fresh estimate)
  await patch(`/api/folders/${OFF}/tag`, { enabled: false });
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    await p.goto(APP + "/#t=Animation", { waitUntil: "networkidle" }); await sleep(1600);
    await shoot(p, `40-home-animation-filter-${tag}`);
    await p.evaluate(() => window.scrollTo({ top: 700 })); await sleep(900);
    await shoot(p, `41-home-animation-filter-scrolled-${tag}`);
    // a SwiftUI folder post that is also tagged Animation
    await p.goto(APP + `/#f=swiftui-ios`, { waitUntil: "networkidle" }); await sleep(800);
    await p.evaluate(() => window.scrollTo({ top: 0 })); await p.reload({ waitUntil: "networkidle" }); await sleep(1300);
    await shoot(p, `42-home-swiftui-chips-${tag}`);
    if (cross) {
      await p.goto(APP + `/#t=Animation&open=${cross.id}`, { waitUntil: "networkidle" }); await sleep(1400);
      const tl = p.getByTestId("detail-tags").first(); if (await tl.count()) { await tl.scrollIntoViewIfNeeded(); await sleep(400); }
      await shoot(p, `43-detail-tags-${tag}`);
      await p.keyboard.press("Escape"); await sleep(300);
    }
    await p.goto(APP + "/#settings/folders", { waitUntil: "networkidle" }); await sleep(1600);
    const card = p.getByTestId("folder-tags-card"); await card.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -90)); await sleep(400);
    await shoot(p, `44-settings-folder-tags-${tag}`);
    await p.getByRole("button", { name: /Show all \d+ folders/ }).click().catch(() => {}); await sleep(400);
    await p.getByTestId(`folder-tag-${OFF}`).scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -200)); await sleep(400);
    await shoot(p, `45-settings-folder-tag-off-${tag}`);
    // tag field in the folder form
    await p.locator("li", { has: p.getByTestId("folder-tag-animations-motion") }).getByRole("button", { name: "Edit" }).click(); await sleep(500);
    await p.locator("label", { hasText: /^Tag/ }).first().scrollIntoViewIfNeeded().catch(() => {}); await sleep(300);
    await shoot(p, `46-settings-folder-edit-tag-${tag}`);
    await p.getByRole("button", { name: "Cancel" }).first().click();
    await card.scrollIntoViewIfNeeded();
    await p.getByRole("button", { name: "Re-tag library…" }).first().click(); await sleep(1300);
    await shoot(p, `47-retag-confirm-${tag}`);
    await p.keyboard.press("Escape"); await sleep(300);
    // the same action from the sync menu
    await p.goto(APP + "/#activity", { waitUntil: "networkidle" }); await sleep(900);
    await p.getByRole("button", { name: "Sync menu" }).click(); await sleep(500);
    await shoot(p, `48-sync-menu-retag-${tag}`);
    await ctx.close();
  }
  // run a preview and show the dialog with "would add" counts
  await post("/api/tags/retag", { apply: false }); await waitIdle();
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    await p.goto(APP + "/#activity", { waitUntil: "networkidle" }); await sleep(1100);
    await shoot(p, `49-activity-retag-${tag}`);
    await p.getByRole("button", { name: "Sync menu" }).click(); await sleep(400);
    await p.getByRole("button", { name: /Re-tag library/ }).click(); await sleep(1300);
    await shoot(p, `50-retag-preview-${tag}`);
    await ctx.close();
  }
  await patch(`/api/folders/${OFF}/tag`, { enabled: true });
}

/** Review labels, Taxonomy change review (preview pending), Settings accordion, nav on every page; then Apply → tags on home, eval links. */
async function newShots(b) {
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    await p.goto(APP + "/#labels", { waitUntil: "networkidle" }); await sleep(1300);
    await shoot(p, `20-review-labels-${tag}`);
    if (!mobile) { await p.keyboard.press("j"); await sleep(500); await shoot(p, `21-review-labels-focus-j-${tag}`); }
    await shoot(p, `22-review-labels-full-${tag}`, true);
    // Other folder… picker on the first card
    await p.locator("li[data-i] button", { hasText: "Other folder" }).first().click(); await sleep(500);
    await shoot(p, `23-review-labels-other-folder-${tag}`);
    await p.keyboard.press("Escape"); await p.mouse.click(5, 5);
    await p.goto(APP + "/#taxonomy", { waitUntil: "networkidle" }); await sleep(1300);
    await shoot(p, `24-taxonomy-review-${tag}`);
    await shoot(p, `25-taxonomy-review-full-${tag}`, true);
    await p.goto(APP + "/#settings", { waitUntil: "networkidle" }); await sleep(1300);
    await shoot(p, `26-settings-accordion-${tag}`);
    await shoot(p, `27-settings-accordion-full-${tag}`, true);
    await p.locator("a", { hasText: /^Folders$/ }).first().click(); await sleep(1200);
    await shoot(p, `28-settings-folders-jump-${tag}`);
    // shared nav + sync menu on Activity
    await p.goto(APP + "/#activity", { waitUntil: "networkidle" }); await sleep(900);
    await p.getByRole("button", { name: "Sync menu" }).click(); await sleep(500);
    await shoot(p, `29-activity-nav-menu-${tag}`);
    await ctx.close();
  }
  // Apply the reviewed change, then re-run the accuracy test
  const ch = await (await fetch(APP + "/api/taxonomy/change")).json();
  if (ch.change?.status === "preview") { const r = await post(`/api/taxonomy/change/${ch.change.id}/apply`); console.log("applied", r.moved, r.to_sort, "v" + r.taxonomy_version); }
  await post("/api/eval/run", {}); await waitIdle();
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    await p.goto(APP + "/#eval", { waitUntil: "networkidle" }); await sleep(1300);
    await shoot(p, `30-eval-next-steps-${tag}`);
    await p.goto(APP + "/#taxonomy", { waitUntil: "networkidle" }); await sleep(1200);
    await shoot(p, `31-taxonomy-applied-${tag}`);
    await p.goto(APP + "/", { waitUntil: "networkidle" }); await sleep(1600);
    await shoot(p, `32-home-tag-chips-${tag}`);
    // first folder tile selected ("All"): zoomed crops of the band and of the sticky chip row
    await shoot(p, `33-home-all-tile-zoom-${tag}`, false, { x: 0, y: 56, width: mobile ? 390 : 520, height: mobile ? 190 : 210 });
    await p.locator('[data-slug="__all"] button').first().click().catch(() => {});
    const last = p.locator("[data-slug]").last(); await last.scrollIntoViewIfNeeded().catch(() => {}); await last.locator("button").first().click().catch(() => {}); await sleep(900);
    await p.evaluate(() => { const r = document.querySelector('[data-slug="__all"]')?.parentElement; if (r) r.scrollLeft = r.scrollWidth; }); await sleep(500);
    await shoot(p, `34-home-last-tile-zoom-${tag}`, false, { x: mobile ? 0 : 920, y: 56, width: mobile ? 390 : 520, height: mobile ? 190 : 210 });
    await p.evaluate(() => window.scrollTo({ top: 1400 })); await sleep(900);
    await shoot(p, `35-home-sticky-chips-${tag}`, false, { x: 0, y: 0, width: mobile ? 390 : 720, height: 130 });
    // detail view with the converted tag
    await p.goto(APP + "/#t=Open%20source", { waitUntil: "networkidle" }); await sleep(1300);
    await shoot(p, `36-home-tag-filter-${tag}`);
    await p.locator("article").first().click(); await sleep(1100);
    const filed = p.getByText("Filed under").first(); if (await filed.count()) { await filed.scrollIntoViewIfNeeded(); await sleep(400); }
    await shoot(p, `37-detail-tags-${tag}`);
    await ctx.close();
  }
}

async function oldShots(b) {
  for (const [tag, vp, mobile] of [["desktop", { width: 1440, height: 900 }, false], ["mobile", { width: 390, height: 844 }, true]]) {
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, timezoneId: "Asia/Kolkata" });
    const p = await ctx.newPage();
    // 1. home with new cards
    await p.goto(APP + "/", { waitUntil: "networkidle" }); await sleep(1500);
    await shoot(p, `01-home-new-cards-${tag}`);
    // 2. Refresh in progress (slow mock), cards animating in
    await control({ latencyMs: 700 }); await control({ addNew: { n: 4 } });
    const refresh = p.locator('button[title^="Refresh"]').first();
    if (await refresh.isVisible()) await refresh.click();
    else await p.evaluate(() => fetch("/api/sync/refresh", { method: "POST", headers: { "X-XCache": "1" } }));
    await sleep(2200);
    await shoot(p, `02-refresh-running-${tag}`);
    await control({ latencyMs: 0 });
    for (let i = 0; i < 60; i++) { const s = await (await fetch(APP + "/api/status")).json(); if (!s.running_run) break; await sleep(500); }
    if (!mobile) await p.mouse.move(700, 600);
    await sleep(600);
    await shoot(p, `03-refresh-done-${tag}`);
    // 3. To sort tray
    await p.locator("button", { hasText: /To sort/ }).first().click(); await sleep(900);
    await shoot(p, `04-to-sort-tray-${tag}`);
    await p.keyboard.press("Escape"); await sleep(400);
    if (await p.locator('[role="dialog"], aside').filter({ hasText: "To sort" }).first().isVisible().catch(() => false)) { await p.goto(APP + "/", { waitUntil: "networkidle" }); await sleep(1000); }
    // 4. Detail view with Why here + unbookmark confirm
    const card = p.locator("article").filter({ has: p.locator('span:text-is("New")') }).first();
    await card.click(); await sleep(1000);
    const why = p.getByText("Why here?").first();
    if (await why.count()) { await why.scrollIntoViewIfNeeded(); await why.click(); await sleep(900); }
    await shoot(p, `05-detail-why-${tag}`);
    const ub = p.getByRole("button", { name: /Unbookmark on X/ }).first();
    await ub.scrollIntoViewIfNeeded(); await ub.click(); await sleep(600);
    await shoot(p, `06-detail-unbookmark-confirm-${tag}`);
    // 5. Settings (keys show only ••••last4)
    await p.goto(APP + "/#settings", { waitUntil: "networkidle" }); await sleep(1200);
    await shoot(p, `07-settings-${tag}`);
    await shoot(p, `08-settings-full-${tag}`, true);
    // 6. Activity
    await p.goto(APP + "/#activity", { waitUntil: "networkidle" }); await sleep(1000);
    await p.locator("button[aria-expanded]").filter({ hasText: "Refresh" }).first().click(); await sleep(1000);
    await shoot(p, `09-activity-${tag}`);
    await p.goto(APP + "/#activity", { waitUntil: "networkidle" }); await sleep(800);
    const dr = p.locator("button[aria-expanded]").filter({ hasText: "Dry run" }).first();
    await dr.click(); await sleep(1000);
    await p.evaluate(() => { const el = document.querySelector('button[aria-expanded="true"]'); if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 80 }); }); await sleep(400);
    await shoot(p, `10-activity-dry-run-${tag}`);
    // 7. Eval report
    await p.goto(APP + "/#eval", { waitUntil: "networkidle" }); await sleep(1200);
    await shoot(p, `11-eval-report-${tag}`);
    await shoot(p, `12-eval-report-full-${tag}`, true);
    await ctx.close();
  }
}

/** Update 5: every page at desktop 1440 and mobile 390, viewport + full page. PREFIX=before|after. */
async function polishShots(b) {
  const pre = process.env.PREFIX || "after";
  const d = await (await fetch(APP + "/api/data")).json();
  const item = d.items.find((i) => i.source === "sync" && i.media?.length) || d.items[0];
  const pages = [["home", "/"], ["activity", "/#activity"], ["settings", "/#settings"], ["labels", "/#labels"], ["taxonomy", "/#taxonomy"], ["eval", "/#eval"]];
  for (const [tag, vp, mobile] of VIEWS) {
    const ctx = await ctxFor(b, vp, mobile);
    const p = await ctx.newPage();
    for (const [name, url] of pages) {
      await p.goto(APP + url, { waitUntil: "networkidle" }); await sleep(1500);
      await shoot(p, `${pre}-${name}-${tag}`);
      if (name !== "home") await shoot(p, `${pre}-${name}-full-${tag}`, true);
    }
    // an expanded run on Activity
    await p.goto(APP + "/#activity", { waitUntil: "networkidle" }); await sleep(1000);
    const run = p.locator("button[aria-expanded]").filter({ hasText: /Refresh/ }).first();
    if (await run.count()) { await run.click(); await sleep(1000); await run.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -90)); await sleep(300); await shoot(p, `${pre}-activity-run-${tag}`); }
    // credits card (update 5)
    const cr = p.getByTestId("credits-card");
    if (await cr.count()) { await cr.scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -90)); await sleep(500); await shoot(p, `${pre}-activity-credits-${tag}`); }
    // To sort tray
    await p.goto(APP + "/", { waitUntil: "networkidle" }); await sleep(1300);
    const ts = p.locator("button", { hasText: /To sort/ }).first();
    if (await ts.count()) { await ts.click(); await sleep(1000); await shoot(p, `${pre}-tosort-${tag}`); await p.keyboard.press("Escape"); await sleep(300); }
    // detail
    await p.goto(APP + `/#open=${item.id}`, { waitUntil: "networkidle" }); await sleep(1500);
    await shoot(p, `${pre}-detail-${tag}`);
    await ctx.close();
  }
}
