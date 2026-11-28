// Bakes the outlined Lucide set from the open Figma file into assets/lucide-<stroke>.json
// ({ name: [x, y, [[windingRule, pathData], …]] }, x/y = the vector's offset in the 24 px frame), so 40-lucide pastes the whole set as one SVG
// instead of outlining 2322 strokes. Run once in a file whose "👻 lucide-icons" page holds the full set.
// Usage: node tools/mini-ds/lucide-bake.mjs [stroke=1.5]
import { writeFile } from "node:fs/promises";
import { makeRpc, pluginFile } from "../web-lib.mjs";

const stroke = process.argv[2] || "1.5";
const rpc = makeRpc(await pluginFile());
const out = {};
const CHUNK = 400;
for (let at = 0; ; at += CHUNK) {
  const part = await rpc(
    `const p = figma.root.children.find((p) => /lucide/i.test(p.name));
await p.loadAsync();
const comps = p.findAllWithCriteria({ types: ["COMPONENT"] }).filter((c) => c.name.startsWith("Icon / ")).sort((a, b) => a.name.localeCompare(b.name));
const r = {};
for (const c of comps.slice(${at}, ${at + CHUNK})) {
  const v = c.findOne((n) => n.type === "VECTOR");
  if (v) r[c.name.slice(7)] = [v.x, v.y, v.vectorPaths.map((q) => [q.windingRule, q.data])];
}
return { r, total: comps.length };`,
    "lucide-bake",
  );
  Object.assign(out, part.r);
  if (at + CHUNK >= part.total) break;
}
// 2 decimals are below a pixel at any icon size
// then minified (no space around commands or before a minus, "0.5" → ".5"): an exec is capped at 1 MB
const round = (d) =>
  d
    .replace(/-?\d+\.\d+/g, (n) => String(Math.round(Number(n) * 100) / 100))
    .replace(/\b0\./g, ".")
    .replace(/ ?([MLCQZHV]) ?/gi, "$1")
    .replace(/ -/g, "-");
const r2 = (n) => Math.round(n * 100) / 100;
for (const [k, [x, y, paths]] of Object.entries(out)) out[k] = [r2(x), r2(y), paths.map(([w, d]) => [w, round(d)])];
const file = new URL(`assets/lucide-${stroke}.json`, import.meta.url);
await writeFile(file, JSON.stringify(out));
console.log(`${Object.keys(out).length} icons → ${file.pathname}`);
