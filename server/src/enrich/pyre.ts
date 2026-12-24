/**
 * Python `re` (str patterns) treats \w, \d and \b as Unicode-aware; JavaScript doesn't, even with /u.
 * pyRe() rewrites those escapes so ported regexes match exactly what the Python enrichment matched.
 */
const W = "\\p{L}\\p{N}_";
export function pyRe(src: string, flags = ""): RegExp {
  let out = "";
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\" && i + 1 < src.length) {
      const n = src[i + 1];
      i++;
      if (n === "w") { out += inClass ? W : `[${W}]`; continue; }
      if (n === "W") { out += inClass ? "\\P{L}" /* only used as [^\W...] below */ : `[^${W}]`; continue; }
      if (n === "d") { out += inClass ? "\\p{Nd}" : "\\p{Nd}"; continue; }
      if (n === "b" && !inClass) { out += `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`; continue; }
      out += "\\" + n;
      continue;
    }
    if (c === "[" && !inClass) inClass = true;
    else if (c === "]" && inClass) inClass = false;
    out += c;
  }
  return new RegExp(out, (flags.includes("u") ? flags : flags + "u"));
}
