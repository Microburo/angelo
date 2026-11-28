// CUI "Canvas and bars" (docs/components-more.md), part 2: Live cursors (cursor, presence pill, selection ring),
// Result card (with its action pill), Selection bar. Needs 38-bars (Toolbar button, Toolbar separator).
// The result caption sits on a solid bg/inverse band (CUI fades a gradient: kept token-bound here).
const NEW = ["Live cursor", "Presence pill", "Selection ring", "Result card", "Result actions", "Selection bar"];
for (const n of NEW) setNamed(n)?.remove();

const ICONS = ["image", "maximize-2", "bookmark", "copy", "columns-2", "download", "move", "trash-2", "x", "audio-lines", "file", "file-text"];
const IC = {};
for (const n of ICONS) IC[n] = await H.icon(n, ICON);
const MS = rootNamed(MASTERS);
const tbtn = setNamed("Toolbar button");
const sep = setNamed("Toolbar separator");
const iconButton = setNamed("Icon button");
const checkbox = setNamed("Checkbox");
const PL = "text/primary", PU = "text/secondary", PH = "text/placeholder", ON = "text/on-primary";
const elevate = async (n, s = "lg") => n.setEffectStyleIdAsync(ES[`Elevation/${s}`].id);
const TONE = { Primary: "primary/default", Success: "feedback/success/default", Warning: "feedback/warning/default", Info: "feedback/info/default", Error: "feedback/error/default" };
const TONES = Object.keys(TONE);
const tb = (icon, o = {}) => inst(tbtn, { Selected: "Off", Tone: o.danger ? "Danger" : "Default" }, {
  Icon: !!icon, ...(icon ? { "Icon swap": IC[icon].id } : {}), Label: !!o.label, ...(o.label ? { "Label text": o.label } : {}), Chevron: !!o.chevron,
});

// ---- Live cursor: arrow in the person's tone, name flag, optional speech bubble ------------------------------------
const cursor = await variants("Live cursor", { Tone: TONES }, async (p) => {
  const k = box("Live cursor", { component: true, gap: 2 });
  const arrow = figma.createVector();
  arrow.name = "arrow";
  arrow.vectorPaths = [{ windingRule: "NONZERO", data: "M 0 0 L 0 16 L 4.5 12 L 7.5 18.5 L 10 17.5 L 7 11 L 12.5 11 Z" }];
  arrow.fills = [solid(TONE[p.Tone])];
  arrow.strokes = [solid("bg/surface")];
  arrow.strokeWeight = 1.5;
  arrow.strokeJoin = "ROUND";
  k.appendChild(arrow);
  const tag = box("tag", { gap: 4, pad: [0, 0, 0, 12] });
  const flag = box("flag", { dir: "row", pad: [3, 8], radius: 999, fill: TONE[p.Tone] });
  flag.appendChild(await text("Ana", "Paragraph/Mini Medium", ON, "name"));
  tag.appendChild(flag);
  const says = box("says", { pad: [6, 10], radius: 12, fill: TONE[p.Tone] });
  says.appendChild(await text("Let's move this up", "Paragraph/Small Regular", ON, "message"));
  tag.appendChild(says);
  k.appendChild(tag);
  return k;
});
wire(cursor, [
  { layer: "name", kind: "TEXT", name: "Name" },
  { layer: "says", kind: "BOOLEAN", name: "Says", def: false },
  { layer: "message", kind: "TEXT", name: "Message" },
]);

// ---- Presence pill: overlapping initials, live audio, label ------------------------------------------------------------
const pp = box("Presence pill", { component: true, dir: "row", gap: 8, pad: [4, 12, 4, 4], radius: 999, fill: "bg/surface", stroke: "border/default", cross: "CENTER" });
await elevate(pp, "md");
{
  const faces = box("faces", { dir: "row", cross: "CENTER" });
  faces.itemSpacing = -6; // overlap: negative spacing stays raw
  for (const [ini, tone] of [["AN", "Info"], ["LE", "Warning"], ["MA", "Success"]]) {
    const f = box("face", { dir: "row", radius: 999, fill: TONE[tone], stroke: "bg/surface", sw: 2, align: "CENTER", cross: "CENTER", w: 28, h: 28 });
    f.appendChild(await text(ini, "Paragraph/Mini Medium", ON, "initials"));
    faces.appendChild(f);
  }
  pp.appendChild(faces);
  pp.appendChild(await ico("audio-lines", 16, "feedback/success/default", "live"));
  pp.appendChild(await text("3 on the canvas", "Paragraph/Small Medium", PL, "label"));
}
wire(pp, [{ layer: "label", kind: "TEXT", name: "Label" }]);
MS.appendChild(pp);
await slotify(pp, "Faces", { frame: "faces" });

// ---- Selection ring: someone else's selection, name flag on the top end, 2 px tone outline around a Content slot ---------
const ring = await variants("Selection ring", { Tone: TONES }, async (p) => {
  const k = box("Selection ring", { component: true, cross: "MAX" });
  const flag = box("flag", { dir: "row", pad: [2, 8], fill: TONE[p.Tone] });
  num(flag, "topLeftRadius", 4, "radius");
  num(flag, "topRightRadius", 4, "radius");
  flag.appendChild(await text("Maya", "Paragraph/Mini Medium", ON, "name"));
  k.appendChild(flag);
  const r = box("content", { pad: 4, radius: 4, stroke: TONE[p.Tone], sw: 2 });
  add(r, box("placeholder", { radius: 8, fill: "bg/muted" }), { w: 200, h: 120 });
  k.appendChild(r);
  return k;
});
wire(ring, [{ layer: "name", kind: "TEXT", name: "Name" }]);
await slotify(ring, "Content", { frame: "content" });

// ---- Result card: render (placeholder when empty), status chip, caption band ------------------------------------------
const rc = box("Result card", { component: true, w: 290, radius: 16, fill: "bg/surface", stroke: "border/default", clip: true });
{
  const img = box("render", { pad: 12, gap: 0, fill: "bg/muted", h: 220 });
  const chip = box("status", { dir: "row", gap: 6, pad: [4, 10], radius: 999, fill: "bg/surface", cross: "CENTER" });
  add(chip, box("dot", { radius: 999, fill: "feedback/success/default" }), { w: 6, h: 6 });
  chip.appendChild(await text("Done in 4.2 s", "Paragraph/Mini Medium", PL, "status-text"));
  img.appendChild(chip);
  const mid = box("empty", { align: "CENTER", cross: "CENTER" });
  mid.appendChild(await ico("image", 32, PH, "image-icon"));
  add(img, mid, { w: "fill", h: "fill" });
  add(rc, img, { w: "fill" });
  const cap = box("caption", { gap: 2, pad: [12, 14], fill: "bg/inverse" });
  add(cap, await text("Final result", "Paragraph/Small Medium", ON, "title"), { w: "fill" });
  add(cap, await text("Studio light · 1024 × 1024", "Paragraph/Mini Regular", PH, "caption-text"), { w: "fill" });
  add(rc, cap, { w: "fill" });
}
wire(rc, [
  { layer: "status", kind: "BOOLEAN", name: "Status" }, { layer: "status-text", kind: "TEXT", name: "Status text" },
  { layer: "title", kind: "TEXT", name: "Title" }, { layer: "caption-text", kind: "TEXT", name: "Caption" },
]);
MS.appendChild(rc);

// ---- Result actions: view · save · copy · compare | scale · format | download -----------------------------------------
const ra = box("Result actions", { component: true, dir: "row", gap: 2, pad: 4, radius: 999, fill: "bg/surface", stroke: "border/default", cross: "CENTER" });
await elevate(ra, "md");
for (const n of ["maximize-2", "bookmark", "copy", "columns-2"]) ra.appendChild(tb(n));
ra.appendChild(sep.createInstance());
ra.appendChild(tb(null, { label: "2x", chevron: true }));
ra.appendChild(tb(null, { label: "PNG", chevron: true }));
ra.appendChild(sep.createInstance());
ra.appendChild(inst(iconButton, { Type: "Primary", Size: "md" }, { Icon: IC.download.id }));
MS.appendChild(ra);
await slotify(ra, "Items");

// ---- Selection bar: count with clear, then bulk actions ---------------------------------------------------------------
const sb = box("Selection bar", { component: true, dir: "row", gap: 6, pad: 6, radius: 999, fill: "bg/surface", stroke: "border/default", cross: "CENTER" });
await elevate(sb);
{
  const count = box("count", { dir: "row", gap: 6, pad: [0, 10, 0, 14], radius: 999, fill: "bg/muted", cross: "CENTER", h: 32 });
  count.appendChild(await text("3 selected", "Paragraph/Small Medium", PL, "count-text"));
  count.appendChild(await ico("x", 14, PU, "clear"));
  sb.appendChild(count);
  sb.appendChild(sep.createInstance());
  sb.appendChild(tb("move", { label: "Move" }));
  sb.appendChild(tb("copy", { label: "Copy" }));
  sb.appendChild(tb("trash-2", { label: "Delete", danger: true }));
}
wire(sb, [{ layer: "count-text", kind: "TEXT", name: "Count" }]);
MS.appendChild(sb);
await slotify(sb, "Actions", { from: 2 });

// ---- board cards ------------------------------------------------------------------------------------------------------
const node = async (title, lines) => {
  const n = box("node", { gap: 8, pad: 14, radius: 12, fill: "bg/surface", stroke: "border/default", w: 200 });
  add(n, await text(title, "Paragraph/Small Medium", PL, "node-title"), { w: "fill" });
  for (const w of lines) add(n, box("line", { radius: 999, fill: "bg/muted" }), { w, h: 8 });
  return n;
};
const at = (parent, n, x, y) => {
  parent.appendChild(n);
  n.x = x;
  n.y = y;
  return n;
};
const c = await H.cursor();
const CARDS = [
  ["Live cursors", "Cursors with names · speech bubble · selection ring · presence pill", async (k) => {
    // free canvas: positioned layers (no auto layout), so nothing here is absolute in a flow
    const sc = figma.createFrame();
    sc.name = "canvas";
    sc.resize(640, 380);
    sc.fills = [solid("bg/canvas")];
    rad(sc, 16);
    sc.clipsContent = true;
    k.appendChild(sc);
    at(sc, inst(pp), 20, 20);
    at(sc, await node("Brief", [150, 120, 160]), 40, 120);
    const r = inst(ring, { Tone: "Success" }, { Name: "Maya" });
    const slot = r.findChild((n) => n.type === "SLOT");
    for (const kid of [...slot.children]) kid.remove();
    slot.appendChild(await node("Moodboard", [140, 170, 110]));
    at(sc, r, 340, 96);
    at(sc, inst(cursor, { Tone: "Info" }, { Name: "Ana" }), 250, 150);
    at(sc, inst(cursor, { Tone: "Warning" }, { Name: "Leo", Says: true, Message: "Let's move this up" }), 120, 270);
    at(sc, inst(cursor, { Tone: "Success" }, { Name: "Maya" }), 520, 250);
  }],
  ["Result card", "Render with status · caption · action pill", async (k) => {
    k.appendChild(rc.createInstance());
    k.appendChild(ra.createInstance());
  }],
  ["Selection bar", "Bulk actions over a checked list", async (k) => {
    const list = box("list", { w: 420, radius: 12, fill: "bg/surface", stroke: "border/default", clip: true });
    for (const [name, size, on, icon] of [
      ["brief-q4.pdf", "2.4 MB", true, "file-text"], ["moodboard.png", "8.1 MB", true, "image"], ["notes.md", "4 KB", false, "file-text"],
      ["contract.pdf", "310 KB", true, "file-text"], ["export.csv", "92 KB", false, "file"],
    ]) {
      const r = box("row", { dir: "row", gap: 10, pad: [10, 14], cross: "CENTER", fill: on ? "primary/subtle" : undefined });
      r.appendChild(inst(checkbox, { Checked: on ? "On" : "Off" }, { Label: false }));
      r.appendChild(await ico(icon, 16, PU, "file-icon"));
      add(r, await text(name, "Paragraph/Small Regular", PL, "file-name"), { w: "fill" });
      r.appendChild(await text(size, "Paragraph/Small Regular", PU, "file-size"));
      add(list, r, { w: "fill" });
    }
    k.appendChild(list);
    const place = box("bar-place", { dir: "row", align: "CENTER" });
    place.appendChild(sb.createInstance());
    add(k, place, { w: "fill" });
  }],
];
for (const [caption, sub, fill] of CARDS) {
  const k = await card(null, caption, sub);
  await fill(k.card);
  await burst(c, k.wrap);
}
c.done();
return Object.fromEntries([cursor, pp, ring, rc, ra, sb].map((m) => [m.name, `${Math.round(m.width)}x${Math.round(m.height)}`]));
