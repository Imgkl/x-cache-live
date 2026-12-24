import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { setup, json, type T } from "./helpers.js";
import { sortKeys } from "./golden.js";
import { SAMPLE_SIZE, sampleId } from "../mocks/sample.js";

const EXTRAS = ["state", "isNew", "ingestedAt", "removedOnX", "decision", "seq", "source", "suggested", "caption", "fullText", "labelSource", "unsure"];

describe("T1 importing a bundle", () => {
  let t: T;
  beforeAll(async () => { t = await setup({ connect: false, seedSetup: false }); });
  afterAll(async () => { await t.close(); });

  it("imports every post and 20 folders", () => {
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM items").get() as any).n).toBe(SAMPLE_SIZE);
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM folders").get() as any).n).toBe(20);
    expect((t.ctx.db.prepare("SELECT id FROM items ORDER BY save_seq DESC LIMIT 1").get() as any).id).toBe(sampleId(SAMPLE_SIZE));
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM items WHERE status='unavailable'").get() as any).n).toBe(3);
  });

  it("GET /api/data deep-equals bookmarks.json minus extras", async () => {
    const r = await json(t, "GET", "/api/data");
    expect(r.status).toBe(200);
    const want = JSON.parse(fs.readFileSync(path.join(t.cfg.seedDir!, "bookmarks.json"), "utf8"));
    const got = r.body;
    delete got.generatedAt; delete want.generatedAt;
    for (const it of got.items) for (const k of EXTRAS) delete it[k];
    // update 3: every folder carries its matching tag; three seed tags take the folder tag's name
    const RENAMED: Record<string, string> = { Typography: "Fonts", Palettes: "Colors" }; // Terminal / CLI → Dev tools only once that folder exists
    const ren = (t: string) => RENAMED[t] ?? t;
    expect(got.folders.find((f: any) => f.slug === "animations-motion").tag).toBe("Animation");
    expect(got.folders.find((f: any) => f.slug === "misc").tag).toBeNull();
    for (const f of got.folders) delete f.tag;
    // update 4: three folders get sharper descriptions on every install
    expect(got.folders.find((f: any) => f.slug === "media-visual").description).toMatch(/^Genuinely visual work/);
    for (const list of [got.folders, want.folders]) for (const f of list) if (["misc", "media-visual", "indie-tools-apps"].includes(f.slug)) delete f.description;
    for (const it of want.items) it.tags = it.tags.map(ren);
    // covers are the newest three per folder now, not the seed's picks
    for (const f of got.folders) { expect(f.covers.length).toBeLessThanOrEqual(3); delete f.covers; }
    for (const f of want.folders) delete f.covers;
    expect(JSON.stringify(sortKeys(got.folders))).toBe(JSON.stringify(sortKeys(want.folders)));
    for (const t0 of want.tags) expect(got.tags).toContain(ren(t0));
    // tag counts include each post's implied folder tag: Animation = the folder + posts tagged Animation elsewhere
    const anim = want.items.filter((i: any) => i.folder === "animations-motion" || i.tags.includes("Animation")).length;
    expect(got.tagCounts.Animation).toBe(anim);
    expect(got.tagCounts.Flutter).toBe(want.items.filter((i: any) => i.folder === "flutter-dart" || i.tags.includes("Flutter")).length);
    expect(got.tagCounts["Free resource"]).toBe(want.tagCounts["Free resource"]);
    expect(got.allCovers).toHaveLength(3);
    let diffs = 0;
    const byId = new Map(want.items.map((i: any) => [i.id, i]));
    for (const it of got.items) if (JSON.stringify(sortKeys(it)) !== JSON.stringify(sortKeys(byId.get(it.id)))) diffs++;
    expect(got.items.map((i: any) => i.id)).toEqual(want.items.map((i: any) => i.id));
    expect(diffs).toBe(0);
  });

  it("supports ETag / 304", async () => {
    const a = await t.app.request("http://127.0.0.1:8080/api/data", { headers: { Host: "127.0.0.1:8080" } });
    const tag = a.headers.get("etag")!;
    const b = await t.app.request("http://127.0.0.1:8080/api/data", { headers: { Host: "127.0.0.1:8080", "If-None-Match": tag } });
    expect(b.status).toBe(304);
  });

  it("is idempotent on restart and reports health", async () => {
    const h = await json(t, "GET", "/api/health");
    expect(h.body).toMatchObject({ ok: true, db: "ok" });
    const s = await json(t, "GET", "/api/status");
    expect(s.body.last_refresh_at).toBeNull();
    expect(s.body.keys.openai.set).toBe(true);
  });
});
