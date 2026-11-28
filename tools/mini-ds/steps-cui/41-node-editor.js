// CUI "Node editor" (docs/components-more.md): graph node with typed ports, bezier wire, dotted canvas.
// Ports sit inset on the node edge (in flow, no absolute dot). The scene reuses Live cursor and Canvas controls (38, 39).
const NEW = ["Node port", "Graph node", "Wire", "Node canvas"];
for (const n of NEW) setNamed(n)?.remove();

const MS = rootNamed(MASTERS);
const cursor = setNamed("Live cursor");
const ccMaster = MS.findChild((n) => n.name === "Canvas controls");
const PL = "text/primary", PU = "text/secondary", ON = "text/on-primary";
const elevate = async (n, s = "sm") => n.setEffectStyleIdAsync(ES[`Elevation/${s}`].id);
const PIN = { Primary: "primary/default", Success: "feedback/success/default", Warning: "feedback/warning/default", Neutral: "icon/default" };

// ---- Node port: dot (filled when linked, ring when free) + label; In = dot left, Out = dot right ------------------------
const port = await variants("Node port", { Side: ["In", "Out"], Linked: ["On", "Off"], Tone: Object.keys(PIN) }, async (p) => {
  const out = p.Side === "Out";
  const k = box("Node port", { component: true, dir: "row", gap: 8, pad: out ? [0, 10, 0, 14] : [0, 14, 0, 10], cross: "CENTER", align: out ? "MAX" : "MIN", w: 200, h: 28 });
  const dot = box("dot", { radius: 999, fill: p.Linked === "On" ? PIN[p.Tone] : "bg/surface", stroke: p.Linked === "On" ? undefined : PIN[p.Tone], sw: 2, w: 10, h: 10 });
  const label = await text(out ? "Output" : "Input", "Paragraph/Small Regular", PU, "label");
  if (out) k.appendChild(label);
  k.appendChild(dot);
  if (!out) k.appendChild(label);
  return k;
}, { cols: 4 });
wire(port, [{ layer: "label", kind: "TEXT", name: "Label" }]);

// ---- Graph node: halo (tinted when selected) › card: title · divider · Ports slot · body; optional name flag ---------
const gnode = await variants("Graph node", { Selected: ["Off", "On"] }, async (p) => {
  const on = p.Selected === "On";
  const k = box("Graph node", { component: true, w: 248 });
  const flag = box("flag", { dir: "row", pad: [2, 8], fill: "primary/default" });
  num(flag, "topLeftRadius", 4, "radius");
  num(flag, "topRightRadius", 4, "radius");
  flag.appendChild(await text("Paul", "Paragraph/Mini Medium", ON, "name"));
  const fl = box("flag-place", { pad: [0, 0, 0, 16] });
  fl.appendChild(flag);
  k.appendChild(fl);
  const halo = box("halo", { pad: 4, radius: 16, fill: on ? "primary/subtle" : undefined });
  const c = box("card", { radius: 12, fill: "bg/surface", stroke: on ? "primary/default" : "border/default", sw: on ? 2 : 1 });
  await elevate(c, "sm");
  const head = box("header", { dir: "row", pad: [10, 14], cross: "CENTER" });
  add(head, await text("Node", "Paragraph/Small Medium", PL, "title"), { w: "fill" });
  add(c, head, { w: "fill" });
  add(c, box("divider", { fill: on ? "primary/default" : "border/default" }), { w: "fill", h: 1 });
  const ports = box("ports", { pad: [6, 0] });
  for (const [side, label] of [["Out", "Output"], ["In", "Input"]]) add(ports, inst(port, { Side: side }, { Label: label }), { w: "fill" });
  add(c, ports, { w: "fill" });
  const body = box("body", { pad: [0, 14, 12, 14] });
  add(body, await text("Settings and preview", "Paragraph/Small Regular", PU, "body-text"), { w: "fill" });
  add(c, body, { w: "fill" });
  add(halo, c, { w: "fill" });
  add(k, halo, { w: "fill" });
  return k;
});
wire(gnode, [
  { layer: "flag-place", kind: "BOOLEAN", name: "Flag", def: false },
  { layer: "name", kind: "TEXT", name: "Name" },
  { layer: "title", kind: "TEXT", name: "Title" },
  { layer: "body", kind: "BOOLEAN", name: "Body" },
  { layer: "body-text", kind: "TEXT", name: "Body text" },
]);
await slotify(gnode, "Ports", { frame: "ports" });

// ---- Wire: horizontal-tangent bezier, scales with the instance; Direction picks which end is higher ---------------------
async function curve(w, h, up, paint, sw, arrow) {
  const v = figma.createVector();
  v.name = "curve";
  await v.setVectorNetworkAsync({
    vertices: [{ x: 0, y: up ? h : 0 }, { x: w, y: up ? 0 : h, ...(arrow ? { strokeCap: "ARROW_EQUILATERAL" } : {}) }],
    segments: [{ start: 0, end: 1, tangentStart: { x: w / 2, y: 0 }, tangentEnd: { x: -w / 2, y: 0 } }],
    regions: [],
  });
  v.fills = [];
  v.strokes = [solid(paint)];
  v.strokeWeight = sw;
  v.constraints = { horizontal: "SCALE", vertical: "SCALE" };
  return v;
}
const freeComp = (name, w, h) => {
  const k = box(name, { component: true });
  k.layoutMode = "NONE";
  k.resize(w, h);
  return k;
};
const wireSet = await variants("Wire", { Tone: Object.keys(PIN), Direction: ["Down", "Up"] }, async (p) => {
  const k = freeComp("Wire", 160, 64);
  k.appendChild(await curve(160, 64, p.Direction === "Up", PIN[p.Tone], 2, false));
  return k;
}, { cols: 2 });

// ---- Node canvas: dotted background (one vector of 2 px dots, 20 px pitch), clipped to the frame ------------------------
const nc = freeComp("Node canvas", 760, 440);
nc.fills = [solid("bg/subtle")];
nc.clipsContent = true;
rad(nc, 16);
stroke(nc, "border/default", 1);
{
  let d = "";
  for (let y = 10; y < 800; y += 20) for (let x = 10; x < 1200; x += 20) d += `M ${x} ${y} L ${x + 2} ${y} L ${x + 2} ${y + 2} L ${x} ${y + 2} Z `;
  const dots = figma.createVector();
  dots.name = "dots";
  dots.vectorPaths = [{ windingRule: "NONZERO", data: d.trim() }];
  dots.fills = [solid("border/strong")];
  dots.strokes = [];
  nc.appendChild(dots);
}
MS.appendChild(nc);

// ---- board card: the flow from the brief (Positive / Negative → Generate, Paul's selection, Kate and Mario) -------------
const at = (parent, n, x, y) => {
  parent.appendChild(n);
  n.x = x;
  n.y = y;
  return n;
};
const centre = (scene, n) => ({
  x: n.absoluteTransform[0][2] - scene.absoluteTransform[0][2] + n.width / 2,
  y: n.absoluteTransform[1][2] - scene.absoluteTransform[1][2] + n.height / 2,
});
// wire instance from an Out dot to an In dot
const link = (scene, set, a, b, variant) => {
  const p = centre(scene, a.findOne((n) => n.name === "dot"));
  const q = centre(scene, b.findOne((n) => n.name === "dot"));
  const w = inst(set, { ...variant, Direction: q.y >= p.y ? "Down" : "Up" });
  scene.appendChild(w); // over the nodes: the dots sit inset, a wire under the card would stop at its edge
  w.resize(Math.max(q.x - p.x, 1), Math.max(Math.abs(q.y - p.y), 1));
  w.x = p.x;
  w.y = Math.min(p.y, q.y);
  return w;
};
const graphNode = (variant, props, ports) => {
  const g = inst(gnode, variant, props);
  const slot = g.findOne((n) => n.type === "SLOT");
  for (const kid of [...slot.children]) kid.remove();
  const made = ports.map(([side, label, linked]) => {
    const p = inst(port, { Side: side, Linked: linked ? "On" : "Off" }, { Label: label });
    slot.appendChild(p);
    p.layoutSizingHorizontal = "FILL";
    return p;
  });
  return { g, ports: made };
};

const c = await H.cursor();
const k = await card(null, "Node editor", "Nodes with typed ports · wires · selection · live cursors");
{
  const sc = figma.createFrame();
  sc.name = "canvas";
  sc.resize(760, 440);
  sc.fills = [];
  sc.clipsContent = true;
  rad(sc, 16);
  k.card.appendChild(sc);
  at(sc, nc.createInstance(), 0, 0);
  const pos = graphNode({}, { Title: "Positive", "Body text": "A black bear, minimalist style, soft gradients" }, [["Out", "Conditioning", true]]);
  const neg = graphNode({}, { Title: "Negative", "Body text": "No text, no people" }, [["Out", "Conditioning", true]]);
  const gen = graphNode({ Selected: "On" }, { Title: "Generate", Flag: true, Name: "Paul", "Body text": "Steps 30 · dpm++ 2M" },
    [["Out", "Image", false], ["In", "Prompt", true], ["In", "Avoid", true]]);
  at(sc, pos.g, 36, 28);
  at(sc, neg.g, 36, 248);
  at(sc, gen.g, 392, 96);
  link(sc, wireSet, pos.ports[0], gen.ports[1], { Tone: "Primary" });
  link(sc, wireSet, neg.ports[0], gen.ports[2], { Tone: "Primary" });
  if (ccMaster) at(sc, ccMaster.createInstance(), 696, 70);
  at(sc, inst(cursor, { Tone: "Primary" }, { Name: "Paul" }), 628, 58);
  at(sc, inst(cursor, { Tone: "Success" }, { Name: "Kate", Says: true, Message: "Bumping steps to 40" }), 470, 330);
  at(sc, inst(cursor, { Tone: "Warning" }, { Name: "Mario" }), 250, 200);
}
await burst(c, k.wrap);
c.done();
return Object.fromEntries([port, gnode, wireSet, nc].map((m) => [m.name, `${Math.round(m.width)}x${Math.round(m.height)}`]));
