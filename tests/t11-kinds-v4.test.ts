import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { setup, runJob, json, type T } from "./helpers.js";
import { PLAN_V4 } from "../server/src/labels/plan.js";
import { proposedTagQuestions, proposedFolders } from "../server/src/labels/taxonomyChange.js";

let t: T;
afterAll(async () => { await t?.close(); });

describe("taxonomy kinds-v4: merge, rename, kind tags, relabel", () => {
  it("summary and proposed questions", async () => {
    t = await setup({ connect: false });
    // the default plan on a fresh template is topics-v3 (its folders exist); apply it first, as the Pi did on 9 Oct
    expect((await json(t, "GET", "/api/taxonomy/change")).body.plan.id).toBe("topics-v3");
    await runJob(t, "POST", "/api/taxonomy/change/preview", {});
    const v3 = (await json(t, "GET", "/api/taxonomy/change")).body.change;
    expect((await json(t, "POST", `/api/taxonomy/change/${v3.id}/apply`)).status).toBe(200);
    expect((await json(t, "GET", "/api/taxonomy/change")).body.plan.id).toBe("kinds-v4");
    const s = (await json(t, "GET", "/api/taxonomy/change?plan=kinds-v4")).body.plan;
    expect(s.id).toBe("kinds-v4");
    expect(s.applicable).toBe(true);
    expect(s.relabel).toBe("all");
    expect(s.merge.map((m: any) => m.slug).sort()).toEqual(["animations-motion", "claude-code"]);
    expect(s.rename.find((r: any) => r.slug === "ai-agents").to).toBe("AI");
    expect(s.folders_after.map((f: any) => f.slug)).not.toContain("claude-code");
    expect(s.folders_after.map((f: any) => f.slug)).not.toContain("media-visual");
    expect(s.folders_after.map((f: any) => f.slug)).not.toContain("indie-tools-apps");
    expect(s.affected).toBeGreaterThan(600);
    const names = Object.fromEntries(proposedFolders(t.ctx, PLAN_V4).map((f) => [f.slug, f.name]));
    expect(names["ai-agents"]).toBe("AI");
    expect(names["ui-design-inspo"]).toBe("Design");
    const qs = proposedTagQuestions(t.ctx, PLAN_V4);
    const labels = qs.map((q) => q[1]);
    for (const l of ["Claude Code", "Motion", "Launch", "Tool", "AI", "Design", "Engineering"]) expect(labels).toContain(l);
    expect(labels).not.toContain("Claude");          // covered by Claude Code
    expect(labels).not.toContain("Animation");       // covered by Motion
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("preview re-files every post with the judge; apply merges, renames, tags, keeps hand-filed posts; rollback restores", async () => {
    // one hand-filed post that the relabel must not move
    const mine = (t.ctx.db.prepare("SELECT id, folder_slug FROM items WHERE folder_slug='flutter-dart' ORDER BY save_seq DESC LIMIT 1").get() as { id: string; folder_slug: string });
    t.ctx.db.prepare("UPDATE items SET label_source='user', state='confirmed' WHERE id=?").run(mine.id);
    const cc = (t.ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE folder_slug='claude-code' AND status!='archived'").get() as { n: number }).n;
    expect(cc).toBeGreaterThan(5);
    fs.writeFileSync(t.ctx.paths.guide, "# Old guide\n\nMisc is the only catch-all.\n");
    const run = await runJob(t, "POST", "/api/taxonomy/change/preview", { plan: "kinds-v4" });
    expect(["ok", "partial"]).toContain(run.status);
    expect(run.stats.posts).toBeGreaterThan(600);
    const ch = (await json(t, "GET", "/api/taxonomy/change?plan=kinds-v4")).body.change;
    expect(ch.plan).toBe("kinds-v4");
    expect(ch.proposals.length).toBe(run.stats.posts);
    const p = ch.proposals.find((x: any) => x.id === mine.id);
    expect(p.yours).toBe(true);
    expect(typeof p.sure).toBe("boolean");
    expect(ch.proposals.filter((x: any) => x.target == null).length).toBeLessThan(ch.proposals.length / 4);
    // the guide is installed for the preview
    expect(fs.readFileSync(t.ctx.paths.guide, "utf8")).toContain("Is it a joke or chatter, or something real?");
    const judgeCalls = (t.ctx.db.prepare("SELECT COUNT(*) n FROM api_calls WHERE run_id=? AND endpoint LIKE '%judge%'").get(run.id) as { n: number }).n;
    expect(judgeCalls).toBe(run.stats.posts);

    const v0 = t.ctx.settings.get("taxonomy_version");
    const ap = await json(t, "POST", `/api/taxonomy/change/${ch.id}/apply`);
    expect(ap.status).toBe(200);
    expect(ap.body.merged).toBeGreaterThanOrEqual(cc);
    expect(ap.body.folders_removed.sort()).toEqual(["animations-motion", "claude-code", "indie-tools-apps", "media-visual"]);
    expect(ap.body.folders_renamed).toContain("ai-agents");
    expect(ap.body.guide_installed).toBe(true);
    expect(t.ctx.settings.get("taxonomy_version")).toBe(v0 + 1);
    const folders = t.ctx.db.prepare("SELECT slug, name, active, tag_label FROM folders").all() as any[];
    expect(folders.find((f) => f.slug === "claude-code").active).toBe(0);
    expect(folders.find((f) => f.slug === "ai-agents")).toMatchObject({ name: "AI", tag_label: "AI", active: 1 });
    expect(t.ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE folder_slug IN ('claude-code','animations-motion','media-visual','indie-tools-apps') AND status!='archived'").get()).toEqual({ n: 0 });
    // former Claude Code posts: now AI, tagged Claude Code, label untouched
    const ccNow = t.ctx.db.prepare("SELECT folder_slug, tags_json, label_source FROM items WHERE orig_folder_slug='claude-code' AND status!='archived'").all() as any[];
    expect(ccNow.every((r) => r.folder_slug === "ai-agents" || r.label_source === "taxonomy")).toBe(true);
    expect(ccNow.filter((r) => JSON.parse(r.tags_json).includes("Claude Code")).length).toBe(ccNow.length);
    // the hand-filed post stayed where it was
    expect((t.ctx.db.prepare("SELECT folder_slug, label_source FROM items WHERE id=?").get(mine.id) as any)).toMatchObject({ folder_slug: "flutter-dart", label_source: "user" });
    // converted tags include the new ones; Jev's live questions ask them
    const conv = t.ctx.settings.get("converted_tags").map((c) => c.label);
    for (const l of ["Launch", "Tool", "Claude Code", "Motion"]) expect(conv).toContain(l);
    const data = (await json(t, "GET", "/api/data")).body;
    expect(data.folders.map((f: any) => f.slug)).not.toContain("claude-code");
    expect(data.folders.find((f: any) => f.slug === "ai-agents").name).toBe("AI");
    expect(data.tags).toContain("Claude Code");
    expect(data.tags).not.toContain("Claude");
    // the accuracy test grades against the new folders
    const ev = await runJob(t, "POST", "/api/eval/run", { limit: 10 });
    expect(ev.status).toBe("ok");
    const rep = JSON.parse(fs.readFileSync(path.join(t.ctx.paths.eval, t.ctx.settings.get("latest_eval")!.dir, "report.json"), "utf8"));
    expect(rep.slugs).not.toContain("claude-code");

    const rb = await json(t, "POST", `/api/taxonomy/change/${ch.id}/rollback`);
    expect(rb.status).toBe(200);
    expect(t.ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE folder_slug='claude-code' AND status!='archived'").get()).toEqual({ n: cc });
    expect((t.ctx.db.prepare("SELECT name, active, tag_label FROM folders WHERE slug='ai-agents'").get() as any)).toMatchObject({ name: "AI · agents", active: 1, tag_label: null });
    expect(t.ctx.settings.get("converted_tags").map((c) => c.label)).not.toContain("Launch");
    expect(fs.readFileSync(t.ctx.paths.guide, "utf8")).toContain("Misc is the only catch-all");
  });
});
