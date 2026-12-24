// Deterministic self-correction of a web-to-figma frame (web-to-figma skill step 6), in seconds:
// every drawn leaf of the capture (text, svg, image) is paired with its Figma node by geometry and
// content, then fixed in place, class by class:
//   1. metrics — a text off its captured font size or line height → both
//               (never on a text on one of the file's text styles: the style wins, no letter spacing nudge either)
//   1. round  — a hugging text box Figma rounded to whole pixels → fixed at line height × lines
//   1. width  — a text far wider or narrower than its captured box with another line count → its box width
//   2. lines  — a text that still wraps into another line count → letter spacing nudged (±0.6 px max)
//   3. align  — the captured text-align
//   4. place  — a leaf off its captured place → the spacing that moved it (parent padding, the wrap
//               before it, the gap), or x/y outside auto-layout; several rounds, outer frames first
// then web-compare --fix (images placed again, full radii) for the record. What stays off is written
// to <case>/fix.json with its node ids: only that goes to a model (bridge, autofix --issues).
//   0. page   — a whole-page frame shorter than the captured page → its height; its fill → the page
//               canvas colour (html background)
// The capture is the reference, not page.jpg: a screenshot taken at another viewport height moves
// every vh-based layout (example.com: padding 25vh, the column −11 px in the shot); web-compare lays
// such a shot back on the capture before its element contract.
//   4a. structure — before the spacings: a box the capture proves out of the flow (pin) that sits in an
//               auto-layout → absolute at its captured place; a space-between frame (or a slot of one) shorter
//               than its captured box → that length
// --dry writes nothing: every place round is projected on a model of the frame's layout (same rollback
// guard), and the rest is what the projection predicts. Place passes run without the cursor (they are
// tentative, and its closing pass costs seconds each); --show keeps it.
// Usage: node tools/web-fix.mjs <case dir> --file <Figma file> --root <node id> [--dry] [--no-compare] [--show] [--len]

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeRpc } from "./web-lib.mjs";

const args = process.argv.slice(2);
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const [dir] = args;
const file = opt("--file");
const root = opt("--root");
const dry = args.includes("--dry");
// --dry --project: every place round projected, the predicted rest printed (fix.json untouched)
const proj = dry && args.includes("--project");
if (!dir || !file || !root) throw new Error("usage: web-fix.mjs <case dir> --file <Figma file> --root <id>");
const TOL = 4; // px: a smaller gap is rounding and font metrics, left alone
const ROUNDS = 8; // place rounds (quiet, ~1 s each live); most pages stop after 2 or 3
const t0 = Date.now();
// time spent per step, printed at the end
const laps = {};
const clock = (fn) => async (code, label) => { const t = Date.now(); try { return await fn(code, label); } finally { laps[label] = (laps[label] || 0) + Date.now() - t; } };
const rpc = clock(makeRpc(file, { quiet: true }));
// writes show the agent cursor on what they change (reads stay quiet: no cursor pass to wait on)
const show = clock(makeRpc(file));
const cap = JSON.parse(readFileSync(join(dir, "capture.json"), "utf8"));

// the captured leaves, in capture coordinates
const norm = (s) => String(s || "").replace(/[\s­​-]+/g, "").toLowerCase();
// a flex box's own text beside other boxes (texts, an icon, a ::before bar and the flex gap ahead of the
// glyphs) is an anonymous flex item: its box is its lines, not the container
const anonBox = (b) => {
  if (!b.text || !b.lines?.length || !cap.boxes.some((k) => k.p === b.id)) return {};
  // not a flex box: a block child stacked over the text (a figure above its label) is in the box, not in
  // the text: its lines give the height (line boxes are the glyph area: centred on the line height)
  if (!b.flex) {
    const lh = b.font?.lh, n = rows(b.lines), l0 = b.lines.reduce((a, l) => (l.y < a.y ? l : a));
    if (!lh || Math.abs(lh * n - b.h) < TOL) return {};
    return { y: l0.y + (l0.h - lh) / 2, h: lh * n };
  }
  const x = Math.min(...b.lines.map((l) => l.x)), r = Math.max(...b.lines.map((l) => l.x + l.w));
  const y = Math.min(...b.lines.map((l) => l.y)), btm = Math.max(...b.lines.map((l) => l.y + l.h));
  return { x, y, w: r - x, h: btm - y, tw: r - x };
};
// visual lines: a run the capture lists apart on the same line (circle's footnote figure, a sup at
// line-height 0, its own entry at x 301 inside "Network"'s line) is not a line of its own
const rows = (ls) => (ls || []).reduce((acc, l) => { const top = acc[acc.length - 1]; if (top && l.y + l.h / 2 > top.y && l.y + l.h / 2 < top.y + top.h) return acc; acc.push(l); return acc; }, []).length;
const leaves = cap.boxes
  // off the page (skip links parked at x -9999, menus above the top) is not drawn
  .filter((b) => (b.text || b.img) && b.w >= 4 && b.h >= 4 && b.op !== 0 && b.x < cap.width && b.x + b.w > 0 && b.y + b.h > 0)
  .map((b) => ({ ...b, ...anonBox(b) }))
  // a text box with a border or a padding (a button, a form control) is drawn around its text: the text is
  // its content box, one line high and vertically centred in an input or a select
  .map((b) => {
    if (!b.text || !(b.pad || b.border?.w)) return b;
    const bw = b.border?.w || 0, [pt, pr, pb, pl] = b.pad || [0, 0, 0, 0];
    const x = b.x + bw + pl, w = Math.max(4, b.w - 2 * bw - pl - pr);
    if (!/^(input|select)$/.test(b.tag || "")) return { ...b, x, w, y: b.y + bw + pt, h: Math.max(4, b.h - 2 * bw - pt - pb) };
    const h = b.font?.lh || Math.round((b.font?.size || 16) * 1.2);
    return { ...b, x, w, y: b.y + (b.h - h) / 2, h, lines: [{ y: 0, h }] };
  })
  .map((b) => ({
    id: b.id, kind: b.text ? "text" : b.img === "svg" ? "svg" : "img", x: b.x, y: b.y, w: b.w, h: b.h,
    svgFile: b.img !== "svg" && /\.svg(\?|#|$)/i.test(b.img || ""), key: b.text ? norm(b.text) : "", lines: rows(b.lines), lh: b.font?.lh, fs: b.font?.size, ls: b.font?.ls, align: b.font?.align, tw: b.tw, ff: b.font?.family, fw: +b.font?.weight || 400,
  }));

// the Figma side: drawn leaves with their box (root-relative), their text metrics and their chain of
// slots (each ancestor up to the root, with the auto-layout of its parent)
const READ = `
const root = await figma.getNodeByIdAsync(${JSON.stringify(root)});
if (!root) throw new Error("frame ${root} not found");
const R = root.absoluteBoundingBox;
const solid = Array.isArray(root.fills) && root.fills.length <= 1 && root.fills.every((f) => f.type === "SOLID" && !(f.boundVariables && f.boundVariables.color));
const fill = solid && root.fills.length ? root.fills[0].color : null;
const out = { w: R.width, h: R.height, leaves: [], fill: fill && [fill.r, fill.g, fill.b].map((v) => Math.round(v * 255)), solid };
// a box of vectors only: an image beside an icon (a hero and its pause button) is not one
// (an instance sublayer Figma has not refreshed yet throws on read: no image)
const hasImg = (k) => { try { return Array.isArray(k.fills) && k.fills.some((f) => f.visible !== false && f.type === "IMAGE"); } catch { return false; } };
const isVecBox = (n) => "children" in n && n.children.length && !hasImg(n) && n.findAll((k) => k.type === "TEXT" || hasImg(k)).length === 0 && n.findAll((k) => /^(VECTOR|BOOLEAN_OPERATION|STAR|ELLIPSE|LINE|POLYGON)$/.test(k.type)).length > 0;
const walk = (n, chain) => {
  if (!n.visible) return;
  const b = n.absoluteBoundingBox;
  if (!b) return;
  const box = { x: b.x - R.x, y: b.y - R.y, w: b.width, h: b.height };
  if (n.type === "TEXT") {
    const lh = n.lineHeight !== figma.mixed && n.lineHeight.unit === "PIXELS" ? n.lineHeight.value : (n.fontSize !== figma.mixed ? n.fontSize * (n.lineHeight !== figma.mixed && n.lineHeight.unit === "PERCENT" ? n.lineHeight.value / 100 : 1.2) : 0);
    out.leaves.push({ kind: "text", id: n.id, styled: n.textStyleId === figma.mixed || !!n.textStyleId, chain, ...box, text: n.characters, lh, fs: n.fontSize !== figma.mixed ? n.fontSize : null, align: n.textAlignHorizontal, sizing: n.layoutSizingHorizontal, resize: n.textAutoResize, ls: n.letterSpacing !== figma.mixed && n.letterSpacing.unit === "PIXELS" ? n.letterSpacing.value : null, lsPx: n.letterSpacing === figma.mixed || n.fontSize === figma.mixed ? null : n.letterSpacing.unit === "PIXELS" ? n.letterSpacing.value : n.letterSpacing.value / 100 * n.fontSize, font: n.fontName === figma.mixed ? null : n.fontName, fams: n.fontName === figma.mixed ? [...new Set(n.getStyledTextSegments(["fontName"]).map((s) => s.fontName.family))] : null });
    return;
  }
  const img = Array.isArray(n.fills) && n.fills.some((f) => f.visible !== false && f.type === "IMAGE");
  // a wrap holding one vector box is not the leaf: the box under it is. A bare group of paths under it is the
  // drawing, smaller than the icon's box (the svg element in the capture): the frame is the leaf
  const wrap = isVecBox(n) && n.children.length === 1 && isVecBox(n.children[0]) && (n.children[0].type !== "GROUP" || Math.abs(n.children[0].width - n.width) < 1 && Math.abs(n.children[0].height - n.height) < 1);
  // a row of icons (social links, slider arrows) lays out several drawings: each is a leaf
  const row = isVecBox(n) && n.layoutMode && n.layoutMode !== "NONE" && n.children.filter((k) => k.visible && (isVecBox(k) || /^(VECTOR|BOOLEAN_OPERATION)$/.test(k.type))).length > 1;
  if (n !== root && !wrap && !row && (img || isVecBox(n) || /^(VECTOR|BOOLEAN_OPERATION)$/.test(n.type))) { out.leaves.push({ kind: img ? "img" : "svg", id: n.id, name: n.name, fillX: n.parent.layoutMode !== "NONE" && n.layoutSizingHorizontal === "FILL", chain, ...box });
    // a background image (a section under its cards) is a leaf and a parent: its content is walked too
    if (!img || !("children" in n) || !n.children.length) return;
  }
  if ("children" in n) for (const k of n.children) { try { walk(k, n === root ? [k.id] : [...chain, k.id]); } catch {} }
};
walk(root, []);
return out;`;

// pairs each captured leaf with one Figma leaf: texts by content (nearest when repeated); an image by
// its slot name (img:<box id>) whatever its size, else svg and images by kind, size and centre, the
// closest pairs first over the whole page (in capture order, a row of same-size icons pairs crosswise)
function pair(fig) {
  const used = new Set();
  const pairs = [];
  const ctr = (b) => [b.x + b.w / 2, b.y + b.h / 2];
  const dist = (a, b) => Math.hypot(ctr(a)[0] - ctr(b)[0], ctr(a)[1] - ctr(b)[1]);
  const byName = new Map(fig.leaves.filter((f) => f.kind === "img" && /^img:/.test(f.name || "")).map((f) => [f.name.slice(4), f]));
  const done = new Set();
  for (const c of leaves) {
    const f = c.kind === "img" && byName.get(String(c.id));
    if (!f || used.has(f.id)) continue;
    used.add(f.id); done.add(c.id);
    pairs.push({ c, f });
  }
  for (const c of leaves) {
    if (c.kind !== "text") continue;
    const pool = fig.leaves.filter((f) => !used.has(f.id) && f.kind === "text" &&
      (norm(f.text) === c.key || (c.key.length >= 12 && (norm(f.text).startsWith(c.key.slice(0, 24)) || c.key.startsWith(norm(f.text).slice(0, 24))))));
    if (!pool.length) continue;
    const f = pool.sort((a, b) => dist(a, c) - dist(b, c))[0];
    used.add(f.id);
    pairs.push({ c, f });
  }
  const cand = [];
  for (const c of leaves) {
    if (c.kind === "text" || done.has(c.id)) continue;
    for (const f of fig.leaves) {
      if ((f.kind !== c.kind && !(c.svgFile && f.kind === "svg")) || used.has(f.id) || Math.abs(f.w - c.w) > Math.max(3, c.w * 0.1) || Math.abs(f.h - c.h) > Math.max(3, c.h * 0.1)) continue;
      const d = dist(f, c);
      if (d < cap.width) cand.push({ c, f, d });
    }
  }
  for (const { c, f } of cand.sort((a, b) => a.d - b.d)) {
    if (used.has(f.id) || done.has(c.id)) continue;
    used.add(f.id); done.add(c.id);
    pairs.push({ c, f });
  }
  // nearest-first crosses look-alikes shifted by more than their spacing (3 icons 188 px off: the last
  // Figma one takes the first captured one): swap any two whose swap shortens the squared distances
  const d2 = (a, b) => (ctr(a)[0] - ctr(b)[0]) ** 2 + (ctr(a)[1] - ctr(b)[1]) ** 2;
  const alike = (p, q) => p.c.kind === q.c.kind && (p.c.kind === "text" ? p.c.key === q.c.key
    : Math.abs(p.f.w - q.c.w) <= Math.max(3, q.c.w * 0.1) && Math.abs(p.f.h - q.c.h) <= Math.max(3, q.c.h * 0.1) && Math.abs(q.f.w - p.c.w) <= Math.max(3, p.c.w * 0.1) && Math.abs(q.f.h - p.c.h) <= Math.max(3, p.c.h * 0.1));
  for (let swapped = true, round = 0; swapped && round < 20; round++) {
    swapped = false;
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
      const p = pairs[i], q = pairs[j];
      if (p.c.kind === "img" && byName.has(String(p.c.id))) continue;
      if (!alike(p, q) || d2(p.f, p.c) + d2(q.f, q.c) <= d2(p.f, q.c) + d2(q.f, p.c) + 1) continue;
      [p.f, q.f] = [q.f, p.f];
      swapped = true;
    }
  }
  return pairs;
}
// horizontal gap of a pair: a centred (or right-aligned) text is placed by its centre (right edge),
// its box may be wider than the captured one (FILL in a column)
const dxOf = (c, f) => (c.kind === "text" && f.align === "CENTER" ? f.x + f.w / 2 - (c.x + c.w / 2) : c.kind === "text" && f.align === "RIGHT" ? f.x + f.w - (c.x + c.w) : f.x - c.x);
const linesOf = (f) => (f.lh ? Math.round(f.h / f.lh) : 0);
const capLines = (c) => c.lines || (c.lh ? Math.round(c.h / c.lh) : 0);

// applies one list of operations in Figma (fonts loaded first for the text ones); returns what changed
const APPLY = (ops) => `
const ops = ${JSON.stringify(ops)};
const done = [];
const fontsOf = async (t) => { for (const f of t.getRangeAllFontNames(0, t.characters.length)) await figma.loadFontAsync(f); };
// a main's sublayer used by more instances than the paired ones asking (another frame, another label) stays as is
const usedBeyond = async (t, n) => {
  let comp = t.parent;
  while (comp && comp.type !== "COMPONENT" && comp.type !== "PAGE") comp = comp.parent;
  return !!comp && comp.type === "COMPONENT" && (await comp.getInstancesAsync()).length > n;
};
for (const o of ops) {
  const n = await figma.getNodeByIdAsync(o.id);
  if (!n) continue;
  if (o.op === "height") {
    // content keeps its place: only the bottom grows (a MIN-aligned column stays where it is)
    if (n.layoutMode === "VERTICAL") n.primaryAxisSizingMode = "FIXED";
    else if (n.layoutMode === "HORIZONTAL") n.counterAxisSizingMode = "FIXED";
    n.resize(n.width, o.h);
    done.push(o);
  } else if (o.op === "size") {
    // an image keeps the width its column gives it (FILL); a sublayer of an instance takes an override
    const al = n.parent && n.parent.layoutMode !== "NONE";
    const fillX = al && n.layoutSizingHorizontal === "FILL";
    try { if (al) n.layoutSizingVertical = "FIXED"; n.resize(fillX ? n.width : o.w, o.h); } catch {}
    // Figma ignores a resize on an instance sublayer: the image fills its column's height instead, and
    // the column (the instance itself, or a frame of its own) grows by the difference
    const p = n.parent, dh = o.h - n.height;
    if (Math.abs(dh) >= 1 && p && p.layoutMode === "VERTICAL" && (p.type === "INSTANCE" || !p.id.startsWith("I"))) {
      try { const h0 = p.height; p.primaryAxisSizingMode = "FIXED"; n.layoutSizingVertical = "FILL"; p.resize(p.width, h0 + dh); } catch {}
    }
    // done only when both sides took: an ignored width (instance sublayer) was counted as fixed and came back
    // at every measure; left undone, it stays in the rest with its node
    if (Math.abs(n.height - o.h) < 1 && (fillX || Math.abs(n.width - o.w) < 1)) done.push(o);
  } else if (o.op === "bg") {
    n.fills = [{ type: "SOLID", color: { r: o.rgb[0] / 255, g: o.rgb[1] / 255, b: o.rgb[2] / 255 } }];
    done.push(o);
  } else if (o.op === "metrics") {
    // a text off its capture takes the captured size, line height and letter spacing back (never a text on a
    // style of the file: left out when the ops are listed)
    if (o.n && (await usedBeyond(n, o.n))) continue;
    await fontsOf(n);
    if (o.font) await figma.loadFontAsync(o.font);
    if (o.font && o.runs) { for (const s of n.getStyledTextSegments(["fontName"])) if (s.fontName.family !== o.font.family) n.setRangeFontName(s.start, s.end, o.font); }
    else if (o.font) n.fontName = o.font;
    n.fontSize = o.fs;
    if (o.lh) n.lineHeight = { unit: "PIXELS", value: o.lh };
    if (o.ls != null) n.letterSpacing = { unit: "PIXELS", value: o.ls };
    if (!o.lh) { done.push(o); continue; }
    // Figma rounds a hugging text's height to whole pixels (18.2 px line height → 19 px box): in a stack
    // the gap drifts a pixel per item, so the box goes fixed at line height × lines (instances follow)
    const lines = Math.max(1, Math.round(n.height / o.lh));
    // (not on a main: a fixed box keeps the first label's width in every instance; the round class votes)
    if (!o.n && Math.abs(n.height - o.lh * lines) > 0.3 && n.textAutoResize === "WIDTH_AND_HEIGHT") {
      const w = n.width;
      n.textAutoResize = "NONE";
      n.resize(w, o.lh * lines);
    }
    done.push(o);
  } else if (o.op === "round") {
    // a hugging text box Figma rounded to whole pixels: fixed at line height × lines
    if (n.type !== "TEXT" || (n.textAutoResize !== "WIDTH_AND_HEIGHT" && n.textAutoResize !== "HEIGHT")) continue;
    if (await usedBeyond(n, o.n)) continue;
    const w = n.width;
    n.textAutoResize = "NONE";
    n.resize(w, o.h);
    done.push(o);
  } else if (o.op === "width") {
    await fontsOf(n);
    if (n.parent && n.parent.layoutMode !== "NONE") n.layoutSizingHorizontal = "FIXED";
    n.textAutoResize = "HEIGHT";
    n.resize(o.w, n.height);
    // Figma ignores the resize on a text nested in an atom instance inside an instance (circle: a card's
    // Heading, its main HUG at the first card's title width): when the captured width is the column's,
    // the text stack of the main component fills its column (text, atom, wrap), every instance follows
    if (Math.abs(n.width - o.w) > 1 && n.id.startsWith("I")) {
      const atom = (k) => k.type === "INSTANCE" && k.children.length === 1; // a text atom (Heading, Text) sized by its main
      let col = n.parent; while (col && (col.layoutSizingHorizontal === "HUG" || atom(col)) && col.parent && col.parent.type !== "PAGE") col = col.parent;
      const inner = col ? col.width - (col.paddingLeft || 0) - (col.paddingRight || 0) : 0;
      const segs = n.id.slice(1).split(";");
      const m = Math.abs(inner - o.w) <= 4 ? await figma.getNodeByIdAsync(segs.length > 2 ? "I" + segs.slice(1).join(";") : segs[1]) : null;
      if (m && m.type === "TEXT") {
        await fontsOf(m);
        const chain = []; for (let k = m; k && k.type !== "COMPONENT" && k.parent; k = k.parent) chain.unshift(k);
        if (chain[0] && chain[0].parent && chain[0].parent.type === "COMPONENT") for (const k of chain) if (k.parent.layoutMode === "VERTICAL") { k.layoutSizingHorizontal = "FILL"; if (k.type === "TEXT") k.textAutoResize = "HEIGHT"; }
        // the instance drops its own HUG overrides on that stack (an earlier pass may have set them)
        // outer layers first: a text set to FILL inside its still-FIXED atom keeps the atom's width
        const up = []; for (let k = n; k && k !== col; k = k.parent) up.unshift(k);
        for (const k of up) if (k.parent.layoutMode === "VERTICAL") try { k.layoutSizingHorizontal = "FILL"; } catch {}
      }
    }
    // a wrap that filled its row would keep the old width around the text
    let p = n.parent;
    if (Math.abs(n.width - o.w) <= 1 && n.layoutSizingHorizontal === "FILL") p = null;
    while (p && p.id !== ${JSON.stringify(root)} && p.children.length === 1 && p.layoutMode !== "NONE" && p.layoutSizingHorizontal === "FILL") { p.layoutSizingHorizontal = "HUG"; p = p.parent; }
    done.push(o);
  } else if (o.op === "lines") {
    await fontsOf(n);
    const lh = o.lh, want = o.lines, ls0 = o.ls ?? 0;
    const count = () => Math.round(n.height / lh);
    if (n.textAutoResize === "WIDTH_AND_HEIGHT") { const w = n.width; n.textAutoResize = "HEIGHT"; n.resize(w, n.height); }
    let best = null;
    for (let k = 1; k <= 12 && !best; k++) for (const s of [-1, 1]) {
      const v = Math.round((ls0 + s * k * 0.05) * 100) / 100;
      n.letterSpacing = { unit: "PIXELS", value: v };
      if (count() === want) { best = v; break; }
    }
    if (best === null) n.letterSpacing = { unit: "PIXELS", value: ls0 };
    else done.push({ ...o, ls: best });
  } else if (o.op === "align") {
    n.textAlignHorizontal = o.align;
    done.push(o);
  } else if (o.op === "pad") {
    const before = n[o.side];
    n[o.side] = Math.max(0, Math.round((n[o.side] + o.by) * 10) / 10);
    if (n[o.side] === before) continue; // a padding already at 0 cannot shrink: nothing changed, not a fix
    // space after a slot of fixed size: the slot grows by it, or the padding only squeezes its content
    const H = o.side === "paddingRight";
    if (o.grow && (H ? n.layoutSizingHorizontal : n.layoutSizingVertical) === "FIXED") {
      const d = n[o.side] - before;
      // an instance's sublayer resizes unreliably (ignored, or read back stale): the space goes to the
      // start of the next slot instead when that one hugs (it grows by it)
      const next = n.parent.children[n.parent.children.indexOf(n) + 1];
      const start = H ? "paddingLeft" : "paddingTop";
      if (n.id.startsWith("I") && next && "paddingLeft" in next && next.layoutMode !== "NONE" && (H ? next.layoutSizingHorizontal : next.layoutSizingVertical) === "HUG") {
        n[o.side] = before;
        next[start] = Math.max(0, next[start] + d);
      } else n.resize(n.width + (H ? d : 0), n.height + (H ? 0 : d));
    }
    done.push(o);
  } else if (o.op === "prim") {
    n.primaryAxisAlignItems = o.align;
    done.push(o);
  } else if (o.op === "center") {
    n.counterAxisAlignItems = "CENTER";
    done.push(o);
  } else if (o.op === "gap") {
    n.itemSpacing = Math.round((n.itemSpacing + o.by) * 10) / 10;
    done.push(o);
  } else if (o.op === "abs") {
    // out of the flow in the capture: absolute at its captured place in its parent (done only if it took)
    try { n.layoutPositioning = "ABSOLUTE"; n.x = o.x; n.y = o.y; } catch (e) {}
    if (n.layoutPositioning === "ABSOLUTE" && Math.abs(n.x - o.x) < 1 && Math.abs(n.y - o.y) < 1) done.push(o);
  } else if (o.op === "len") {
    // a space-between frame takes its captured length: its children spread as on the site
    const V = o.axis === "y";
    try { if (V) n.layoutSizingVertical = "FIXED"; else n.layoutSizingHorizontal = "FIXED"; n.resize(V ? n.width : o.len, V ? o.len : n.height); } catch (e) {}
    if (Math.abs((V ? n.height : n.width) - o.len) < 1) done.push(o);
  } else if (o.op === "move") {
    // a layer inside an instance cannot move (relative-transform is not overridable): left to the rest
    try { n.x += o.dx; n.y += o.dy; done.push(o); } catch (e) {}
  }
}
return done;`;

// the layout of the nodes a place pass touches (and their parent, and the next sibling an instance's
// padding is handed to), to put back a pass that made things worse
const SNAP = (ids) => `
const out = {};
for (const id of ${JSON.stringify(ids)}) {
  const n = await figma.getNodeByIdAsync(id);
  if (!n) continue;
  for (const m of [n, n.parent, n.parent && n.parent.children[n.parent.children.indexOf(n) + 1]]) {
    if (!m || out[m.id] || !("x" in m)) continue;
    const r = { x: m.x, y: m.y, w: m.width, h: m.height, pos: m.layoutPositioning };
    if ("paddingTop" in m && m.layoutMode !== "NONE") Object.assign(r, { pt: m.paddingTop, pb: m.paddingBottom, pl: m.paddingLeft, pr: m.paddingRight, gap: m.itemSpacing, prim: m.primaryAxisAlignItems, cross: m.counterAxisAlignItems });
    if ("layoutSizingHorizontal" in m) Object.assign(r, { sh: m.layoutSizingHorizontal, sv: m.layoutSizingVertical });
    out[m.id] = r;
  }
}
return out;`;
const RESTORE = (snap) => `
for (const [id, r] of Object.entries(${JSON.stringify(snap)})) {
  const m = await figma.getNodeByIdAsync(id);
  if (!m) continue;
  try {
    if (r.pos && m.layoutPositioning !== r.pos) m.layoutPositioning = r.pos;
    if (r.pt !== undefined) { m.primaryAxisAlignItems = r.prim; m.counterAxisAlignItems = r.cross; m.itemSpacing = r.gap; m.paddingTop = r.pt; m.paddingBottom = r.pb; m.paddingLeft = r.pl; m.paddingRight = r.pr; }
    if (r.sh && (m.width !== r.w || m.height !== r.h) && (r.sh === "FIXED" || r.sv === "FIXED")) m.resize(r.sh === "FIXED" ? r.w : m.width, r.sv === "FIXED" ? r.h : m.height);
    if (r.sh) { m.layoutSizingHorizontal = r.sh; m.layoutSizingVertical = r.sv; }
    if (m.x !== r.x || m.y !== r.y) { m.x = r.x; m.y = r.y; }
  } catch (e) {}
}
return true;`;

// the layout of every visible node of the frame (one quiet read, ~30 ms for 800 nodes): what the place
// pass reads its slots from, and what a dry run projects its operations on
const MODEL = `
const root = await figma.getNodeByIdAsync(${JSON.stringify(root)});
const rb = root.absoluteBoundingBox, out = {};
const walk = (n, parent, index) => {
  const b = n.absoluteBoundingBox;
  if (!n.visible || !b) return;
  const e = out[n.id] = { parent, index, pos: n.layoutPositioning, at: { x: b.x - rb.x, y: b.y - rb.y, w: b.width, h: b.height }, sh: n.layoutSizingHorizontal, sv: n.layoutSizingVertical,
    lay: "paddingBottom" in n ? { mode: n.layoutMode, prim: n.primaryAxisAlignItems, cross: n.counterAxisAlignItems, gap: n.itemSpacing, wrap: n.layoutWrap === "WRAP", pt: n.paddingTop, pb: n.paddingBottom, pl: n.paddingLeft, pr: n.paddingRight } : null, kids: [], n: 0 };
  if (!("children" in n)) return;
  e.n = n.children.length;
  n.children.forEach((k, i) => { try { walk(k, n.id, i); if (out[k.id]) e.kids.push(k.id); } catch (err) {} });
};
walk(root, null, 0);
return out;`;
const isAL = (n) => !!n?.lay && n.lay.mode !== "NONE";
// a slot as the place pass sees it: its parent's auto-layout, its own paddings, its siblings
const frameOf = (m, id) => {
  const n = m[id], p = n && m[n.parent];
  if (!p) return null;
  const L = p.lay || { mode: "NONE", pt: 0, pb: 0, pl: 0, pr: 0 };
  const fr = { parent: n.parent, pos: n.pos, at: n.at, fillX: n.sh === "FILL", fillY: n.sv === "FILL", sh: n.sh, sv: n.sv, index: n.index, lay: isAL(n) ? n.lay : null,
    mode: L.mode, prim: L.prim, cross: L.cross, gap: L.gap, kids: p.n, pt: L.pt, pb: L.pb, pl: L.pl, pr: L.pr, pat: p.at,
    pbox: { x: p.at.x + L.pl, y: p.at.y + L.pt, w: p.at.w - L.pl - L.pr, h: p.at.h - L.pt - L.pb },
    own: isAL(n) ? { pt: n.lay.pt, pb: n.lay.pb, pl: n.lay.pl, pr: n.lay.pr } : null };
  // an auto-layout row is judged on all its children, the ones in place included (space-between gaps,
  // the padding after an unmoved sibling)
  if (isAL(p)) fr.sibs = p.kids.map((k) => ({ id: k, index: m[k].index, at: m[k].at, pos: m[k].pos, fillX: m[k].sh === "FILL", fillY: m[k].sv === "FILL", own: isAL(m[k]) }));
  return fr;
};

// what a list of place operations does to the model and to the leaves, without Figma (dry runs): an
// auto-layout frame lays its children out again, a hugging one grows and pushes what follows it
function project(m, g, ops) {
  const inTree = (id, top) => { for (let k = id; k; k = m[k]?.parent) if (k === top) return true; return false; };
  const shiftTree = (top, dx, dy) => {
    if (!dx && !dy) return;
    for (const [id, n] of Object.entries(m)) if (inTree(id, top)) { n.at.x += dx; n.at.y += dy; }
    for (const l of g.leaves) if (l.chain.includes(top)) { l.x += dx; l.y += dy; }
  };
  const ax = (a) => (a === "y" ? ["y", "h", "sv", "pt", "pb"] : ["x", "w", "sh", "pl", "pr"]);
  const mainOf = (p) => (p.lay.mode === "VERTICAL" ? "y" : "x");
  const flow = (p) => p.kids.filter((k) => m[k].pos !== "ABSOLUTE");
  // where each in-flow child starts on the main axis
  const starts = (pid) => {
    const p = m[pid], out = {};
    if (!isAL(p) || p.lay.wrap) return out;
    const [xy, wh, sz, s0, s1] = ax(mainOf(p)), ks = flow(p);
    const inner = p.at[wh] - p.lay[s0] - p.lay[s1], sum = ks.reduce((t, k) => t + m[k].at[wh], 0);
    const gap = p.lay.prim === "SPACE_BETWEEN" && p[sz] !== "HUG" ? (ks.length > 1 ? Math.max(0, (inner - sum) / (ks.length - 1)) : 0) : p.lay.gap;
    const free = p[sz] === "HUG" ? 0 : inner - sum - gap * (ks.length - 1);
    let at = p.at[xy] + p.lay[s0] + (p.lay.prim === "CENTER" ? free / 2 : p.lay.prim === "MAX" ? free : 0);
    for (const k of ks) { out[k] = at; at += m[k].at[wh] + gap; }
    return out;
  };
  // a change inside a frame: its children move by what their starts moved by
  const change = (pid, fn) => {
    const b = starts(pid);
    fn();
    const a = starts(pid), V = isAL(m[pid]) && mainOf(m[pid]) === "y";
    for (const k of Object.keys(a)) if (k in b && Math.abs(a[k] - b[k]) > 0.01) shiftTree(k, V ? 0 : a[k] - b[k], V ? a[k] - b[k] : 0);
  };
  // children filling the cross axis of a frame take its new inner length
  const stretch = (id, a) => {
    const n = m[id], [, wh, sz, s0, s1] = ax(a);
    if (!isAL(n) || mainOf(n) === a) return;
    for (const k of flow(n)) if (m[k][sz] === "FILL") change(k, () => { m[k].at[wh] = n.at[wh] - n.lay[s0] - n.lay[s1]; stretch(k, a); });
  };
  // a node gets d longer on an axis
  const grow = (id, d, a) => {
    const n = m[id], p = m[n.parent], [, wh, sz, s0, s1] = ax(a);
    if (Math.abs(d) < 0.01) return;
    if (!isAL(p) || n.pos === "ABSOLUTE") { n.at[wh] += d; stretch(id, a); return; }
    if (mainOf(p) === a) {
      change(n.parent, () => { n.at[wh] += d; stretch(id, a); });
      if (p[sz] === "HUG") grow(n.parent, d, a);
    } else {
      n.at[wh] += d;
      stretch(id, a);
      if (p[sz] === "HUG") grow(n.parent, Math.max(...flow(p).map((k) => m[k].at[wh])) + p.lay[s0] + p.lay[s1] - p.at[wh], a);
    }
  };
  for (const o of ops) {
    const n = m[o.id];
    if (!n) continue;
    if (o.op === "move") shiftTree(o.id, o.dx, o.dy);
    else if (o.op === "prim" && isAL(n)) change(o.id, () => { n.lay.prim = o.align; });
    else if (o.op === "gap" && isAL(n)) {
      const a = mainOf(n);
      change(o.id, () => { n.lay.gap = Math.round((n.lay.gap + o.by) * 10) / 10; });
      if (n[ax(a)[2]] === "HUG") grow(o.id, o.by * (flow(n).length - 1), a);
    } else if (o.op === "center" && isAL(n)) {
      const [xy, wh, , s0, s1] = ax(mainOf(n) === "y" ? "x" : "y");
      for (const k of flow(n)) { const d = n.at[xy] + n.lay[s0] + (n.at[wh] - n.lay[s0] - n.lay[s1] - m[k].at[wh]) / 2 - m[k].at[xy]; shiftTree(k, xy === "x" ? d : 0, xy === "y" ? d : 0); }
      n.lay.cross = "CENTER";
    } else if (o.op === "pad" && isAL(n)) {
      const side = { paddingTop: "pt", paddingBottom: "pb", paddingLeft: "pl", paddingRight: "pr" }[o.side];
      const a = side === "pt" || side === "pb" ? "y" : "x", start = side === "pt" || side === "pl", sz = ax(a)[2];
      const d = Math.max(0, Math.round((n.lay[side] + o.by) * 10) / 10) - n.lay[side];
      if (!d) continue;
      if (mainOf(n) === a) change(o.id, () => { n.lay[side] += d; });
      else {
        n.lay[side] += d;
        const by = n[sz] === "HUG" || n.lay.cross === "MIN" || n.lay.cross === "BASELINE" ? (start ? d : 0) : n.lay.cross === "CENTER" ? (start ? d : -d) / 2 : start ? 0 : -d;
        for (const k of flow(n)) shiftTree(k, a === "x" ? by : 0, a === "y" ? by : 0);
      }
      if (n[sz] === "HUG" || (o.grow && n[sz] === "FIXED" && !start)) grow(o.id, d, a);
    } else if (o.op === "abs") {
      const p = m[n.parent], a = isAL(p) ? mainOf(p) : "y", [, wh, sz] = ax(a);
      change(n.parent, () => { n.pos = "ABSOLUTE"; });
      if (isAL(p) && p[sz] === "HUG") { const d = -(n.at[wh] + (flow(p).length ? p.lay.gap : 0)); p.at[wh] += d; const save = n.at[wh]; grow(n.parent, 0, a); n.at[wh] = save; if (m[p.parent]) { p.at[wh] -= d; grow(n.parent, d, a); } }
      shiftTree(o.id, p.at.x + o.x - n.at.x, p.at.y + o.y - n.at.y);
    } else if (o.op === "len") {
      const [, wh, sz] = ax(o.axis);
      change(o.id, () => { n[sz] = "FIXED"; grow(o.id, o.len - n.at[wh], o.axis); });
    }
  }
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const fixed = [];
let fig = await rpc(READ, "fix · read");
// a part build (--part) or a section frame: its origin is not the capture's, the median offset is
const offset = (pairs) => (Math.abs(fig.w - cap.width) > 2
  ? { x: median(pairs.map(({ c, f }) => f.x - c.x)), y: median(pairs.map(({ c, f }) => f.y - c.y)) }
  : { x: 0, y: 0 });
let pairs = pair(fig);
console.log(`auto-fix: ${pairs.length}/${leaves.length} elements paired`);

// 0: the page frame itself (whole-page builds only)
const pageOps = [];
if (Math.abs(fig.w - cap.width) <= 2) {
  if (cap.height && fig.h < cap.height - TOL) pageOps.push({ op: "height", id: root, h: cap.height, why: `${Math.round(fig.h)} → ${cap.height} px` });
  const rgb = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(cap.canvas || "");
  if (rgb && (rgb[4] === undefined || Number(rgb[4]) === 1) && fig.solid) {
    const want = rgb.slice(1, 4).map(Number);
    const have = fig.fill || [255, 255, 255];
    if (want.some((v, i) => Math.abs(v - have[i]) > 3)) pageOps.push({ op: "bg", id: root, rgb: want, why: `${have.join(",")} → ${want.join(",")}` });
  }
}
if (pageOps.length && !dry) {
  fixed.push(...(await show(APPLY(pageOps), "fix · page")));
  fig = await rpc(READ, "fix · re-read"); // a centring frame moves its content as it grows
} else fixed.push(...pageOps);

// 1-3: image sizes (an instance keeps its main's image size), text boxes
const textOps = [];
// the site's face of each captured family and weight, as the build resolved it: the most texts paired on a
// Figma family of that name (spellbook: Soehne 400 → Söhne Buch); a text left on another face (a component's
// Inter) takes it back with the site's size, line height and letter spacing
const fold = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "").replace(/([aou])e/g, "$1");
const faceOf = new Map();
{
  const votes = new Map();
  for (const { c, f } of pairs) {
    if (c.kind !== "text" || !c.ff || !f.font) continue;
    const a = fold(c.ff), b = fold(f.font.family);
    if (!(b.includes(a) || a.includes(b))) continue;
    const k = `${c.ff}|${c.fw}`, v = `${f.font.family}|${f.font.style}`;
    const m = votes.get(k) || new Map();
    m.set(v, (m.get(v) || 0) + 1);
    votes.set(k, m);
  }
  for (const [k, m] of votes) { const [v] = [...m].sort((x, y) => y[1] - x[1])[0]; const [family, style] = v.split("|"); faceOf.set(k, { family, style }); }
}
for (const { c, f } of pairs) {
  if (c.kind === "img" && (Math.abs(f.h - c.h) >= TOL || (Math.abs(f.w - c.w) >= TOL && !f.fillX))) textOps.push({ op: "size", id: f.id, w: c.w, h: c.h, why: `${Math.round(f.w)}×${Math.round(f.h)} → ${c.w}×${c.h}` });
  if (c.kind !== "text") continue;
  const face = c.kind === "text" ? faceOf.get(`${c.ff}|${c.fw}`) : null;
  const otherFace = face && f.font && (face.family !== f.font.family || face.style !== f.font.style);
  // a rich text keeps its own weights (a bold run); only a run on another family (an arrow left in Inter) goes back
  const foreignRun = face && !f.font && f.fams?.some((m) => m !== face.family);
  const otherLs = c.ls != null && f.lsPx != null && Math.abs(f.lsPx - c.ls) >= 0.05;
  // an input's placeholder has no captured line height ("normal"): its face and size still come back
  // a text on one of the file's styles keeps it: the captured metrics would unlink it
  if (!f.styled && c.fs && f.fs && (otherFace || foreignRun || otherLs || Math.abs(f.fs - c.fs) >= 0.5 || (c.lh && Math.abs(f.lh - c.lh) >= 1))) textOps.push({ op: "metrics", id: f.id, fs: c.fs, lh: c.lh || null, ls: c.ls ?? null, ...(otherFace ? { font: face } : foreignRun ? { font: face, runs: true } : {}), why: `${otherFace ? `${f.font.family} ${f.font.style} → ${face.family} ${face.style}, ` : foreignRun ? `runs on ${f.fams.filter((m) => m !== face.family).join("/")} → ${face.family} ${face.style}, ` : ""}${f.fs}/${Math.round(f.lh * 10) / 10}${otherLs ? ` ls ${Math.round(f.lsPx * 100) / 100}` : ""} → ${c.fs}/${c.lh}${otherLs ? ` ls ${c.ls}` : ""} px` });
  const want = capLines(c);
  const width = c.tw ?? c.w;
  if (want && linesOf(f) !== want && Math.abs(f.w - width) > TOL && !f.text.includes("\n")) textOps.push({ op: "width", id: f.id, w: width, why: `${Math.round(f.w)} → ${width} px` });
  if (c.align && /^(left|right|center|justify|start|end)$/.test(c.align)) {
    const a = { left: "LEFT", start: "LEFT", right: "RIGHT", end: "RIGHT", center: "CENTER", justify: "JUSTIFIED" }[c.align];
    if (a !== f.align) textOps.push({ op: "align", id: f.id, align: a, why: `${f.align} → ${a}` });
  }
}
// an instance sublayer keeps its main's text height (Figma does not lay it out again): the main's text
// takes the metrics too, first, when every instance of it asks for the same ones
{
  // the deepest main holds the text's definition: every level of nesting follows it
  const mainOf = (id) => id.slice(1).split(";").pop();
  const want = new Map();
  for (const o of textOps) if (o.op === "metrics" && o.id.startsWith("I")) {
    const m = mainOf(o.id), k = `${o.fs}/${o.lh}/${o.ls}/${o.font ? `${o.font.family}|${o.font.style}` : ""}`;
    const prev = want.get(m);
    if (prev && prev.k !== k) want.set(m, { k: null });
    else if (!prev || prev.k) want.set(m, { k, o, n: (prev?.n ?? 0) + 1 });
  }
  // n: the instances asking; APPLY leaves a main with more instances alone (their own ops still apply)
  const mains = [...want].filter(([, v]) => v.k).map(([id, v]) => ({ ...v.o, id, n: v.n, why: `${v.o.why} (main)` }));
  textOps.unshift(...mains);
  // Figma rounds a hugging text box to whole pixels (line height 18.2 → 19 px): a stack drifts a pixel per
  // item. The box goes fixed at line height × lines; inside an instance on its main, only when every instance
  // of it has the same width and lines (a fixed box would not follow another label)
  // Every paired text of a main votes, rounded or not, with its width, lines and characters: a shared label
  // ("Text group" holding a hero title and footer links) froze at one instance's height wrapped all the others
  // (spellbook: 25:127 fixed at 7 lines). APPLY also skips a main with more instances than the votes seen
  const metric = new Set(textOps.filter((o) => o.op === "metrics").map((o) => o.id));
  const round = new Map();
  for (const { c, f } of pairs) {
    if (c.kind !== "text" || !f.lh) continue;
    const lines = Math.max(1, Math.round(f.h / f.lh)), h = Math.round(f.lh * lines * 100) / 100;
    const need = !f.styled && !metric.has(f.id) && (f.resize === "WIDTH_AND_HEIGHT" || f.resize === "HEIGHT") && Math.abs(f.h - h) > 0.3;
    const id = f.id.startsWith("I") ? mainOf(f.id) : f.id, k = `${Math.round(f.w * 2)}/${lines}/${f.text}`;
    const prev = round.get(id);
    if (prev && prev.k !== k) round.set(id, { k: null });
    else if (!prev || prev.k) round.set(id, { k, n: (prev?.n ?? 0) + 1, o: prev?.o ?? (need ? { op: "round", id, h, why: `${Math.round(f.h * 10) / 10} → ${h} px${id !== f.id ? " (main)" : ""}` } : null) });
  }
  textOps.push(...[...round.values()].filter((v) => v.k && v.o).map((v) => ({ ...v.o, n: v.n })));
}
// one exec per 10 texts: a face change relayouts the instances, 34 at once ran past Figma's 30 s
if (textOps.length && dry) fixed.push(...textOps);
else for (let i = 0; i < textOps.length; i += 10) fixed.push(...(await show(APPLY(textOps.slice(i, i + 10)), "fix · texts")));
if (textOps.length) fig = await rpc(READ, "fix · re-read");
pairs = pair(fig);
const lineOps = pairs
  .filter(({ c, f }) => c.kind === "text" && !f.styled && capLines(c) && f.lh && linesOf(f) !== capLines(c) && !f.text.includes("\n"))
  .map(({ c, f }) => ({ op: "lines", id: f.id, lh: f.lh, lines: capLines(c), ls: f.ls, why: `${linesOf(f)} → ${capLines(c)} lines` }));
if (lineOps.length && !dry) {
  fixed.push(...(await show(APPLY(lineOps), "fix · lines")));
  fig = await rpc(READ, "fix · re-read");
}

// 4: places, outer frames first: a slot (child of an auto-layout frame, or of a plain frame) moves by
// the median gap of the leaves it holds, minus what its parent moves by
const rejected = new Set();
let model = null;
// a structure pass grows its section and pushes the page below until the spacings follow: it is judged
// with the two spacing passes after it, and all are put back when the page ends up further off. One kind
// per pass (out of flow, then lengths, then slots): a good one must not carry a bad one through
let hold = null;
const settle = async () => {
  const h = hold;
  hold = null;
  if (!h || offSum(fig) <= h.sum + 1) return;
  if (proj) { model = h.keep.model; fig.leaves = h.keep.leaves; }
  else { for (const snap of h.snaps.reverse()) await rpc(RESTORE(snap), "fix · undo pass"); fig = await rpc(READ, "fix · re-read"); }
  for (const o of h.ops) rejected.add(opKey(o));
  fixed.length = h.at;
  console.log(`auto-fix: structure pass put back (${Math.round(h.sum)} → ${Math.round(offSum(fig))} px off kept): ${h.ops.map((o) => `${o.op} #${o.id}`).join(", ")}`);
};
const capBy = new Map(cap.boxes.map((b) => [b.id, b]));
const capUp = (id) => { const out = []; for (let b = capBy.get(id); b && out.length < 200; b = capBy.get(b.p)) out.push(b); return out; };
const opKey = (o) => `${o.op}|${o.id}|${o.side ?? o.align ?? ""}`;
// how far off the page is, summed: a count misses a pass that pushes leaves already off further away
// (spellbook's tab panels, 550 → 1117 px, the frame grown to 2268)
const offSum = (g) => { const ps = pair(g), o = offset(ps); return ps.reduce((t, { c, f }) => { const x = Math.abs(dxOf(c, f) - o.x), y = Math.abs(f.y - c.y - o.y); return t + (x >= TOL ? x : 0) + (y >= TOL ? y : 0); }, 0); };
for (let round = 0; round < ROUNDS; round++) {
  pairs = pair(fig);
  const o = offset(pairs);
  const gaps = pairs.map(({ c, f }) => ({ c, f, dx: dxOf(c, f) - o.x, dy: f.y - c.y - o.y }));
  const off = gaps.filter((g) => Math.abs(g.dx) >= TOL || Math.abs(g.dy) >= TOL);
  if (!off.length) break;
  const ids = [...new Set(off.flatMap((g) => g.f.chain))];
  const leafIds = new Set(fig.leaves.map((l) => l.id));
  if (!proj || !model) model = await rpc(MODEL, "fix · model");
  const frames = Object.fromEntries(ids.map((id) => [id, frameOf(model, id)]).filter(([, f]) => f));
  // the gap of a slot = median over the leaves under it
  const under = (id) => gaps.filter((g) => g.f.chain.includes(id));
  const shift = (id) => { const u = under(id); return { dx: median(u.map((g) => g.dx)), dy: median(u.map((g) => g.dy)) }; };
  // the outermost level that is off: deeper slots wait for the next round
  const depth = (id) => off.find((g) => g.f.chain.includes(id))?.f.chain.indexOf(id) ?? 99;
  const levels = ids.filter((id) => frames[id]).map((id) => ({ id, d: depth(id), ...frames[id], ...shift(id) }));
  // where a slot really sits: on an axis it fills (auto-layout), where its parent sits
  const placed = (id) => {
    if (id === root || !frames[id]) return { dx: 0, dy: 0 };
    const fr = frames[id], m = shift(id), al = fr.mode !== "NONE" && fr.pos !== "ABSOLUTE";
    const up = al && (fr.fillX || fr.fillY) ? placed(fr.parent) : null;
    return { dx: al && fr.fillX ? up.dx : m.dx, dy: al && fr.fillY ? up.dy : m.dy };
  };
  const parentShift = (fr) => placed(fr.parent);
  // a slot that fills an axis of an auto-layout parent cannot be off on it: its leaves are, one level down
  const offOn = (l) => { const p = parentShift(l), al = l.mode !== "NONE" && l.pos !== "ABSOLUTE"; return (Math.abs(l.dx - p.dx) >= TOL && !(al && l.fillX)) || (Math.abs(l.dy - p.dy) >= TOL && !(al && l.fillY)); };
  // a level whose gaps no op expresses (a slot of fixed size, a wrap) hands over to the next one down
  const lvls = [...new Set(levels.filter(offOn).map((l) => l.d))].sort((a, b) => a - b);
  // 4a: structure, outer slots first. The captured boxes holding exactly the paired leaves under a Figma
  // node (innermost first) say what the node stands for
  const capAnc = new Map(pairs.map(({ c }) => [c.id, new Set(capUp(c.id).map((b) => b.id))]));
  const held = new Map();
  const holds = (bid) => { if (!held.has(bid)) held.set(bid, pairs.filter(({ c }) => capAnc.get(c.id).has(bid)).length); return held.get(bid); };
  const capOf = (id) => { const u = under(id).map((g) => g.c.id); return u.length ? capUp(u[0]).filter((b) => u.every((c) => capAnc.get(c).has(b.id)) && holds(b.id) === u.length) : []; };
  const struct = [], taken = [];
  for (const l of [...levels].sort((a, b) => a.d - b.d)) {
    const ch = under(l.id)[0]?.f.chain || [];
    if (l.mode === "NONE" || l.pos === "ABSOLUTE" || taken.some((t) => ch.includes(t))) continue;
    const boxes = capOf(l.id), up = l.parent === root ? [] : capOf(l.parent), V = l.mode === "VERTICAL";
    // out of the flow on the site (position absolute or fixed), in the flow here: absolute, at its captured
    // place in its parent (the parent's captured box: the one of its size)
    const pin = boxes.find((b) => b.pin && !up.includes(b));
    // (a parent holding more than its captured box does, other tabs' panels: the pin's ancestor of its size)
    const near = (list, at) => [...list].sort((a, b) => Math.abs(a.w - at.w) + Math.abs(a.h - at.h) - Math.abs(b.w - at.w) - Math.abs(b.h - at.h))[0];
    const sized = (b, at) => !!b && Math.abs(b.w - at.w) + Math.abs(b.h - at.h) <= 2 * TOL;
    const pb = !pin ? null : l.parent === root ? { x: -o.x, y: -o.y } : up.length ? near(up, l.pat) : [near(capUp(pin.p).slice(0, 4), l.pat)].find((b) => sized(b, l.pat));
    // the slot's own box: the one of its size inside the pinned one (a text column at the bottom of a pinned panel)
    const me = pin && near(boxes.slice(0, boxes.indexOf(pin) + 1), l.at);
    if (pin && pb && sized(me, l.at)) {
      const x = Math.round(me.x - pb.x), y = Math.round(me.y - pb.y);
      if (Math.abs(l.at.x - l.pat.x - x) >= TOL || Math.abs(l.at.y - l.pat.y - y) >= TOL) { struct.push({ op: "abs", id: l.id, x, y, why: `out of the flow in the capture, at ${x},${y} in its parent` }); taken.push(l.id); continue; }
    }
    // a hugging space-between frame has nothing to spread: the captured one is longer (cards stretched to
    // the tallest of their row), its last child sits at its end
    if (l.lay?.prim === "SPACE_BETWEEN" && (l.lay.mode === "VERTICAL" ? l.sv : l.sh) === "HUG") {
      const Vs = l.lay.mode === "VERTICAL";
      const b = boxes.find((b) => b.flex?.justify === "space-between" && /^column/.test(b.flex.dir || "") === Vs);
      const len = b && (Vs ? b.h : b.w), has = Vs ? l.at.h : l.at.w;
      // opt-in (--len, or projected): the section spacings do not follow yet, so the pass is always put back (spellbook)
      if ((proj || args.includes("--len")) && b && Math.abs(len - has) >= TOL) { struct.push({ op: "len", id: l.id, axis: Vs ? "y" : "x", len, why: `${Math.round(has)} → ${len} px (space-between)` }); taken.push(l.id); continue; }
    }
    // a hugging slot of a space-between parent, shorter than its captured box: the parent centres it between
    // its neighbours instead of leaving the room after its content: the room goes to its end padding
    if (l.prim === "SPACE_BETWEEN" && l.own && (V ? l.sv : l.sh) === "HUG") {
      const b = boxes.filter((b) => !up.includes(b)).at(-1);
      const d = b ? (V ? b.h : b.w) - (V ? l.at.h : l.at.w) : 0;
      if (d >= TOL) { struct.push({ op: "pad", id: l.id, side: V ? "paddingBottom" : "paddingRight", by: d, why: `captured box ${V ? b.h : b.w} px long` }); taken.push(l.id); }
    }
  }
  const open = struct.filter((o) => !rejected.has(opKey(o)));
  const structOps = hold ? [] : open.filter((o) => o.op === open[0].op);
  let ops = structOps;
  if (!lvls.length && !ops.length) { if (hold) { await settle(); continue; } break; }
  if (!ops.length) for (const level of lvls) {
  ops = [];
  const byParent = {};
  for (const l of levels.filter((l) => l.d === level)) (byParent[l.parent] ??= []).push(l);
  for (const [parent, slots] of Object.entries(byParent)) {
    const ps = parentShift(slots[0]);
    slots.sort((a, b) => a.index - b.index);
    for (const s of slots) { s.rx = s.dx - ps.dx; s.ry = s.dy - ps.dy; }
    const fr = slots[0];
    if (fr.mode === "NONE" || slots.every((s) => s.pos === "ABSOLUTE")) {
      for (const s of slots) if (Math.abs(s.rx) >= TOL || Math.abs(s.ry) >= TOL) ops.push({ op: "move", id: s.id, dx: -s.rx, dy: -s.ry, why: `${Math.round(s.rx)},${Math.round(s.ry)} px` });
      continue;
    }
    // absolute slots beside in-flow ones move on their own, the spacings are judged without them
    for (const s of slots) if (s.pos === "ABSOLUTE" && (Math.abs(s.rx) >= TOL || Math.abs(s.ry) >= TOL)) ops.push({ op: "move", id: s.id, dx: -s.rx, dy: -s.ry, why: `${Math.round(s.rx)},${Math.round(s.ry)} px` });
    slots.splice(0, slots.length, ...slots.filter((s) => s.pos !== "ABSOLUTE"));
    if (!slots.length) continue;
    const V = fr.mode === "VERTICAL";
    // slots centred on one axis in the capture, around the parent's centre, in a parent that is not:
    // the parent centres them (paddings would copy the offsets, and break on the next edit)
    const crossFill = (s) => (V ? s.fillX : s.fillY);
    // a slot with uneven cross padding (copied offsets: spellbook's logo wrap padded 11 on top) centres its box,
    // not what it holds: centring moved the header row 4 px and the whole page with it, every run
    const uneven = (s) => !!s.own && (V ? Math.abs(s.own.pl - s.own.pr) : Math.abs(s.own.pt - s.own.pb)) > 1;
    if (fr.cross !== "CENTER" && slots.some((s) => !crossFill(s)) && !slots.some(uneven)) {
      const mid = (s) => { const u = under(s.id).map((g) => (V ? g.c.x + g.c.w / 2 : g.c.y + g.c.h / 2)); return median(u); };
      const ms = slots.map(mid);
      const pc = V ? fr.pbox.x + fr.pbox.w / 2 : fr.pbox.y + fr.pbox.h / 2;
      if (ms.every((m) => Math.abs(m - ms[0]) <= 3) && Math.abs(ms[0] - pc - (V ? o.x : o.y)) <= 3) {
        ops.push({ op: "center", id: parent, why: `${slots.length} children centered on ${Math.round(ms[0])}` });
        continue;
      }
    }
    const main = (s) => (V ? s.ry : s.rx);
    const cross = (s) => (V ? s.rx : s.ry);
    // space-between spreads its children evenly; the capture's gaps are not even (a grid of columns, a
    // list pushed to the end): start-aligned, the smallest gap, the excess as the end padding of the slot before
    const fillMain = (s) => (V ? s.fillY : s.fillX);
    // children not off move with the parent: no gap of their own
    const sb = fr.sibs && fr.sibs.map((k) => slots.find((s) => s.id === k.id) || { ...k, rx: 0, ry: 0 });
    // (two children have one gap: never uneven, space-between stays)
    if (fr.prim === "SPACE_BETWEEN" && sb && sb.length > 2 && slots.some((s) => Math.abs(main(s)) >= TOL)
      && sb.every((s, i) => !fillMain(s) && s.pos !== "ABSOLUTE" && (i === sb.length - 1 || s.own))) {
      const slots = sb;
      const st = (s) => (V ? s.at.y : s.at.x) - main(s);
      const len = (s) => (V ? s.at.h : s.at.w);
      const gaps = slots.slice(1).map((s, i) => st(s) - (st(slots[i]) + len(slots[i])));
      const g = Math.max(0, Math.round(Math.min(...gaps)));
      ops.push({ op: "prim", id: parent, align: "MIN", why: `space-between → start, gaps ${gaps.map(Math.round).join("/")} px` });
      if (Math.abs(g - fr.gap) >= 0.5) ops.push({ op: "gap", id: parent, by: g - fr.gap, why: `gap ${g} px` });
      const by0 = st(slots[0]) - (V ? fr.pbox.y : fr.pbox.x);
      if (Math.abs(by0) >= 0.5) ops.push({ op: "pad", id: parent, side: V ? "paddingTop" : "paddingLeft", by: by0, why: `start ${Math.round(by0)} px` });
      gaps.forEach((x, i) => { if (x - g >= 0.5) ops.push({ op: "pad", id: slots[i].id, side: V ? "paddingBottom" : "paddingRight", by: x - g, grow: true, why: `after ${slots[i].id} ${Math.round(x)} px` }); });
      continue;
    }
    // main axis: the change of spacing before each slot (the first one: the parent's start padding)
    let prev = 0;
    let prevSlot = null;
    const k = fr.prim === "CENTER" ? 2 : 1;
    // prev = minus the shift the ops so far give every slot after them. A padding stops at 0: a slot that
    // cannot move up all the way (spellbook's row 31 px above its parent's top in the capture) stays off,
    // and the next slot's spacing is counted from where it really is, or the two ops undo each other
    for (const s of sb || slots) {
      if (s.pos === "ABSOLUTE") continue;
      const by = -(main(s) - prev);
      if (Math.abs(by) < TOL) { prev = main(s); prevSlot = s; continue; }
      let moved = 0;
      if (!prevSlot && s.index === 0) {
        if (fr.prim === "MAX") {
          moved = Math.min(by, V ? fr.pb : fr.pr);
          if (Math.abs(moved) >= 0.5) ops.push({ op: "pad", id: parent, side: V ? "paddingBottom" : "paddingRight", by: -moved, why: `start ${Math.round(main(s))} px` });
        } else {
          moved = Math.max(by, -(V ? fr.pt : fr.pl) / k);
          if (Math.abs(moved) >= 0.5) ops.push({ op: "pad", id: parent, side: V ? "paddingTop" : "paddingLeft", by: moved * k, why: `start ${Math.round(main(s))} px` });
        }
      } else if (prevSlot && prevSlot.index === s.index - 1 && prevSlot.own) {
        moved = Math.max(by, -(V ? prevSlot.own.pb : prevSlot.own.pr));
        if (Math.abs(moved) >= 0.5) ops.push({ op: "pad", id: prevSlot.id, side: V ? "paddingBottom" : "paddingRight", by: moved, grow: true, why: `after ${prevSlot.id} ${Math.round(main(s) - prev)} px` });
      } else if (slots.length === fr.kids && slots.every((x, i) => i === 0 || Math.abs(-(main(x) - main(slots[i - 1])) - by) < TOL)) {
        ops.push({ op: "gap", id: parent, by, why: `gap ${Math.round(-by)} px` });
        break;
      }
      prev -= moved;
      prevSlot = s;
    }
    // cross axis: a slot of its own (wrap) shifted sideways → its start padding; in a centring parent
    // a padding moves the content by half of it, so twice, or the end padding when the start would go negative
    for (const s of slots) {
      // a slot filling the cross axis cannot move sideways: what is off is inside it (next round)
      if (Math.abs(cross(s)) < TOL || !s.own || crossFill(s)) continue;
      // a slot that is itself the leaf (a logo wrap): its padding moves what it holds and widens its box,
      // the leaf stays put; the size class then takes the width back, every run (spellbook's logos, −6 px)
      if (leafIds.has(s.id)) continue;
      // a shift over a quarter of the parent's width is a slot in another column (spellbook's tab panels,
      // +550 px), not a padding: the padding widened the parent by 1118 px and came back every run
      if (Math.abs(cross(s)) > 0.25 * (V ? fr.pbox.w : fr.pbox.h)) continue;
      const [a, b] = V ? ["paddingLeft", "paddingRight"] : ["paddingTop", "paddingBottom"];
      const start = V ? s.own.pl : s.own.pt;
      // a start padding cannot go below 0 (circle's footer column, 10 px left of a padding at 0): the op
      // would come back every round as a no-op and keep the deeper levels from their turn
      if (fr.cross !== "CENTER" && start - cross(s) < 0) continue;
      if (fr.cross !== "CENTER") ops.push({ op: "pad", id: s.id, side: a, by: -cross(s), why: `side ${Math.round(cross(s))} px` });
      else if (start - 2 * cross(s) >= 0) ops.push({ op: "pad", id: s.id, side: a, by: -2 * cross(s), why: `side ${Math.round(cross(s))} px (centered)` });
      else ops.push({ op: "pad", id: s.id, side: b, by: 2 * cross(s) - start, why: `side ${Math.round(cross(s))} px (centered)` }, { op: "pad", id: s.id, side: a, by: -start, why: "" });
    }
  }
  ops = ops.filter((o) => !rejected.has(opKey(o)));
  if (ops.length) break;
  }
  if (!ops.length) { if (hold) { await settle(); continue; } break; }
  if (dry && !proj) { fixed.push(...ops); break; }
  // a pass that leaves more gaps is put back and its ops never tried again: a padding inside a hugging
  // frame grows it and shifts the rest of the page (spellbook's row offset by CSS outside the flow, +56 px)
  const sum = offSum(fig);
  const isStruct = ops === structOps && ops.length > 0;
  const keep = proj ? structuredClone({ model, leaves: fig.leaves }) : null;
  const snap = proj ? null : await rpc(SNAP([...new Set(ops.map((o) => o.id))]), "fix · snapshot");
  let done = ops;
  const before = fig; // a put-back pass restores this exact layout: no second re-read
  if (proj) project(model, fig, ops);
  else {
    done = await (args.includes("--show") ? show : rpc)(APPLY(ops), "fix · places");
    fig = await rpc(READ, "fix · re-read");
  }
  const after = offSum(fig);
  if (proj) console.log(`auto-fix: round ${round + 1} projected (${Math.round(sum)} → ${Math.round(after)} px off): ${ops.map((o) => `${o.op} #${o.id}`).join(", ")}`);
  if (isStruct) { hold = { sum, keep, snaps: [snap], ops, at: fixed.length, left: 2 }; fixed.push(...done); continue; }
  if (after > sum + 1) {
    if (proj) { model = keep.model; fig.leaves = keep.leaves; }
    else { await rpc(RESTORE(snap), "fix · undo pass"); fig = before; }
    for (const o of ops) rejected.add(opKey(o));
    console.log(`auto-fix: place pass put back (${Math.round(sum)} → ${Math.round(after)} px off): ${ops.map((o) => `${o.op} #${o.id}`).join(", ")}`);
  } else {
    fixed.push(...done);
    if (hold) hold.snaps.push(snap);
    // a pass that changes nothing would come back every round, one re-read each (~1.4 s live)
    if (after > sum - 1) for (const o of ops) rejected.add(opKey(o));
  }
  if (hold && --hold.left <= 0) await settle();
}
await settle();

// what stays off after the passes, with its node: the only thing worth a model's time
pairs = pair(fig);
const o = offset(pairs);
const rest = [];
for (const { c, f } of pairs) {
  const rdx = dxOf(c, f) - o.x, rdy = f.y - c.y - o.y;
  const dx = Math.round(rdx), dy = Math.round(rdy);
  const what = c.kind === "text" ? `"${f.text.replace(/\s+/g, " ").slice(0, 30)}"` : c.kind;
  if (Math.abs(rdx) >= TOL || Math.abs(rdy) >= TOL) rest.push(`${what} #${f.id} off by x ${dx} y ${dy} px (capture x ${c.x} y ${c.y} ${c.w}×${c.h})`);
  if (c.kind === "img" && (Math.abs(f.h - c.h) >= TOL || (Math.abs(f.w - c.w) >= TOL && !f.fillX))) rest.push(`img #${f.id} size off by x ${Math.round(f.w - c.w)} y ${Math.round(f.h - c.h)} px (${Math.round(f.w)}×${Math.round(f.h)}, capture ${c.w}×${c.h})`);
  // (paragraphs: Figma's blank line between them is a margin on the page, not a line — the height says it)
  if (c.kind === "text" && capLines(c) && f.lh && (f.text.includes("\n") ? Math.abs(f.h - c.h) >= f.lh / 2 : linesOf(f) !== capLines(c))) rest.push(`${what} #${f.id} ${linesOf(f)} lines instead of ${capLines(c)}`);
}
const paired = new Set(pairs.map((p) => p.c.id));
for (const c of leaves.filter((c) => !paired.has(c.id)).slice(0, 10)) rest.push(`${c.kind} captured but not found in Figma (#${c.id} x ${c.x} y ${c.y} ${c.w}×${c.h})`);

const count = {};
for (const f of fixed) count[f.op] = (count[f.op] || 0) + 1;
const names = { round: "text height", metrics: "text metrics", prim: "distribution", size: "image size", height: "height", bg: "background", center: "centering", width: "width", lines: "lines", align: "alignment", pad: "padding", gap: "gap", move: "position", abs: "out of flow", len: "length" };
console.log(`auto-fix: ${fixed.length} fix(es)${fixed.length ? ` (${Object.entries(count).map(([k, v]) => `${names[k]} ${v}`).join(", ")})` : ""}${dry ? " [dry run]" : ""}`);
for (const f of fixed.slice(0, 12)) console.log(`  ${names[f.op]} #${f.id} : ${f.why}`);
if (!proj) writeFileSync(join(dir, "fix.json"), JSON.stringify({ fixed, rest }, null, 1));

// a dry run writes nothing: no compare (it lays images again and draws its overlay)
if (!dry && !args.includes("--no-compare") && existsSync(join(dir, "page.jpg"))) {
  const cmp = join(dirname(fileURLToPath(import.meta.url)), "web-compare.mjs");
  execFileSync(process.execPath, [cmp, dir, "--file", file, "--root", root, "--fix"], { stdio: "inherit" });
}
// fewest nesting levels last: margin-only wrappers out, no drawn box moves (each change checked)
if (!dry) {
  const t = Date.now();
  try { execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "web-flatten.mjs"), "--file", file, "--root", root], { stdio: ["ignore", "ignore", "inherit"] }); }
  catch { console.log("flatten skipped (see stderr)"); }
  laps.flatten = Date.now() - t;
}
const big = rest.filter((r) => { const m = /off by x (-?\d+) y (-?\d+)/.exec(r); return !m || Math.abs(+m[1]) >= 8 || Math.abs(+m[2]) >= 8; }).length;
console.log(rest.length ? `${rest.length} gap(s) left${proj ? " [predicted]" : ""}, ${big} of 8 px or more (${join(dir, "fix.json")}):` : "none left: no gap to the capture");
for (const r of rest.slice(0, proj ? rest.length : 10)) console.log(`  ${r}`);
console.log(`auto-fix steps: ${Object.entries(laps).map(([k, v]) => `${k.replace("fix · ", "")} ${v} ms`).join(" · ")}`);
console.log(`auto-fix in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
