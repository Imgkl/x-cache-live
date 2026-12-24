/** Update 3: folder-matching tags. */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { setup, json, runJob, type T } from "./helpers.js";
import { SAMPLE_SIZE } from "../mocks/sample.js";
import { backfillMovedTags, folderTags, normalizeTags, tagQuestions, upgradeTags } from "../server/src/tags/folderTags.js";
import { effectiveTags, folderTagMap, matchesTags, shownTags, visibleTagChips } from "../web/src/lib/tags.js";
import { estimateJevTokens, jevRequest, jevTags } from "../server/src/classify/jev.js";
import { loadTaxonomy } from "../server/src/taxonomy.js";
import { retagEstimate } from "../server/src/tags/retag.js";
import { PRICES } from "../server/src/classify/cost.js";

let t: T;
afterEach(async () => { await t?.close(); });

const item = (t: T, id: string) => t.ctx.db.prepare("SELECT * FROM items WHERE id=?").get(id) as any;
const tagsOf = (t: T, id: string) => JSON.parse(item(t, id).tags_json) as string[];
const rows = (t: T, sql: string, ...a: unknown[]) => t.ctx.db.prepare(sql).all(...a) as any[];
const jevCalls = (t: T) => t.mock.state.calls.filter((c) => c.route === "typesafe.systemone");

describe("folder tags derived from the taxonomy", () => {
  it("every topic folder has a short tag; Jev asks them; new folders get one; off / rename; seed tags renamed", async () => {
    t = await setup({ connect: false });
    let r = (await json(t, "GET", "/api/tags")).body;
    const by = Object.fromEntries(r.folder_tags.map((x: any) => [x.slug, x.label]));
    expect(by).toMatchObject({ "animations-motion": "Animation", "swiftui-ios": "SwiftUI", "flutter-dart": "Flutter", "open-source": "Open source", "dev-tips": "Dev tips", "indie-tools-apps": "Indie tool", "fonts-type": "Fonts" });
    expect(by.misc).toBeUndefined();
    expect(r.folder_tags.length).toBe(19);
    const keys = r.questions.map((q: any) => q.key);
    expect(keys).toContain("ft_animations_motion");
    expect(keys).toContain("tag_free_resource");
    expect(keys).not.toContain("tag_animation"); // covered by the Animation folder tag (not asked twice)
    expect(keys).not.toContain("tag_typography");
    expect(new Set(r.questions.map((q: any) => q.label)).size).toBe(r.questions.length);
    // imported tags that mean the same as a folder tag took its name at start-up
    const was = JSON.parse(fs.readFileSync(path.join(t.cfg.seedDir!, "bookmarks.json"), "utf8")).tagCounts;
    expect(rows(t, "SELECT id FROM items WHERE tags_json LIKE '%\"Typography\"%'").length).toBe(0);
    expect(rows(t, "SELECT id FROM items WHERE tags_json LIKE '%\"Fonts\"%'").length).toBe(was.Typography);
    expect(rows(t, "SELECT id FROM items WHERE tags_json LIKE '%\"Terminal / CLI\"%'").length).toBe(was["Terminal / CLI"]); // no Dev tools / CLI folder yet

    // a new folder gets its tag automatically
    expect((await json(t, "POST", "/api/folders", { name: "Game dev / Unity", description: "Game development, Unity, Godot" })).status).toBe(200);
    r = (await json(t, "GET", "/api/tags")).body;
    const gd = r.folder_tags.find((x: any) => x.label === "Game dev");
    expect(gd).toBeTruthy();
    expect(r.questions.some((q: any) => q.label === "Game dev" && q.kind === "topic")).toBe(true);

    // switch one off: not asked, not implied
    expect((await json(t, "PATCH", "/api/folders/flutter-dart/tag", { enabled: false })).status).toBe(200);
    expect(tagQuestions(t.ctx).map((q) => q[0])).not.toContain("ft_flutter_dart");
    let d = (await json(t, "GET", "/api/data")).body;
    expect(d.folders.find((f: any) => f.slug === "flutter-dart").tag).toBeNull();
    await json(t, "PATCH", "/api/folders/flutter-dart/tag", { enabled: true });

    // rename: every post keeps it under the new name; reset brings the default back; the taxonomy version doesn't move
    const v0 = t.ctx.settings.get("taxonomy_version");
    const animTagged = rows(t, "SELECT id FROM items WHERE tags_json LIKE '%\"Animation\"%'").map((x) => x.id);
    expect(animTagged.length).toBeGreaterThan(20);
    expect((await json(t, "PATCH", "/api/folders/animations-motion/tag", { label: "Motion" })).body).toMatchObject({ label: "Motion", custom: true, derived: "Animation" });
    expect(tagsOf(t, animTagged[0])).toContain("Motion");
    expect(tagsOf(t, animTagged[0])).not.toContain("Animation");
    expect((await json(t, "PATCH", "/api/folders/animations-motion/tag", { label: "SwiftUI" })).status).toBe(400); // clashes
    await json(t, "PATCH", "/api/folders/animations-motion/tag", { label: null });
    expect(tagsOf(t, animTagged[0])).toContain("Animation");
    expect(t.ctx.settings.get("taxonomy_version")).toBe(v0);
    d = (await json(t, "GET", "/api/data")).body;
    expect(d.folders.find((f: any) => f.slug === "animations-motion").tag).toBe("Animation");
  }, 120000);

  it("after the Taxonomy change: tags follow the new folder list; Terminal / CLI → Dev tools; converted tags stay", async () => {
    t = await setup();
    const cliIds = rows(t, "SELECT id FROM items WHERE tags_json LIKE '%\"Terminal / CLI\"%'").map((x) => x.id);
    await runJob(t, "POST", "/api/taxonomy/change/preview");
    const ch = (await json(t, "GET", "/api/taxonomy/change")).body.change;
    expect((await json(t, "POST", `/api/taxonomy/change/${ch.id}/apply`)).status).toBe(200);
    const ft = folderTags(t.ctx);
    const slugs = ft.map((x) => x.slug);
    expect(slugs).toContain("dev-tools-cli");
    expect(slugs).not.toContain("open-source");
    expect(ft.find((x) => x.slug === "dev-tools-cli")!.label).toBe("Dev tools");
    const q = tagQuestions(t.ctx);
    const labels = q.map((x) => x[1]);
    for (const l of ["Open source", "Dev tips", "Indie tool", "Dev tools", "Animation"]) expect(labels.filter((x) => x === l).length).toBe(1);
    expect(q.find((x) => x[1] === "Open source")![0]).toBe("tag_open_source");
    for (const id of cliIds) { expect(tagsOf(t, id)).toContain("Dev tools"); expect(tagsOf(t, id)).not.toContain("Terminal / CLI"); }
    // rollback puts the seed tags back exactly
    expect((await json(t, "POST", `/api/taxonomy/change/${ch.id}/rollback`)).status).toBe(200);
    for (const id of cliIds) expect(tagsOf(t, id)).toContain("Terminal / CLI");
  }, 300000);
});

describe("classifying new posts", () => {
  it("Jev is asked a yes/no per folder tag in the same request; threshold applies; own folder's tag isn't stored", async () => {
    t = await setup();
    const tpl = [...t.mock.seed.byId.values()].find((s) => s.folder === "flutter-dart" && t.mock.seed.raw.get(s.id).__typename === "Tweet")!.id;
    const [a] = t.mock.addNew(1, { templates: [tpl] });
    const conf = { luna: { slug: "flutter-dart", p: 0.97 }, jev: { pass1: "flutter-dart", pass2: "flutter-dart", p: 0.95 }, gemini: "flutter-dart" };
    t.mock.state.overrides.set(a, { ...conf, tags: { ft_animations_motion: 0.65, ft_open_source: 0.9, ft_swiftui_ios: 0.55, ft_flutter_dart: 0.99 } });
    const before = jevCalls(t).length;
    await runJob(t, "POST", "/api/sync/refresh");
    const calls = jevCalls(t).slice(before);
    expect(calls.length).toBe(1); // one request per post
    expect(calls[0].body.questions).toEqual(expect.arrayContaining(["folder_pass1", "folder_pass2", "ft_animations_motion", "ft_swiftui_ios", "tag_free_resource"]));
    expect(item(t, a).folder_slug).toBe("flutter-dart");
    expect(tagsOf(t, a)).toEqual(expect.arrayContaining(["Animation", "Open source"]));
    expect(tagsOf(t, a)).not.toContain("SwiftUI");
    expect(tagsOf(t, a)).not.toContain("Flutter"); // implied by its folder
    const d = (await json(t, "GET", "/api/data")).body;
    const map = folderTagMap(d.folders);
    expect(effectiveTags(d.items.find((i: any) => i.id === a), map)).toEqual(expect.arrayContaining(["Flutter", "Animation"]));

    // stricter threshold
    expect((await json(t, "PUT", "/api/settings", { tag_min_p: 0.7 })).body.tag_min_p).toBe(0.7);
    const [b] = t.mock.addNew(1, { templates: [tpl] });
    t.mock.state.overrides.set(b, { ...conf, tags: { ft_animations_motion: 0.65, ft_open_source: 0.9 } });
    await runJob(t, "POST", "/api/sync/refresh");
    expect(tagsOf(t, b)).toContain("Open source");
    expect(tagsOf(t, b)).not.toContain("Animation");
  }, 180000);

  it("the added request size is measured (tokens per request, cost per 1,000 posts)", async () => {
    t = await setup({ connect: false });
    const tax = loadTaxonomy(t.ctx.db, t.ctx.settings.get("taxonomy_version"));
    const items = rows(t, "SELECT id, text_block, caption FROM items WHERE source='seed' AND status='active'");
    let old = 0, now = 0;
    for (const i of items) {
      old += estimateJevTokens(jevRequest(tax, i.id, i.text_block, i.caption, jevTags()).body);
      now += estimateJevTokens(jevRequest(tax, i.id, i.text_block, i.caption, tagQuestions(t.ctx)).body);
    }
    const delta = (now - old) / items.length;
    const per1000 = delta * 1000 * PRICES.typesafe.in;
    const est = retagEstimate(t.ctx);
    fs.mkdirSync("tests/.out", { recursive: true });
    fs.writeFileSync("tests/.out/tag-cost.json", JSON.stringify({ posts: items.length, avg_tokens_update2: Math.round(old / items.length), avg_tokens_update3: Math.round(now / items.length), delta_tokens: Math.round(delta), usd_per_1000_posts: per1000, retag: { posts: est.posts, tokens_per_post: est.tokens_per_post, usd: est.estimate_usd, questions: est.questions } }, null, 2));
    expect(delta).toBeGreaterThan(0);
    expect(per1000).toBeLessThan(0.1);
    expect(est.posts).toBe(SAMPLE_SIZE);
    expect(est.estimate_usd).toBeGreaterThan(0);
  }, 60000);
});

describe("moved posts keep the old folder's tag", () => {
  it("Review labels accept adds it; undo takes it off", async () => {
    t = await setup({ connect: false });
    await runJob(t, "POST", "/api/eval/run", {});
    const l = (await json(t, "GET", "/api/labels")).body;
    const c = l.items.find((x: any) => !["misc"].includes(x.current) && x.suggested !== "to-sort");
    const oldLabel = folderTags(t.ctx).find((x) => x.slug === c.current)!.label;
    const had = tagsOf(t, c.id).includes(oldLabel);
    await json(t, "POST", `/api/labels/${c.id}`, { action: "accept" });
    expect(item(t, c.id).folder_slug).toBe(c.suggested);
    expect(tagsOf(t, c.id)).toContain(oldLabel);
    await json(t, "POST", "/api/labels/undo", {});
    expect(item(t, c.id).folder_slug).toBe(c.current);
    expect(tagsOf(t, c.id).includes(oldLabel)).toBe(had);
  }, 300000);

  it("backfill on upgrade covers moves made before this update (Review labels, Taxonomy change, moved seed posts); idempotent", async () => {
    t = await setup({ connect: false });
    // simulate update-2 history: a SwiftUI .glassEffect post moved Animations → SwiftUI by Review labels, another moved by hand, one moved back
    const [p1, p2, p3] = rows(t, "SELECT id FROM items WHERE folder_slug='animations-motion' AND tags_json NOT LIKE '%\"Animation\"%' LIMIT 3").map((x) => x.id);
    const db = t.ctx.db;
    db.prepare("UPDATE items SET folder_slug='swiftui-ios', state='confirmed', label_source='user' WHERE id=?").run(p1);
    db.prepare("INSERT INTO label_reviews (batch, item_id, action, from_slug, to_slug, prev_state, eval_dir, created_at) VALUES (?,?,?,?,?,?,?,?)").run("b1", p1, "accept", "animations-motion", "swiftui-ios", "filed", "x", new Date().toISOString());
    db.prepare("UPDATE items SET folder_slug='flutter-dart', state='confirmed' WHERE id=?").run(p2);
    db.prepare("INSERT INTO label_reviews (batch, item_id, action, from_slug, to_slug, prev_state, eval_dir, created_at) VALUES (?,?,?,?,?,?,?,?)").run("b2", p3, "accept", "animations-motion", "swiftui-ios", "filed", "x", new Date().toISOString());
    t.ctx.settings.set("tags_upgrade", 0);
    const r = upgradeTags(t.ctx)!;
    expect(r.moved).toBe(2);
    expect(tagsOf(t, p1)).toContain("Animation");
    expect(tagsOf(t, p2)).toContain("Animation");
    expect(tagsOf(t, p3)).not.toContain("Animation"); // still in Animations
    expect((db.prepare("SELECT added_tag FROM label_reviews WHERE item_id=?").get(p1) as any).added_tag).toBe("Animation");
    expect(upgradeTags(t.ctx)).toBeNull();
    expect(backfillMovedTags(t.ctx)).toBe(0);
    expect(normalizeTags(t.ctx)).toBe(0);
    // the Animation filter now shows posts from several folders
    const d = (await json(t, "GET", "/api/data")).body;
    const map = folderTagMap(d.folders);
    const anim = d.items.filter((i: any) => matchesTags(i, ["Animation"], map));
    expect(new Set(anim.map((i: any) => i.folder)).size).toBeGreaterThan(3);
    expect(anim.length).toBe(d.tagCounts.Animation);
    expect(anim.map((i: any) => i.id)).toEqual(expect.arrayContaining([p1, p2]));
  }, 120000);
});

describe("Re-tag library", () => {
  it("estimate → dry run (no writes) → apply reuses answers (no new calls) → resume after failures; folders never change", async () => {
    t = await setup();
    const snapFolders = JSON.stringify(rows(t, "SELECT id, folder_slug, state, label_source FROM items ORDER BY id"));
    const snapTags = JSON.stringify(rows(t, "SELECT id, tags_json FROM items ORDER BY id"));
    let est = (await json(t, "GET", "/api/tags/retag/estimate")).body;
    expect(est).toMatchObject({ posts: SAMPLE_SIZE, answered: 0, to_ask: SAMPLE_SIZE });
    expect(est.estimate_usd).toBeGreaterThan(0.01);
    expect(est.estimate_usd).toBeLessThan(0.1);
    expect(est.preview.answered).toBe(0);

    // a few posts fail: the rest are kept, the run is partial
    t.mock.state.faults["typesafe.systemone"] = [{ status: 400, times: 5 }];
    let before = jevCalls(t).length;
    let run = await runJob(t, "POST", "/api/tags/retag", { apply: false });
    expect(run.status).toBe("partial");
    expect(run.stats).toMatchObject({ posts: SAMPLE_SIZE, asked: SAMPLE_SIZE - 5, errors: 5, dry: true, applied: false });
    expect(JSON.stringify(rows(t, "SELECT id, tags_json FROM items ORDER BY id"))).toBe(snapTags); // dry run writes no tags
    est = (await json(t, "GET", "/api/tags/retag/estimate")).body;
    expect(est).toMatchObject({ answered: SAMPLE_SIZE - 5, to_ask: 5 });
    expect(est.preview.tags_to_add).toBeGreaterThan(0);
    expect(est.preview.posts_affected).toBeGreaterThan(0);
    const all = jevCalls(t).slice(before);
    expect(all.every((c) => !c.body.questions.includes("folder_pass1"))).toBe(true); // tag questions only
    expect(all.some((c) => c.body.questions.includes("ft_animations_motion"))).toBe(true);

    // resume: only the 5 missing posts are asked, then applied
    before = jevCalls(t).length;
    run = await runJob(t, "POST", "/api/tags/retag", { apply: true });
    expect(run.status).toBe("ok");
    expect(jevCalls(t).length - before).toBe(5);
    expect(run.stats).toMatchObject({ asked: 5, reused: SAMPLE_SIZE - 5, applied: true });
    const added = run.stats.tags_to_add;
    expect(added).toBeGreaterThan(0);
    // folders and states untouched; only tags grew
    expect(JSON.stringify(rows(t, "SELECT id, folder_slug, state, label_source FROM items ORDER BY id"))).toBe(snapFolders);
    const prev = new Map(JSON.parse(snapTags).map((r: any) => [r.id, JSON.parse(r.tags_json)]));
    let grew = 0;
    for (const r of rows(t, "SELECT id, folder_slug, tags_json FROM items")) {
      const now = JSON.parse(r.tags_json) as string[], was = prev.get(r.id) as string[];
      for (const x of was) expect(now).toContain(x);
      grew += now.length - was.length;
      const own = folderTags(t.ctx).find((f) => f.slug === r.folder_slug)?.label;
      if (own && !was.includes(own)) expect(now).not.toContain(own); // own folder's tag stays implied
    }
    expect(grew).toBe(added);
    // nothing left to ask or add; a third run costs nothing
    est = (await json(t, "GET", "/api/tags/retag/estimate")).body;
    expect(est).toMatchObject({ to_ask: 0, estimate_usd: 0 });
    expect(est.preview.tags_to_add).toBe(0);
    before = jevCalls(t).length;
    run = await runJob(t, "POST", "/api/tags/retag", { apply: true });
    expect(jevCalls(t).length).toBe(before);
    // changing the question set (a tag switched off) asks again
    await json(t, "PATCH", "/api/folders/career-growth/tag", { enabled: false });
    expect((await json(t, "GET", "/api/tags/retag/estimate")).body.to_ask).toBe(SAMPLE_SIZE);
  }, 300000);

  it("a dry run can be applied later for free", async () => {
    t = await setup();
    await runJob(t, "POST", "/api/tags/retag", { apply: false });
    const p = (await json(t, "GET", "/api/tags/retag/estimate")).body.preview;
    const before = jevCalls(t).length;
    const r = await json(t, "POST", "/api/tags/retag/apply");
    expect(r.body).toMatchObject({ tags_added: p.tags_to_add, posts_affected: p.posts_affected });
    expect(jevCalls(t).length).toBe(before);
    expect((await json(t, "GET", "/api/tags/retag/estimate")).body.preview.tags_to_add).toBe(0);
  }, 300000);
});

describe("filter semantics (web/src/lib/tags.ts)", () => {
  const map = folderTagMap([{ slug: "animations-motion", tag: "Animation" }, { slug: "swiftui-ios", tag: "SwiftUI" }, { slug: "flutter-dart", tag: "Flutter" }, { slug: "misc", tag: null }]);
  const glass = { folder: "swiftui-ios", tags: ["Animation"] };
  const wolt = { folder: "flutter-dart", tags: ["Animation", "Open source"] };
  const loader = { folder: "animations-motion", tags: [] as string[] };
  const plain = { folder: "swiftui-ios", tags: [] as string[] };
  const waiting = { folder: "to-sort", tags: [] as string[], state: "to_sort" };
  it("Animation = the folder + posts tagged Animation elsewhere", () => {
    expect([glass, wolt, loader, plain, waiting].filter((i) => matchesTags(i, ["Animation"], map))).toEqual([glass, wolt, loader]);
    expect(matchesTags(plain, [], map)).toBe(true);
    expect(effectiveTags(loader, map)).toEqual(["Animation"]);
    expect(effectiveTags(waiting, map)).toEqual([]);
  });
  it("own tag not shown twice; the selected folder's chip is hidden", () => {
    expect(shownTags({ folder: "animations-motion", tags: ["Animation", "Free resource"] }, map)).toEqual(["Free resource"]);
    expect(shownTags(glass, map)).toEqual(["Animation"]);
    expect(visibleTagChips(["Animation", "SwiftUI", "Open source"], ["swiftui-ios"], map)).toEqual(["Animation", "Open source"]);
    expect(visibleTagChips(["Animation", "SwiftUI"], [], map)).toEqual(["Animation", "SwiftUI"]);
    expect(visibleTagChips(["Animation", "SwiftUI"], ["swiftui-ios"], map, ["SwiftUI"])).toEqual(["Animation", "SwiftUI"]);
  });
});
