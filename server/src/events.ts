/** In-process event bus for Server-Sent Events (GET /api/events). */
export type BusEvent = { type: string; data: unknown };
type Listener = (e: BusEvent) => void;

export class Bus {
  private ls = new Set<Listener>();
  on(l: Listener) { this.ls.add(l); return () => this.ls.delete(l); }
  emit(type: string, data: unknown) { for (const l of [...this.ls]) { try { l({ type, data }); } catch { /* ignore */ } } }
  get size() { return this.ls.size; }
}
