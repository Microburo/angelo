// CUI "Canvas and bars" (docs/components-more.md), part 1: Grouped toolbar, Format bar (with its text style menu),
// Canvas controls. Floating bars are drawn in flow; the CUI corner flyout marks become a chevron.
const NEW = ["Toolbar button", "Toolbar separator", "Grouped toolbar", "Format style menu", "Format bar", "Canvas controls"];
for (const n of NEW) setNamed(n)?.remove();

const ICONS = [
  "sparkles", "undo-2", "redo-2", "move", "square-pen", "type", "bold", "italic", "underline", "link", "align-left", "list",
  "trash-2", "ellipsis", "chevron-down", "check", "plus", "minus", "scan", "eye", "layers",
];
const IC = {};
for (const n of ICONS) IC[n] = await H.icon(n, ICON);
const MS = rootNamed(MASTERS);
const keycap = setNamed("Keycap");
const PL = "text/primary", PU = "text/secondary", PH = "text/placeholder";
const elevate = async (n, s = "lg") => n.setEffectStyleIdAsync(ES[`Elevation/${s}`].id);
const spacer = () => box("spacer");

// ---- Toolbar button: icon, label, chevron; Selected (bg/muted) × Tone (Danger = error ink) -----------------------------
const tbtn = await variants("Toolbar button", { Tone: ["Default", "Danger"], Selected: ["Off", "On"] }, async (p) => {
  const ink = p.Tone === "Danger" ? "feedback/error/default" : PL;
  const b = box("Toolbar button", { component: true, dir: "row", gap: 6, pad: [0, 10], radius: "item", align: "CENTER", cross: "CENTER", h: CTRL, fill: p.Selected === "On" ? "bg/muted" : undefined });
  num(b, "minWidth", CTRL);
  b.appendChild(await ico("square-pen", 18, ink, "icon"));
  b.appendChild(await text("Label", "Paragraph/Small Medium", ink, "label"));
  b.appendChild(await ico("chevron-down", 14, p.Tone === "Danger" ? ink : PU, "chevron"));
  return b;
}, { cols: 2 });
wire(tbtn, [
  { layer: "icon", kind: "BOOLEAN", name: "Icon" },
  { layer: "icon", kind: "SWAP", name: "Icon swap", def: IC["square-pen"].id },
  { layer: "label", kind: "BOOLEAN", name: "Label", def: false },
  { layer: "label", kind: "TEXT", name: "Label text" },
  { layer: "chevron", kind: "BOOLEAN", name: "Chevron", def: false },
]);
// icon-only by default; tb("bold", { on, danger, label, chevron })
const tb = (icon, o = {}) => inst(tbtn, { Selected: o.on ? "On" : "Off", Tone: o.danger ? "Danger" : "Default" }, {
  Icon: !!icon, ...(icon ? { "Icon swap": IC[icon].id } : {}), Label: !!o.label, ...(o.label ? { "Label text": o.label } : {}), Chevron: !!o.chevron,
});

const sep = box("Toolbar separator", { component: true, fill: "border/default", w: 1, h: 24 });
MS.appendChild(sep);

// ---- Grouped toolbar: pill of groups (history · inset tool radio · format) + primary action; Folded ends with More ----
const group = (name) => box(name, { dir: "row", gap: 2, pad: 4, radius: 999, fill: "bg/surface", stroke: "border/default", cross: "CENTER" });
const gtb = await variants("Grouped toolbar", { Layout: ["Full", "Folded"] }, async (p) => {
  const t = box("Grouped toolbar", { component: true, dir: "row", gap: 6, pad: 6, radius: 999, fill: "bg/subtle", stroke: "border/default", cross: "CENTER" });
  const hist = group("history");
  for (const n of ["undo-2", "redo-2"]) hist.appendChild(tb(n));
  t.appendChild(hist);
  const tools = group("tools");
  const track = box("tool-radio", { dir: "row", gap: 2, pad: 3, radius: 999, fill: "bg/muted", cross: "CENTER" });
  for (const n of ["move", "square-pen", "type"]) {
    const i = tb(n);
    if (n === "move") {
      i.fills = [solid("bg/surface")];
      await elevate(i, "sm");
    }
    track.appendChild(i);
  }
  tools.appendChild(track);
  t.appendChild(tools);
  const fmt = group("format");
  if (p.Layout === "Full") for (const n of ["bold", "italic", "underline", "link"]) fmt.appendChild(tb(n));
  else fmt.appendChild(tb("ellipsis"));
  t.appendChild(fmt);
  const ai = box("primary", { dir: "row", gap: 6, pad: [0, 16, 0, 12], radius: 999, fill: "bg/inverse", cross: "CENTER", h: CTRL + 8 });
  ai.appendChild(await ico("sparkles", 18, "text/on-primary", "primary-icon"));
  ai.appendChild(await text("Ask AI", "Paragraph/Small Medium", "text/on-primary", "primary-label"));
  t.appendChild(ai);
  return t;
}, { cols: 1 });
wire(gtb, [{ layer: "primary-label", kind: "TEXT", name: "Action" }]);
await slotify(gtb, "Groups", { from: 0, to: 3 });

// ---- Format style menu: text styles shown in their own style, current checked; footer with the shortcut -------------
const fsm = box("Format style menu", { component: true, w: 260, pad: 6, gap: 2, radius: "panel", fill: "bg/surface", stroke: "border/default" });
await elevate(fsm);
for (const [label, style, on] of [
  ["Title", "Display/3"], ["Header", "Display/4", true], ["Subtitle", "Paragraph/Large Medium"], ["Normal text", "Paragraph/Medium Regular"],
]) {
  const r = box("style-row", { dir: "row", gap: 8, pad: [6, 10], radius: "item", cross: "CENTER", fill: on ? "bg/muted" : undefined });
  add(r, await text(label, style, PL, "style-name"), { w: "fill" });
  const ck = await ico("check", 16, PL, "check");
  ck.visible = !!on;
  r.appendChild(ck);
  add(fsm, r, { w: "fill" });
}
add(fsm, box("divider", { fill: "border/default" }), { w: "fill", h: 1 });
{
  const f = box("footer", { dir: "row", gap: 4, pad: [8, 10], cross: "CENTER" });
  add(f, await text("Text options", "Paragraph/Small Regular", PU, "footer-label"), { w: "fill" });
  for (const k of ["Ctrl", "Alt", "0"]) f.appendChild(inst(keycap, {}, { Key: k }));
  add(fsm, f, { w: "fill" });
}
MS.appendChild(fsm);
await slotify(fsm, "Items", { from: 0, to: 4 });

// ---- Format bar: color · bold underline link · size and style · alignment and list · delete and more ------------------
const fbar = box("Format bar", { component: true, dir: "row", gap: 4, pad: 4, radius: 999, fill: "bg/surface", stroke: "border/default", cross: "CENTER" });
await elevate(fbar, "md");
{
  const swatch = box("color", { dir: "row", gap: 4, pad: [0, 8], radius: "item", cross: "CENTER", h: CTRL });
  add(swatch, box("swatch", { radius: 999, fill: "primary/default", stroke: "border/strong" }), { w: 18, h: 18 });
  swatch.appendChild(await ico("chevron-down", 14, PU, "chevron"));
  fbar.appendChild(swatch);
  fbar.appendChild(sep.createInstance());
  fbar.appendChild(tb("bold", { on: true }));
  fbar.appendChild(tb("underline"));
  fbar.appendChild(tb("link"));
  fbar.appendChild(sep.createInstance());
  fbar.appendChild(tb(null, { label: "44", chevron: true }));
  fbar.appendChild(tb(null, { label: "Header", chevron: true, on: true }));
  fbar.appendChild(sep.createInstance());
  fbar.appendChild(tb("align-left", { chevron: true }));
  fbar.appendChild(tb("list", { chevron: true }));
  fbar.appendChild(sep.createInstance());
  fbar.appendChild(tb("trash-2", { danger: true }));
  fbar.appendChild(tb("ellipsis"));
}
MS.appendChild(fbar);
await slotify(fbar, "Items");

// ---- Canvas controls: vertical rail, zoom in · level · zoom out · fit · visibility · layers ----------------------------
const cc = box("Canvas controls", { component: true, gap: 2, pad: 4, radius: 999, fill: "bg/surface", stroke: "border/default", cross: "CENTER" });
await elevate(cc, "md");
cc.appendChild(tb("plus"));
{
  const z = box("zoom-level", { dir: "row", align: "CENTER", cross: "CENTER", w: CTRL, h: 24 });
  z.appendChild(await text("100%", "Paragraph/Mini Medium", PU, "zoom"));
  cc.appendChild(z);
}
cc.appendChild(tb("minus"));
add(cc, box("divider", { fill: "border/default" }), { w: 24, h: 1 });
cc.appendChild(tb("scan"));
cc.appendChild(tb("eye", { on: true }));
cc.appendChild(tb("layers"));
MS.appendChild(cc);
wire(cc, [{ layer: "zoom", kind: "TEXT", name: "Zoom" }]);
await slotify(cc, "Items");

// ---- board cards ------------------------------------------------------------------------------------------------------
const c = await H.cursor();
const CARDS = [
  ["Grouped toolbar", "Groups in one pill · inset tool radio · primary action · folded", async (k) => {
    for (const L of ["Full", "Folded"]) k.appendChild(inst(gtb, { Layout: L }));
  }],
  ["Format bar", "Floating text bar · style menu open on Header", async (k) => {
    k.appendChild(fbar.createInstance());
    const place = box("menu-place", { pad: [0, 0, 0, 236] });
    place.appendChild(fsm.createInstance());
    k.appendChild(place);
  }],
  ["Canvas controls", "Zoom · fit · visibility · layers", async (k) => {
    k.appendChild(cc.createInstance());
  }],
];
for (const [caption, sub, fill] of CARDS) {
  const k = await card(null, caption, sub);
  await fill(k.card);
  await burst(c, k.wrap);
}
c.done();
return Object.fromEntries([tbtn, sep, gtb, fsm, fbar, cc].map((m) => [m.name, `${Math.round(m.width)}x${Math.round(m.height)}`]));
