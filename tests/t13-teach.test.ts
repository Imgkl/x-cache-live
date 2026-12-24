import { afterAll, describe, expect, it } from "vitest";
import { setup, json, type T } from "./helpers.js";
import { pickTeachSet, type TeachItem } from "../server/src/labels/teach.js";

let t: T;
afterAll(async () => { await t?.close(); });

describe("teach set", () => {
  it("orders boundary by boundary when taking everything; round-robin when capped", () => {
    const mk = (id: string, a: string, b: string): TeachItem => ({ id, current: a, alt: b, reason: null, source: "unsure", pair: [a, b].sort().join("|") });
    const all = [mk("1", "x", "misc"), mk("2", "x", "misc"), mk("3", "x", "misc"), mk("4", "y", "z"), mk("5", "design", "web")];
    expect(pickTeachSet(all, 100).map((x) => x.id)).toEqual(["1", "2", "3", "5", "4"]);
    const capped = pickTeachSet(all, 3).map((x) => x.pair);
    expect(new Set(capped).size).toBe(3);
  });

  it("lists unsure posts, records a tap as your label, clears the mark, undo restores", async () => {
    t = await setup({ connect: false });
    const ids = (t.ctx.db.prepare("SELECT id, folder_slug FROM items WHERE folder_slug='flutter-dart' ORDER BY save_seq DESC LIMIT 4").all() as { id: string }[]).map((r) => r.id);
    for (const id of ids.slice(0, 3)) t.ctx.db.prepare("UPDATE items SET unsure=1, suggested_slug='misc' WHERE id=?").run(id);
    t.ctx.db.prepare("UPDATE items SET unsure=1, suggested_slug='web-frontend' WHERE id=?").run(ids[3]);
    const d = (await json(t, "GET", "/api/teach")).body;
    expect(d.total).toBe(4);
    expect(d.left).toBe(4);
    expect(d.items[0].pair).toBe("flutter-dart|misc");
    expect(d.pairs).toEqual({ "flutter-dart|misc": 3, "flutter-dart|web-frontend": 1 });
    expect(d.items[0].item.unsure).toBe(true);
    const a = await json(t, "POST", `/api/teach/${ids[0]}`, { slug: "misc" });
    expect(a.status).toBe(200);
    expect(a.body.action).toBe("accept");
    expect(a.body.item).toMatchObject({ folder: "misc", unsure: false, labelSource: "user" });
    const k = await json(t, "POST", `/api/teach/${ids[1]}`, { slug: "flutter-dart" });
    expect(k.body.action).toBe("keep");
    expect((t.ctx.db.prepare("SELECT state, label_source, unsure FROM items WHERE id=?").get(ids[1]) as any)).toMatchObject({ state: "confirmed", label_source: "user", unsure: 0 });
    const d2 = (await json(t, "GET", "/api/teach")).body;
    expect(d2.left).toBe(2);
    expect(d2.done).toBe(2);
    const u = await json(t, "POST", "/api/labels/undo", { batch: k.body.batch });
    expect(u.status).toBe(200);
    expect((await json(t, "GET", "/api/teach")).body.left).toBe(3);
    expect((await json(t, "POST", `/api/teach/nope`, { slug: "misc" })).status).toBe(404);
  });
});
