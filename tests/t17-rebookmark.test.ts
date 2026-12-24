import { describe, it, expect, afterEach } from "vitest";
import { setup, runJob, type T } from "./helpers.js";

let t: T;
afterEach(async () => { await t?.close(); });

const st = (t: T, id: string) => (t.ctx.db.prepare("SELECT status FROM items WHERE id=?").get(id) as any).status;
const top = (t: T, n: number) => (t.ctx.db.prepare("SELECT id FROM items WHERE status!='archived' ORDER BY save_seq DESC LIMIT ?").all(n) as any[]).map((r) => r.id);

describe("re-bookmarked posts come back", () => {
  it("refresh: an archived post saved again on X returns to the top, keeps its folder, no AI call, and new posts still land", async () => {
    t = await setup();
    const gone = t.mock.state.bookmarks[20];
    const folder = (t.ctx.db.prepare("SELECT folder_slug f FROM items WHERE id=?").get(gone) as any).f;
    t.ctx.db.prepare("UPDATE items SET status='archived', archived_at='2026-10-01T00:00:00Z' WHERE id=?").run(gone);
    // on X: re-bookmarked (moves to the top), then one fresh save above it
    t.mock.state.bookmarks = [gone, ...t.mock.state.bookmarks.filter((x) => x !== gone)];
    const [fresh] = t.mock.addNew(1);
    const decs = (t.ctx.db.prepare("SELECT COUNT(*) n FROM decisions").get() as any).n;
    const run = await runJob(t, "POST", "/api/sync/refresh");
    expect(run.status).toBe("ok");
    expect(run.stats.new).toBe(1);
    expect(run.stats.restored).toBe(1);
    expect(st(t, gone)).toBe("active");
    expect(top(t, 2)).toEqual([fresh, gone]);
    expect((t.ctx.db.prepare("SELECT folder_slug f FROM items WHERE id=?").get(gone) as any).f).toBe(folder);
    expect((t.ctx.db.prepare("SELECT COUNT(*) n FROM decisions").get() as any).n).toBe(decs + 1);
  });

  it("fetch all: picks up a re-bookmarked post a refresh can't reach", async () => {
    t = await setup();
    const gone = t.mock.state.bookmarks[30];
    t.ctx.db.prepare("UPDATE items SET status='removed_on_x', removed_detected_at='2026-10-01T00:00:00Z' WHERE id=?").run(gone);
    const run = await runJob(t, "POST", "/api/sync/fetch-all");
    expect(run.status).toBe("ok");
    expect(run.stats.restored).toBe(1);
    expect(run.stats.new).toBe(0);
    expect(st(t, gone)).toBe("active");
  });
});
