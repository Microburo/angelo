// Plain-object nodes for the read side, shaped after @figma/plugin-typings.
// Plain objects: every property a real node of that type exposes is present.

export const MIXED = Symbol("figma.mixed");
export const store = { nodes: new Map(), styles: new Map(), vars: new Map(), collections: new Map(), fonts: new Set() };

export function installFigma() {
  store.nodes.clear(); store.styles.clear(); store.vars.clear(); store.collections.clear(); store.fonts.clear();
  globalThis.figma = {
    mixed: MIXED,
    root: { name: "File", type: "DOCUMENT" },
    currentPage: { name: "Page 1", type: "PAGE", children: [] },
    getNodeByIdAsync: async (id) => store.nodes.get(id) ?? null,
    getStyleByIdAsync: async (id) => store.styles.get(id) ?? null,
    loadFontAsync: async (font) => {
      if (!store.fonts.has(`${font.family}|${font.style}`)) throw new Error(`font ${font.family} ${font.style} not found`);
    },
    listAvailableFontsAsync: async () => [...store.fonts].map((k) => ({ fontName: { family: k.split("|")[0], style: k.split("|")[1] } })),
    getLocalPaintStylesAsync: async () => [...store.styles.values()].filter((s) => s.type === "PAINT" && !s.remote),
    getLocalTextStylesAsync: async () => [...store.styles.values()].filter((s) => s.type === "TEXT" && !s.remote),
    getLocalEffectStylesAsync: async () => [...store.styles.values()].filter((s) => s.type === "EFFECT" && !s.remote),
    getLocalGridStylesAsync: async () => [...store.styles.values()].filter((s) => s.type === "GRID" && !s.remote),
    variables: {
      getVariableByIdAsync: async (id) => store.vars.get(id) ?? null,
      getLocalVariablesAsync: async () => [...store.vars.values()].filter((v) => !v.remote),
      getLocalVariableCollectionsAsync: async () => [...store.collections.values()],
      getVariableCollectionByIdAsync: async (id) => store.collections.get(id) ?? null,
    },
  };
}

let counter = 100;
const nextId = () => `1:${counter++}`;

function base(type, name, extra) {
  const node = {
    id: nextId(), type, name, removed: false, parent: null, visible: true, locked: false,
    x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, blendMode: "PASS_THROUGH",
    isMask: false, maskType: "ALPHA", effects: [], effectStyleId: "",
    layoutSizingHorizontal: "FIXED", layoutSizingVertical: "FIXED", layoutGrow: 0, layoutAlign: "INHERIT",
    layoutPositioning: "AUTO", constraints: { horizontal: "MIN", vertical: "MIN" },
    minWidth: null, maxWidth: null, minHeight: null, maxHeight: null,
    boundVariables: {}, explicitVariableModes: {},
    resize(w, h) { this.width = w; this.height = h; },
    setBoundVariable() {},
    ...extra,
  };
  store.nodes.set(node.id, node);
  return node;
}

const geometry = () => ({
  fills: [], fillStyleId: "", strokes: [], strokeStyleId: "", strokeWeight: 1, strokeAlign: "INSIDE",
  strokeCap: "NONE", strokeJoin: "MITER", dashPattern: [],
});
const corners = () => ({ cornerRadius: 0, topLeftRadius: 0, topRightRadius: 0, bottomRightRadius: 0, bottomLeftRadius: 0 });
const sides = () => ({ strokeTopWeight: 1, strokeRightWeight: 1, strokeBottomWeight: 1, strokeLeftWeight: 1 });

export function frame(name, extra = {}, children = []) {
  const node = base("FRAME", name, {
    ...geometry(), ...corners(), ...sides(), clipsContent: false, layoutMode: "NONE", layoutWrap: "NO_WRAP",
    itemSpacing: 0, counterAxisSpacing: null, counterAxisAlignContent: "AUTO",
    gridRowCount: 0, gridColumnCount: 0, gridRowGap: 0, gridColumnGap: 0,
    paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0,
    primaryAxisAlignItems: "MIN", counterAxisAlignItems: "MIN", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "FIXED",
    layoutGrids: [], gridStyleId: "", children: [], ...extra,
  });
  for (const child of children) { child.parent = node; node.children.push(child); }
  return node;
}

export function rect(name, extra = {}) {
  return base("RECTANGLE", name, { ...geometry(), ...corners(), ...sides(), ...extra });
}

export const INTER = { family: "Inter", style: "Regular" };
export const BLACK = { type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1, visible: true };
export const RED = { type: "SOLID", color: { r: 1, g: 0, b: 0 }, opacity: 1, visible: true };
export const BLUE = { type: "SOLID", color: { r: 0, g: 0, b: 1 }, opacity: 1, visible: true };

/**
 * `segments`: [{characters, ...props}] when the text is mixed; the node-level
 * property is figma.mixed for whatever differs between segments, as in Figma.
 */
export function text(name, characters, extra = {}, segments = null) {
  const node = base("TEXT", name, {
    ...geometry(), fills: [BLACK], characters, fontName: INTER, fontSize: 16, textStyleId: "",
    lineHeight: { unit: "AUTO" }, letterSpacing: { unit: "PERCENT", value: 0 }, textCase: "ORIGINAL", textDecoration: "NONE",
    textAlignHorizontal: "LEFT", textAlignVertical: "TOP", paragraphSpacing: 0, textAutoResize: "NONE",
    textTruncation: "DISABLED", maxLines: null, hyperlink: null, hasMissingFont: false,
    ...extra,
  });
  node.segments = segments;
  node.getStyledTextSegments = function (fields) {
    const list = this.segments ?? [{ characters: this.characters }];
    let at = 0;
    return list.map((segment) => {
      const out = { characters: segment.characters, start: at, end: at + segment.characters.length };
      at = out.end;
      for (const field of fields) out[field] = field in segment ? segment[field] : (typeof this[field] === "symbol" ? null : this[field]);
      return out;
    });
  };
  return node;
}

export function component(name, extra = {}, children = []) {
  const node = frame(name, extra, children);
  node.type = "COMPONENT";
  node.remote = false;
  node.variantProperties = null;
  node.componentPropertyDefinitions = {};
  return node;
}

export function instance(name, main, extra = {}) {
  const node = frame(name, extra);
  node.type = "INSTANCE";
  node.componentProperties = {};
  node.getMainComponentAsync = async () => main;
  Object.assign(node, extra);
  return node;
}

export function newSession(lib, budget = 4000, sid = 1) {
  return { sid, legend: new lib.Legend(), chunks: new Map(), budget, revs: new Map(), nodes: new Map() };
}
