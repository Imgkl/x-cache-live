/** Static report.html for data/eval/<ts>/ (same white, hairline look as the app). */
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const pct = (x: number | null | undefined, d = 1) => (x == null ? "–" : `${(x * 100).toFixed(d)}%`);

export function renderReportHtml(r: any): string {
  const names = r.names as Record<string, string>;
  const layers = Object.entries(r.layers as Record<string, number>).map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, " "))}</td><td class="n">${pct(v)}</td></tr>`).join("");
  const variants = r.gemini_variants ? Object.entries(r.gemini_variants).map(([k, v]) => `<tr><td>Gemini ${esc(k)} (kNN k=10)</td><td class="n">${pct(v as number)}</td></tr>`).join("") : "";
  const th = (t: any) => t ? `Luna ≥ ${t.luna_min_p} · Jev ≥ ${t.jev_min_p} · share ≥ ${t.knn_min_share} · k = ${t.knn_k}` : "–";
  const row = (label: string, g: any) => g ? `<tr><td>${label}</td><td>${esc(th(g.thresholds))}</td><td class="n">${pct(g.auto_rate)}</td><td class="n">${pct(g.precision)}</td><td class="n">${pct(g.wilson_lower)}</td><td class="n">${g.to_sort}</td></tr>` : "";
  const slugs: string[] = r.confusion.slugs;
  const max = Math.max(1, ...r.confusion.matrix.flat());
  const cm = `<table class="cm"><tr><th></th>${slugs.map((s) => `<th title="${esc(names[s])}">${esc((names[s] || s).slice(0, 3))}</th>`).join("")}</tr>` +
    r.confusion.matrix.map((rowv: number[], i: number) => `<tr><th class="l">${esc(names[slugs[i]])}</th>${rowv.map((v, j) =>
      `<td style="background:${v ? (i === j ? `rgba(17,17,17,${0.08 + 0.6 * v / max})` : `rgba(220,38,38,${0.15 + 0.6 * v / max})`) : "transparent"};color:${v && v / max > 0.5 ? "#fff" : "#111"}">${v || ""}</td>`).join("")}</tr>`).join("") + "</table>";
  const errs = (r.auto_errors as any[]).map((e) => `<div class="err">${e.thumb ? `<img src="/${esc(e.thumb)}" loading="lazy">` : `<div class="ph"></div>`}<div><b>@${esc(e.author)}</b><p>${esc(e.text)}</p><span>${esc(names[e.truth])} → filed as <b>${esc(names[e.got] ?? e.got)}</b></span></div></div>`).join("") || "<p class=m>No auto-filed errors at these thresholds.</p>";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>X-Cache accuracy report</title>
<style>body{margin:0;background:#fff;color:#111;font:14px/1.5 Geist,ui-sans-serif,system-ui,-apple-system,sans-serif}main{max-width:1040px;margin:0 auto;padding:40px 24px}h1{font-size:24px;letter-spacing:-.02em;margin:0 0 4px}h2{font-size:15px;margin:36px 0 10px}.m{color:#6e6e6e}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ededed;padding:7px 8px;text-align:left;font-weight:400}th{color:#6e6e6e;font-size:12px}.n{text-align:right;font-variant-numeric:tabular-nums}
.card{border:1px solid #ededed;border-radius:12px;padding:16px 18px;margin:12px 0}.big{font-size:20px;font-weight:600;letter-spacing:-.01em}
.cm td,.cm th{border:1px solid #f3f3f3;padding:2px;width:26px;height:22px;text-align:center;font-size:11px}.cm th.l{text-align:right;white-space:nowrap;padding-right:8px;width:auto}
.err{display:flex;gap:12px;padding:10px 0;border-bottom:1px solid #ededed}.err img,.ph{width:72px;height:72px;object-fit:cover;border-radius:8px;background:#f5f5f5;flex:none}.err p{margin:2px 0;color:#444}.err span{font-size:12px;color:#6e6e6e}</style></head>
<body><main><h1>Accuracy test</h1><p class="m">${esc(new Date(r.generated_at).toLocaleString("en-GB", { timeZone: "Asia/Kolkata" }))} IST · ${r.usable} of ${r.items} posts scored${r.user_labels != null ? ` · ${r.user_labels} label${r.user_labels === 1 ? "" : "s"} confirmed by you${r.taxonomy_labels ? `, ${r.taxonomy_labels} set by the taxonomy change` : ""}, ${r.seed_labels} from the Oct 7 keyword sorter` : ""} · policy ${esc(r.mode)} · target precision ${pct(r.target_precision, 0)}</p>
<div class="card"><div class="big">${esc(r.summary)}</div>${r.advice.length ? `<p>${r.advice.map(esc).join("<br>")}</p>` : ""}</div>
<h2>Thresholds</h2><table><tr><th></th><th>Setting</th><th class="n">Auto-filed</th><th class="n">Precision</th><th class="n">Wilson 95% low</th><th class="n">To sort</th></tr>${row("Current", r.current)}${row("Recommended", r.recommended)}</table>
<h2>Each layer on its own (top-1 vs. your folders)</h2><table>${layers}${variants}</table>
<h2>Most-confused pairs</h2><table>${r.confused_pairs.map((p: any) => `<tr><td>${esc(p.a_name)} ↔ ${esc(p.b_name)}</td><td class="n">${p.n}</td></tr>`).join("") || "<tr><td class=m>None</td></tr>"}</table>
<h2>Confusion matrix (rows = your folder, columns = suggestion)</h2>${cm}
<h2>Auto-filed errors</h2>${errs}
<h2>Cost and tokens</h2><table><tr><td>OpenAI</td><td class="n">$${r.cost.openai.toFixed(4)}</td></tr><tr><td>Gemini</td><td class="n">$${r.cost.gemini.toFixed(4)}</td></tr><tr><td>TypeSafe</td><td class="n">$${r.cost.typesafe.toFixed(4)}</td></tr><tr><td><b>Total</b></td><td class="n"><b>$${r.cost.total.toFixed(4)}</b></td></tr>
<tr><td>Luna decision input tokens (avg, model 1,381)</td><td class="n">${r.tokens.luna_decision_input_avg?.toFixed(0) ?? "–"}</td></tr><tr><td>Jev input tokens (avg, model 2,238)</td><td class="n">${r.tokens.jev_input_avg?.toFixed(0) ?? "–"}</td></tr></table>
</main></body></html>`;
}
