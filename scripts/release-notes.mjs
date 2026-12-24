// Prints one version's entry from CHANGELOG.md; fails when the version has none. Usage: node scripts/release-notes.mjs v2026.12.0
import fs from "node:fs";

const tag = process.argv[2];
const entry = fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8")
  .split(/^## /m).slice(1)
  .find((e) => e.split(/\s/, 1)[0] === tag);
const notes = entry?.slice(entry.indexOf("\n")).trim();
if (!notes) { console.error(`CHANGELOG.md has no entry for ${tag}`); process.exit(1); }
console.log(`${notes}\n\nImage: \`ghcr.io/imgkl/x-cache-live:${tag}\``);
