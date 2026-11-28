// CUI "Dependency graph" (docs/components-more.md): layered tiles joined by arrowed edges. Selecting a tile lights
// its dependencies and dependents (strong ink) and dims the rest. Needs 41-node-editor (Node canvas not used: plain board).
const NEW = ["Graph tile", "Graph edge"];
for (const n of NEW) setNamed(n)?.remove();

const PL = "text/primary", PU = "text/secondary";
const TONE = { Primary: "primary/default", Success: "feedback/success/default", Warning: "feedback/warning/default", Info: "feedback/info/default", Neutral: "icon/default" };

// ---- Graph tile: tone dot · name · detail; Default (strong border), Selected (2 px ink), Dimmed (faded) ---------------
const tile = await variants("Graph tile", { State: ["Default", "Selected", "Dimmed"], Tone: Object.keys(TONE) }, async (p) => {
  const sel = p.State === "Selected", dim = p.State === "Dimmed";
  const k = box("Graph tile", { component: true, dir: "row", gap: 10, pad: [10, 14, 10, 12], radius: 8, fill: "bg/surface", stroke: sel ? PL : dim ? "border/default" : "border/strong", sw: sel ? 2 : 1 });
  const dw = box("dot-place", { pad: [6, 0, 0, 0] });
  add(dw, box("dot", { radius: 999, fill: TONE[p.Tone] }), { w: 8, h: 8 });
  k.appendChild(dw);
  const t = box("texts", { gap: 0 });
  t.appendChild(await text("package", "Paragraph/Small Medium", PL, "name"));
  t.appendChild(await text("detail", "Paragraph/Small Regular", PU, "detail"));
  k.appendChild(t);
  if (dim) {
    dw.opacity = 0.45;
    t.opacity = 0.45;
  }
  return k;
}, { cols: 5 });
wire(tile, [
  { layer: "name", kind: "TEXT", name: "Name" },
  { layer: "detail", kind: "BOOLEAN", name: "Detail" },
  { layer: "detail", kind: "TEXT", name: "Detail text" },
]);

// ---- Graph edge: bezier with an arrowhead on the target end; Lit (ink 2) or Dimmed (border 1.5) × Direction ------------
async function curve(w, h, up, paint, sw) {
  const v = figma.createVector();
  v.name = "curve";
  await v.setVectorNetworkAsync({
    vertices: [{ x: 0, y: up ? h : 0 }, { x: w, y: up ? 0 : h, strokeCap: "ARROW_EQUILATERAL" }],
    segments: [{ start: 0, end: 1, tangentStart: { x: w / 2, y: 0 }, tangentEnd: { x: -w / 2, y: 0 } }],
    regions: [],
  });
  v.fills = [];
  v.strokes = [solid(paint)];
  v.strokeWeight = sw;
  v.constraints = { horizontal: "SCALE", vertical: "SCALE" };
  return v;
}
const edge = await variants("Graph edge", { State: ["Lit", "Dimmed"], Direction: ["Down", "Up"] }, async (p) => {
  const k = box("Graph edge", { component: true });
  k.layoutMode = "NONE";
  k.resize(160, 64);
  const lit = p.State === "Lit";
  k.appendChild(await curve(160, 64, p.Direction === "Up", lit ? PL : "border/strong", lit ? 2 : 1.5));
  return k;
}, { cols: 2 });

// ---- board card: build graph, "ui" selected ---------------------------------------------------------------------------
const at = (parent, n, x, y) => {
  parent.appendChild(n);
  n.x = x;
  n.y = y;
  return n;
};
const rel = (scene, n) => ({ x: n.absoluteTransform[0][2] - scene.absoluteTransform[0][2], y: n.absoluteTransform[1][2] - scene.absoluteTransform[1][2] });
const link = (scene, a, b, lit) => {
  const pa = rel(scene, a), pb = rel(scene, b);
  const p = { x: pa.x + a.width, y: pa.y + a.height / 2 }, q = { x: pb.x - 2, y: pb.y + b.height / 2 };
  const w = inst(edge, { State: lit ? "Lit" : "Dimmed", Direction: q.y >= p.y ? "Down" : "Up" });
  scene.insertChild(0, w);
  w.resize(Math.max(q.x - p.x, 1), Math.max(Math.abs(q.y - p.y), 1));
  w.x = p.x;
  w.y = Math.min(p.y, q.y);
};

const c = await H.cursor();
const k = await card(null, "Dependency graph", "Layered tiles · arrowed edges · selection lights its links, dims the rest");
{
  const sc = figma.createFrame();
  sc.name = "graph";
  sc.resize(820, 340);
  sc.fills = [solid("bg/subtle")];
  stroke(sc, "border/default", 1);
  rad(sc, 16);
  sc.clipsContent = true;
  k.card.appendChild(sc);
  const T = {};
  for (const [id, state, tone, detail, x, y] of [
    ["app", "Default", "Info", "executable", 32, 146],
    ["ui", "Selected", "Primary", "libcui.a", 220, 64],
    ["net", "Dimmed", "Info", "http client", 220, 146],
    ["storage", "Dimmed", "Success", "sqlite", 220, 228],
    ["render", "Default", "Primary", "software, OpenGL", 420, 24],
    ["text", "Default", "Primary", "fonts, shaping", 420, 120],
    ["tls", "Dimmed", "Warning", "mbedtls", 420, 216],
    ["platform", "Default", "Primary", "X11, Win32, Cocoa", 630, 84],
    ["zlib", "Dimmed", "Neutral", null, 650, 206],
  ]) {
    T[id] = at(sc, inst(tile, { State: state, Tone: tone }, detail ? { Name: id, "Detail text": detail } : { Name: id, Detail: false }), x, y);
  }
  for (const [a, b, lit] of [
    ["app", "ui", true], ["ui", "render", true], ["ui", "text", true], ["ui", "platform", true],
    ["app", "net"], ["app", "storage"], ["net", "tls"], ["net", "zlib"], ["storage", "zlib"], ["text", "zlib"], ["render", "platform"],
  ]) link(sc, T[a], T[b], lit);
}
await burst(c, k.wrap);
c.done();
return Object.fromEntries([tile, edge].map((m) => [m.name, `${Math.round(m.width)}x${Math.round(m.height)}`]));
