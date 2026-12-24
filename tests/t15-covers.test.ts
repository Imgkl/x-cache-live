import { afterAll, describe, expect, it } from "vitest";
import { setup, json, type T } from "./helpers.js";

let t: T;
afterAll(async () => { await t?.close(); });

describe("folder covers follow the folder", () => {
  it("a cover whose post leaves the folder is replaced by a post still in it", async () => {
    t = await setup({ connect: false });
    const before = (await json(t, "GET", "/api/data")).body.folders.find((f: any) => f.slug === "flutter-dart");
    expect(before.covers.length).toBeGreaterThan(0);
    const cover = before.covers[0];
    const owner = (t.ctx.db.prepare("SELECT id FROM items WHERE folder_slug='flutter-dart' AND data_json LIKE ?").get(`%${cover}%`) as { id: string });
    expect(owner).toBeTruthy();
    expect((await json(t, "POST", `/api/items/${owner.id}/move`, { slug: "misc" })).status).toBe(200);
    const after = (await json(t, "GET", "/api/data")).body.folders.find((f: any) => f.slug === "flutter-dart");
    expect(after.covers).not.toContain(cover);
    expect(after.covers.length).toBe(before.covers.length);
    for (const c of before.covers.slice(1)) if (c !== cover) expect(after.covers).toContain(c);
  });
  it("covers are the folder's newest posts", async () => {
    const f = (await json(t, "GET", "/api/data")).body.folders.find((f: any) => f.slug === "flutter-dart");
    const newest = t.ctx.db.prepare("SELECT data_json FROM items WHERE folder_slug='flutter-dart' AND status!='archived' AND state!='to_sort' ORDER BY save_seq DESC").all() as { data_json: string }[];
    const firstWithPic = newest.find((r) => r.data_json.includes(f.covers[0]))!;
    expect(newest.indexOf(firstWithPic)).toBeLessThan(3);
  });
});
