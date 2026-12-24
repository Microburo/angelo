// The plugin's own code under a fake `figma`: what Undo puts back, what a stuck script blocks,
// what a read prints. Bundles plugin/src into a temp folder; Figma is not needed.
//
//   node tests/plugin.mjs

import * as esbuild from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeFigma, sessionOf } from "./fake-figma.mjs";
import * as fake from "./fake-nodes.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "plugin/src");
const OUT = mkdtempSync(join(tmpdir(), "angelo-plugin-"));
process.on("exit", () => rmSync(OUT, { recursive: true, force: true }));

const results = [];
const check = (name, pass, detail = "") => {
  results.push(!!pass);
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${!pass && detail ? `  (${detail})` : ""}`);
};
const j = (v) => JSON.stringify(v);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const refused = async (run) => {
  try {
    await run();
    return "";
  } catch (e) {
    return e.message || String(e);
  }
};

const virtual = (name, contents) => ({
  name,
  setup(build) {
    build.onResolve({ filter: new RegExp(`^virtual:${name}$`) }, (a) => ({ path: a.path, namespace: name }));
    build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: "js" }));
  },
});
const common = { bundle: true, target: "node18", logLevel: "warning", plugins: [virtual("lucide", `export default "{}";`), virtual("kit", `export default "[]";`)] };
const entry = [
  `export { applyOps } from "./write/apply";`,
  `export { RevertLog, applyPatch } from "./write/patch";`,
  `export { runExec } from "./exec";`,
  `export { revOf } from "./serialize/rev";`,
  `export { Legend } from "./serialize/legend";`,
  `export { detailLine } from "./serialize/node";`,
  `export { readRoots, expandChunk } from "./serialize/tree";`,
  `export { buildManifest } from "./serialize/manifest";`,
  `export { checkProps, validate } from "./angelo/validate";`,
  `export { parse } from "./angelo/parse";`,
  `export { emit } from "./angelo/emit";`,
  `export { slug, quote } from "./serialize/format";`,
  `export { applyProps, preflight, WRITABLE_KEYS } from "./write/props";`,
].join("\n");
await Promise.all([
  esbuild.build({ ...common, stdin: { contents: entry, resolveDir: SRC, loader: "ts" }, outfile: join(OUT, "lib.mjs"), format: "esm" }),
  esbuild.build({ ...common, entryPoints: [join(SRC, "code.ts")], outfile: join(OUT, "code.cjs"), format: "iife" }),
]);
const lib = await import(pathToFileURL(join(OUT, "lib.mjs")).href);

const RED = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 }, opacity: 1 }];
const look = (t) => j(t.getStyledTextSegments(["fontName", "fontSize", "fills", "fillStyleId", "textCase", "textDecoration", "letterSpacing", "lineHeight", "textStyleId", "hyperlink"]));

function world() {
  const env = makeFigma();
  globalThis.figma = env.figma;
  return env;
}

async function undoText() {
  const { make } = world();
  const frame = make.frame("Card");
  const hello = make.text("Title", "Hello World", {}, frame);
  hello.setRangeFills(0, 5, RED);
  hello.setRangeTextCase(0, 5, "UPPER");
  hello.setRangeHyperlink(6, 11, { type: "URL", value: "https://example.com" });
  hello.setRangeTextDecoration(6, 11, "UNDERLINE");
  const before = look(hello);
  const set = { op: "set", id: hello.id, props: { fill: "#00FF00", case: "lower", deco: "none" } };

  let out = await lib.applyOps({ quiet: true, revert: true, ops: [set] }, await sessionOf(lib, [frame, hello]));
  check("text: the write changed the colours and the case", look(hello) !== before);
  await lib.applyPatch(out.revert || {});
  check("text: Undo gives each range its colour, case, underline and link back", look(hello) === before, look(hello));

  const failed = await refused(async () => lib.applyOps({ quiet: true, ops: [set, { op: "set", id: frame.id, props: { wh: "0x0" } }] }, await sessionOf(lib, [frame, hello])));
  check("text: a batch that fails leaves the mixed text as it was", !!failed && look(hello) === before, failed);

  const sized = make.text("Price", "Hello World", {}, frame);
  sized.setRangeFontSize(6, 11, 24);
  const long = look(sized);
  out = await lib.applyOps({ quiet: true, revert: true, ops: [{ op: "set", id: sized.id, props: { text: '"Hi"' } }] }, await sessionOf(lib, [frame, sized]));
  await lib.applyPatch(out.revert || {});
  check("text: Undo of a shorter text gives the words and their sizes back", sized.characters === "Hello World" && look(sized) === long, look(sized));

  const brand = make.paintStyle("Brand");
  const styled = make.text("Styled", "Hello World", {}, frame);
  await styled.setRangeFillStyleIdAsync(0, 5, brand.id);
  const linked = look(styled);
  out = await lib.runExec(`const t = await figma.getNodeByIdAsync("${styled.id}"); await t.setRangeFillStyleIdAsync(0, 5, ""); t.fills = []; return 1`, undefined, true, true);
  await lib.applyPatch(out.revert || {});
  check("text: Undo links a colour style of a range again", look(styled) === linked, look(styled));
}

async function undoRemoved() {
  const { make, figma } = world();
  const card = make.frame("Card");
  const old = make.rect("Old", card);
  let out = await lib.runExec(
    `const old = await figma.getNodeByIdAsync("${old.id}"); const r = figma.createRectangle(); r.name = "New"; old.parent.appendChild(r); old.remove(); return r.id`,
    undefined, true, true
  );
  await lib.applyPatch(out.revert || {});
  check("removed layer: Undo keeps its replacement instead of losing both", card.children.map((c) => c.name).join() === "New", card.children.map((c) => c.name).join());
  check("removed layer: the reply says Undo cannot bring it back", (out.undoGap || "").includes(`#${old.id}`), out.undoGap);

  const a = make.vector("A", card);
  const b = make.vector("B", card);
  out = await lib.runExec(`const a = await figma.getNodeByIdAsync("${a.id}"); const b = await figma.getNodeByIdAsync("${b.id}"); figma.flatten([a, b]); return 1`, undefined, true, true);
  await lib.applyPatch(out.revert || {});
  check("removed layer: Undo of a flatten keeps the shape", card.children.some((c) => c.name === "Vector"));

  const only = make.frame("Only");
  out = await lib.runExec(`const f = await figma.getNodeByIdAsync("${only.id}"); const r = figma.createRectangle(); f.appendChild(r); return 1`, undefined, true, true);
  await lib.applyPatch(out.revert || {});
  check("added layer: Undo still takes it away when nothing was removed", only.children.length === 0 && !out.undoGap);

  const box = make.frame("Box");
  const kid = make.rect("Kid", box);
  out = await lib.runExec(`const b = await figma.getNodeByIdAsync("${box.id}"); const f = figma.createFrame(); f.name = "Wrap"; f.appendChild(b.children[0]); b.remove(); return 1`, undefined, true, true);
  const undone = await lib.applyPatch(out.revert || {});
  check("removed frame: a layer moved out of it survives Undo, without an error", !kid.removed && kid.parent && !undone.missing.length && !undone.errors.length, j(undone));
  void figma;
}

// what scripts really pass to H, seen in 14 days of failed execs
async function helpers() {
  world();
  const run = (code) => lib.runExec(code, undefined, true);
  let out = await run(`return [H.hex({ r: 1, g: 0.5, b: 0, a: 1 }), H.hex(H.hex("#1A2B3C")), H.solid({ r: 1, g: 0, b: 0 }).color.r]`);
  check("H.hex: a Figma colour gives its hex text back, H.solid takes one too", j(out.value) === j(["#FF8000", "#1A2B3C", 1]), out.error || j(out.value));
  out = await run(`await figma.loadFontAsync({ family: "Inter", style: "Regular" }); const t = await H.text("Hi", { font: "Inter", style: "Bold", textStyle: null }); return t.fontName`);
  check("H.text: `font` as a family name goes with `style`", j(out.value) === j({ family: "Inter", style: "Bold" }), out.error || j(out.value));
  for (const call of ["await H.shot(null)", `H.find(null, "A")`, `H.findAll(undefined, "A")`, "await H.loadFonts(null)"]) {
    out = await run(`return ${call}`);
    check(`${call.replace("await ", "")}: says the layer is missing`, /^H\.\w+: no layer given/.test(out.error || ""), out.error);
  }
}

async function stuck() {
  const { make } = world();
  const rect = make.rect("Box");
  const code = `const n = await figma.getNodeByIdAsync("${rect.id}"); n.name = "Changed"; await new Promise(() => {}); return 1`;
  const out = await Promise.race([lib.runExec(code, undefined, true, true, "main", undefined, 60), wait(1500)]);
  check("stuck script: the plugin gives up on it and says so", !!out && /still/.test(out.error || ""), j(out));
  check("stuck script: what it changed before can still be undone", !!out && !!out.revert && j(out.revert).includes("Box"));
  const quick = await lib.runExec("return 7", undefined, true, false, "main", undefined, 60);
  check("stuck script: the next one runs", quick.value === 7);
}

async function handlers() {
  const env = world();
  globalThis.__html__ = "";
  const box = env.make.rect("Box");
  createRequire(import.meta.url)(join(OUT, "code.cjs"));
  const call = async (id, method, params = {}) => {
    env.figma.ui.onmessage({ kind: "rpc", request: { id, method, params } });
    for (const end = Date.now() + 8000; Date.now() < end; await wait(10)) {
      const found = env.posted.find((m) => m.kind === "rpc" && m.response.id === id);
      if (found) return found.response;
    }
    return null;
  };
  const hung = call("1", "exec", { code: "await new Promise(() => {})", quiet: true, deadline: 80 });
  const after = await call("2", "read", { target: box.id, quiet: true });
  check("stuck script: a read sent after it is answered", !!after && after.ok, j(after));
  check("stuck script: its own call gets an error", /still/.test(((await hung)?.result || {}).error || ""));
  const other = env.make.rect("Other");
  const two = await call("3", "read", { target: `${box.id}, ${other.id}`, quiet: true });
  check("read: several ids in one call", !!two?.ok && two.result.angelo.includes(`#${box.id}`) && two.result.angelo.includes(`#${other.id}`) && two.result.nodes === 2, j(two));
  const listed = await call("4", "read", { target: [box.id, other.id, box.id], quiet: true });
  check("read: a list of ids, each read once", !!listed?.ok && listed.result.nodes === 2, j(listed));
}

async function labels() {
  const { make } = world();
  const first = make.paintStyle("Brand/Primary");
  const second = make.paintStyle("Brand / primary");
  const legend = new lib.Legend();
  // read order differs from the file's: the second style got the bare label
  legend.addStyle(second);
  legend.addStyle(first);
  const label = legend.styles.get(second.id).label;
  let out = await lib.runExec(`return (await H.style("${label}")).id`, undefined, true, false, "main", legend);
  check("style by name: a label means what the read showed", out.value === second.id, j(out));
  const color = make.variable("Accent", "COLOR");
  const size = make.variable("Accent", "FLOAT");
  out = await lib.runExec(`return (await H.variable("n.accent")).id`, undefined, true);
  check("variable by name: the exact label wins", out.value === size.id, j(out));
  out = await lib.runExec(`return (await H.variable("Accent")).id`, undefined, true);
  check("variable by name: an ambiguous name is refused, with the labels", /c\.accent/.test(out.error || "") && /n\.accent/.test(out.error || ""), j(out));
  void color;
}

/** One node's line, and what the grammar says of it. */
async function line(node, legend = new lib.Legend()) {
  const detail = await lib.detailLine(node, legend);
  return [detail.line, ...detail.extra.map((x) => `  + ${x}`)].join("\n");
}
function grammar(text) {
  try {
    const doc = lib.parse(text);
    const problems = lib.validate(doc);
    if (problems.length) return problems.map((p) => p.message).join("; ");
    return lib.emit(doc).trim() === text.trim() ? "" : "not re-emitted the same";
  } catch (e) {
    return e.message;
  }
}

async function fingerprints() {
  fake.installFigma();
  const change = async (name, node, edit) => {
    const before = await lib.revOf(node);
    edit(node);
    check(`fingerprint: ${name}`, (await lib.revOf(node)) !== before);
  };
  const mixed = () => fake.text("T", "Hello World", { fills: fake.MIXED, letterSpacing: fake.MIXED }, [
    { characters: "Hello ", fills: [fake.RED], letterSpacing: { unit: "PIXELS", value: 0 } },
    { characters: "World", fills: [fake.BLUE], letterSpacing: { unit: "PIXELS", value: 2 } },
  ]);
  await change("a colour changed inside a mixed text", mixed(), (n) => (n.segments[1].fills = [fake.BLACK]));
  await change("a mixed text whose ranges moved", mixed(), (n) => {
    n.segments[0].characters = "Hell";
    n.segments[1].characters = "o World";
  });
  await change("a variable mode", fake.frame("F"), (n) => (n.explicitVariableModes = { "c:1": "m:2" }));
  await change("the spacing between wrapped lines", fake.frame("F", { layoutMode: "HORIZONTAL", layoutWrap: "WRAP" }), (n) => (n.counterAxisAlignContent = "SPACE_BETWEEN"));
  await change("the columns of a grid", fake.frame("F", { layoutMode: "GRID", gridRowCount: 2, gridColumnCount: 2 }), (n) => (n.gridColumnCount = 3));
  const vector = fake.rect("V", { vectorNetwork: { regions: [{ fills: [fake.RED] }] }, vectorPaths: [] });
  vector.type = "VECTOR";
  await change("the colour of a vector region", vector, (n) => (n.vectorNetwork = { regions: [{ fills: [fake.BLUE] }] }));
  const still = mixed();
  check("fingerprint: the same mixed text twice is the same", (await lib.revOf(still)) === (await lib.revOf(still)));
}

async function surface() {
  fake.installFigma();
  const long = fake.text("Body", "word ".repeat(400).trim());
  const small = fake.rect("Box", { fills: [fake.RED] });
  const page = fake.frame("Page", { fills: [fake.BLUE], topLeftRadius: 8, topRightRadius: 8, bottomRightRadius: 8, bottomLeftRadius: 8 }, [long, small]);
  let session = fake.newSession(lib, 300);
  let out = await lib.readRoots([page], session);
  check("read: a long text alone in its block keeps its words", out.tree.includes("word word") && out.tree.includes("font:"), out.tree.slice(0, 300));
  check("read: the tree still fits the grammar", !grammar(out.tree), grammar(out.tree));
  session = fake.newSession(lib, 300);
  out = await lib.readRoots([page], session, true);
  check("expand by id: the layer asked for shows its own fill and radius", /#1:\d+ "Page".*fill:#00F.*/.test(out.tree.split("\n")[0]) && out.tree.split("\n")[0].includes("r:8"), out.tree.split("\n")[0]);
  const chunk = [...session.chunks.values()][0];
  const added = fake.rect("Late");
  added.parent = page;
  page.children.push(added);
  const expanded = await lib.expandChunk(chunk, session);
  check("expand: a layer added since the read is named", expanded.text.includes(`#${added.id}`) && /since the read/.test(expanded.text), expanded.text);
  page.children.pop();
  check("expand: nothing said when nothing moved", !/since the read/.test((await lib.expandChunk(chunk, session)).text));
  check("expand: says whether it was cut", (await lib.expandChunk(chunk, session)).truncated === false);
}

async function layout() {
  fake.installFigma();
  const gapVar = { id: "v:1", name: "gap/none", resolvedType: "FLOAT", remote: false, variableCollectionId: "c:1", valuesByMode: { m: 0 } };
  const modeVar = { id: "v:2", name: "gap/row", resolvedType: "FLOAT", remote: false, variableCollectionId: "c:1", valuesByMode: { m: 8 } };
  fake.store.vars.set("v:1", gapVar);
  fake.store.vars.set("v:2", modeVar);
  fake.store.collections.set("c:1", { id: "c:1", name: "Theme", modes: [{ modeId: "m", name: "Light" }, { modeId: "d", name: "Dark" }], defaultModeId: "m" });
  const row = (extra) => fake.frame("F", { layoutMode: "HORIZONTAL", ...extra });
  const shows = async (name, node, token) => {
    const text = await line(node);
    check(`layout: ${name}`, ` ${text} `.includes(` ${token} `) && !grammar(text), `${text} ${grammar(text)}`);
  };
  const grid = fake.frame("G", { layoutMode: "GRID", gridRowCount: 2, gridColumnCount: 3, gridRowGap: 8, gridColumnGap: 16 });
  await shows("a grid is not called a row", grid, "layout:grid(3x2,8/16)");
  check("layout: a grid has no row flag", !/ row( |$)/.test(await line(grid)));
  await shows("wrapped lines keep their spacing with gap:auto", row({ layoutWrap: "WRAP", primaryAxisAlignItems: "SPACE_BETWEEN", counterAxisSpacing: 12 }), "gap:auto/12");
  await shows("wrapped lines keep their spacing when the gap is 0", row({ layoutWrap: "WRAP", counterAxisSpacing: 12 }), "gap:0/12");
  await shows("a gap bound to a variable worth 0 is shown", row({ boundVariables: { itemSpacing: { type: "VARIABLE_ALIAS", id: "v:1" } } }), "gap:n.gap.none");
  await shows("the variable of the line spacing is shown", row({ layoutWrap: "WRAP", itemSpacing: 4, counterAxisSpacing: 8, boundVariables: { counterAxisSpacing: { type: "VARIABLE_ALIAS", id: "v:2" } } }), "gap:4/n.gap.row");
  await shows("lines spread over the height", row({ layoutWrap: "WRAP", itemSpacing: 4, counterAxisAlignContent: "SPACE_BETWEEN" }), "gap:4/auto");
  await shows("minimum and maximum sizes", row({ minWidth: 240, maxWidth: 600, maxHeight: 80 }), "min:240x- max:600x80");
  await shows("the variable mode", row({ explicitVariableModes: { "c:1": "d" } }), "mode:theme=dark");

  const ctx = { legend: new lib.Legend() };
  const write = async (node, props) => {
    const problems = [...lib.checkProps(props, node.id, lib.WRITABLE_KEYS).map((p) => p.message), ...(await lib.preflight(node, props, ctx, new Map()))];
    if (problems.length) return problems.join("; ");
    return refused(() => lib.applyProps(node, props, ctx));
  };
  const wrapped = row({ layoutWrap: "WRAP" });
  let error = await write(wrapped, { gap: "auto/16" });
  check("layout: gap:auto/16 writes both", !error && wrapped.primaryAxisAlignItems === "SPACE_BETWEEN" && wrapped.counterAxisSpacing === 16, error);
  error = await write(wrapped, { gap: "8/auto" });
  check("layout: gap:8/auto spreads the lines", !error && wrapped.itemSpacing === 8 && wrapped.counterAxisAlignContent === "SPACE_BETWEEN", error);
  error = await write(grid, { gap: "8" });
  check("layout: gap on a grid is refused instead of doing nothing", /grid/.test(error), error);
}

async function texts() {
  fake.installFigma();
  const spaced = fake.text("T", "Hello World", { lineHeight: fake.MIXED, letterSpacing: fake.MIXED }, [
    { characters: "Hello ", lineHeight: { unit: "PIXELS", value: 20 }, letterSpacing: { unit: "PIXELS", value: 0 } },
    { characters: "World", lineHeight: { unit: "PIXELS", value: 30 }, letterSpacing: { unit: "PERCENT", value: 5 } },
  ]);
  let text = await line(spaced);
  check("text: spacing that differs inside a text is shown", text.includes("seg:0-6") && text.includes("lh:30") && text.includes("ls:5%") && !grammar(text), `${text} ${grammar(text)}`);
  text = await line(fake.text("T", "Site", { hyperlink: { type: "URL", value: "https://a.fr/x" } }));
  check("text: a link on the whole text is shown", text.includes('link:"https://a.fr/x"') && !grammar(text), `${text} ${grammar(text)}`);
  text = await line(fake.text("T", "One\u2028Two"));
  check("text: a soft line break is not a paragraph", text.includes('"One\\lTwo"') && !grammar(text), `${text} ${grammar(text)}`);
  text = await line(fake.text("T", "One", { textTruncation: "ENDING" }));
  check("text: cut by its box, not after one line", text.includes("truncate:auto") && !grammar(text), text);
  text = await line(fake.rect("R", { opacity: 0.998 }));
  check("opacity: 0.998 is not printed as op:1", !/op:1( |$)/.test(text), text);

  for (const [family, style] of [["Inter", "Semi Bold"], ["TWK Everett", "Regular"], ["Suisse Int'l", "Book Italic"], ["Inter", "Regular"]]) fake.store.fonts.add(`${family}|${style}`);
  const ctx = { legend: new lib.Legend() };
  const apply = async (node, props) => {
    const problems = [...lib.checkProps(props, node.id, lib.WRITABLE_KEYS).map((p) => p.message), ...(await lib.preflight(node, props, ctx, new Map()))];
    if (problems.length) return problems.join("; ");
    return refused(() => lib.applyProps(node, props, ctx));
  };
  for (const [value, family, style] of [["Inter Semi Bold 16", "Inter", "Semi Bold"], ["Suisse Int'l Book Italic 12", "Suisse Int'l", "Book Italic"], ["TWK Everett Regular 12", "TWK Everett", "Regular"]]) {
    const node = fake.text("T", "Hello");
    const error = await apply(node, { font: value });
    check(`font: "${value}" as the read prints it can be written`, !error && node.fontName.family === family && node.fontName.style === style, error || j(node.fontName));
  }
  const error = await apply(fake.text("T", "Hello"), { font: "Nope Bold 12" });
  check("font: one that is not installed is still refused", /not available/.test(error), error);
  const soft = fake.text("T", "x");
  let failed = await apply(soft, { text: '"One\\lTwo"' });
  check("text: a soft line break is written back", !failed && soft.characters === "One\u2028Two", failed || j(soft.characters));
  const strike = fake.text("T", "x");
  failed = await apply(strike, { deco: "strikethrough", case: "small_caps" });
  check("text: the words the read uses for strike and small caps are accepted", !failed && strike.textDecoration === "STRIKETHROUGH" && strike.textCase === "SMALL_CAPS", failed);
  failed = await apply(strike, { truncate: "auto" });
  check("text: truncate:auto keeps the cut", !failed && strike.textTruncation === "ENDING" && strike.maxLines === null, failed);
  failed = await apply(fake.rect("R"), { fill: "#ff0000" });
  check("colour: lowercase hex accepted", !failed, failed);
  const range = fake.text("T", "Hello");
  range.setRangeFontSize = () => {};
  failed = await apply(range, { seg: "3-40", fs: "20" });
  check("range: past the end of the text is refused", /seg/.test(failed), failed);
  check("range: upside down is refused", /seg/.test(await apply(range, { seg: "4-2", fs: "20" })));
}

async function names() {
  fake.installFigma();
  const { slug } = lib;
  check("names: accents are kept as letters", slug("Épaisseur / Été") === "epaisseur.ete", slug("Épaisseur / Été"));
  check("names: a plain name does not change", slug("Surface / Default bg") === "surface.default-bg");
  check("names: two non-Latin names stay apart", slug("大") && slug("小") && slug("大") !== slug("小") && /^[a-z0-9.\-_]+$/.test(slug("大")), `${slug("大")} ${slug("小")}`);
  check("names: an emoji alone is not empty, beside a word it is dropped", !!slug("🔴") && slug("🔴 Red") === "red", `${slug("🔴")} ${slug("🔴 Red")}`);
}

async function styles() {
  fake.installFigma();
  fake.store.vars.set("v:9", { id: "v:9", name: "shadow", resolvedType: "COLOR", remote: false, variableCollectionId: "c:9", valuesByMode: { m: { r: 0, g: 0, b: 0, a: 1 } } });
  const paint = { id: "S:1", type: "PAINT", name: "Brand", remote: false, paints: [
    { ...fake.RED, visible: false },
    { type: "GRADIENT_LINEAR", gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }] },
  ] };
  const effect = { id: "S:2", type: "EFFECT", name: "Card", remote: false, effects: [
    { type: "DROP_SHADOW", visible: true, offset: { x: 0, y: 2 }, radius: 8, spread: 4, color: { r: 0, g: 0, b: 0, a: 1 }, boundVariables: { color: { type: "VARIABLE_ALIAS", id: "v:9" } } },
    { type: "LAYER_BLUR", visible: false, radius: 5 },
  ] };
  fake.store.styles.set("S:1", paint);
  fake.store.styles.set("S:2", effect);
  const legend = new lib.Legend();
  legend.addStyle(paint);
  legend.addStyle(effect);
  const manifest = await lib.buildManifest(legend, { scopeLabel: "x", pageName: "P", nodeCount: 1, chunkCount: 0, full: true, truncated: false });
  check("styles: a gradient shows its colours, a hidden paint is left out", manifest.includes("p.brand = grad.linear(#F00@0%,#00F@100%)"), manifest);
  check("styles: a shadow shows its spread and its variable, a hidden effect is left out", manifest.includes("e.card = drop(0,2,8,4,c.shadow)\n") || manifest.endsWith("e.card = drop(0,2,8,4,c.shadow)"), manifest);
  check("styles: the shadow's variable is in the list", /c\.shadow = #000/.test(manifest), manifest);
  const box = fake.rect("R", { fillStyleId: "S:gone", fills: [fake.RED] });
  check("styles: a style that cannot be reached leaves the colour", (await line(box)).includes("fill:#F00"), await line(box));
}

// fingerprints first: the fields of a type are looked up once, on the first node of it met, and the older groups use barer fakes
for (const group of [fingerprints, undoText, undoRemoved, stuck, helpers, handlers, labels, surface, layout, texts, names, styles]) {
  try {
    await group();
  } catch (e) {
    check(`${group.name}: ran to the end`, false, e.stack);
  }
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length}`);
process.exit(passed === results.length ? 0 : 1);
