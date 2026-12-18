// A stateful fake `figma` for the write side, following @figma/plugin-typings as far as the write
// path reads them: text styled per character, nodes that really move, go and come back.
// Assumptions about real Figma behaviour are marked ASSUMPTION.

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function makeFigma({ missingFonts = [] } = {}) {
  const mixed = Symbol("figma.mixed");
  let nextId = 100;
  const byId = new Map();
  const loaded = new Set();
  const undo = [];
  const styles = new Map();
  const variables = new Map();
  const listeners = {};

  class Node {
    constructor(type, name) {
      this.id = `1:${nextId++}`;
      this.type = type;
      this.name = name;
      this.removed = false;
      this.parent = null;
      this.visible = true;
      this.locked = false;
      this.opacity = 1;
      this.x = 0;
      this.y = 0;
      this.width = 100;
      this.height = 100;
      this.boundVariables = {};
      byId.set(this.id, this);
    }
    remove() {
      if (this.parent) {
        const i = this.parent.children.indexOf(this);
        if (i >= 0) this.parent.children.splice(i, 1);
      }
      this.removed = true;
      byId.delete(this.id);
    }
    resize(w, h) {
      if (!(w >= 0.01) || !(h >= 0.01)) throw new Error("in resize: Expected width and height to be >= 0.01");
      this.width = w;
      this.height = h;
    }
    setBoundVariable(field, variable) {
      const next = { ...this.boundVariables };
      if (variable) next[field] = { type: "VARIABLE_ALIAS", id: variable.id };
      else delete next[field];
      this.boundVariables = next;
    }
  }

  class Shape extends Node {
    constructor(type, name) {
      super(type, name);
      this.fills = [];
      this.strokes = [];
      this._strokeWeight = 1;
      this.strokeAlign = "INSIDE";
      this.fillStyleId = "";
      this.strokeStyleId = "";
      this.dashPattern = [];
    }
    get strokeWeight() {
      return this._strokeWeight;
    }
    set strokeWeight(v) {
      if (typeof v !== "number" || !isFinite(v) || v < 0) throw new Error("in set_strokeWeight: Expected number >= 0, received " + String(v));
      this._strokeWeight = v;
    }
    async setFillStyleIdAsync(id) {
      this.fillStyleId = id;
      if (id && styles.get(id)) this.fills = clone(styles.get(id).paints);
    }
    async setStrokeStyleIdAsync(id) {
      this.strokeStyleId = id;
    }
  }

  class Frame extends Shape {
    constructor(name, type = "FRAME") {
      super(type, name);
      this.children = [];
      this.layoutMode = "NONE";
      this.clipsContent = true;
    }
    appendChild(n) {
      this.insertChild(this.children.length, n);
    }
    insertChild(i, n) {
      if (n.parent) {
        const at = n.parent.children.indexOf(n);
        if (at >= 0) n.parent.children.splice(at, 1);
      }
      this.children.splice(i, 0, n);
      n.parent = this;
    }
    findAll(pred) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (pred(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    findOne(pred) {
      return this.findAll(pred)[0] || null;
    }
  }

  class Vector extends Shape {
    constructor(name) {
      super("VECTOR", name);
      this.vectorPaths = [{ windingRule: "NONZERO", data: "M 0 0 L 10 0 L 10 10 Z" }];
      // each region may carry its own paint, as in VectorNetwork.regions[].fills
      this.vectorNetwork = { vertices: [], segments: [], regions: [{ windingRule: "NONZERO", loops: [[0, 1, 2]], fills: [] }] };
      this._fills = [];
    }
    get fills() {
      return this._fills;
    }
    // ASSUMPTION (stated in props.ts:691-693): assigning node.fills repaints every region with them
    set fills(v) {
      this._fills = clone(v);
      if (this.vectorNetwork) this.vectorNetwork = { ...this.vectorNetwork, regions: this.vectorNetwork.regions.map((r) => ({ ...r, fills: clone(v) })) };
    }
  }

  const RANGE = ["fontName", "fontSize", "fills", "textCase", "textDecoration", "letterSpacing", "lineHeight", "textStyleId", "fillStyleId", "hyperlink"];
  const DEFAULT = {
    fontName: { family: "Inter", style: "Regular" },
    fontSize: 12,
    fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }],
    textCase: "ORIGINAL",
    textDecoration: "NONE",
    letterSpacing: { unit: "PERCENT", value: 0 },
    lineHeight: { unit: "AUTO" },
    textStyleId: "",
    fillStyleId: "",
    hyperlink: null,
  };

  class Text extends Node {
    constructor(name, text, style = {}) {
      super("TEXT", name);
      this._text = text;
      this._runs = Array.from(text, () => clone({ ...DEFAULT, ...style }));
      this._empty = clone({ ...DEFAULT, ...style });
      this.textAutoResize = "NONE"; // fixed box: a restyle never resizes it
      this.textAlignHorizontal = "LEFT";
      this.textAlignVertical = "TOP";
      this.paragraphSpacing = 0;
      this.strokes = [];
      this.strokeWeight = 1;
    }
    _fonts() {
      return (this._runs.length ? this._runs : [this._empty]).map((r) => r.fontName);
    }
    _needFonts() {
      for (const f of this._fonts()) {
        if (!loaded.has(`${f.family}|${f.style}`)) throw new Error(`Cannot write to node with unloaded font "${f.family} ${f.style}". Please call figma.loadFontAsync`);
      }
    }
    _get(field) {
      if (!this._runs.length) return clone(this._empty[field]);
      const first = this._runs[0][field];
      return this._runs.every((r) => same(r[field], first)) ? clone(first) : mixed;
    }
    _set(field, value) {
      if (field !== "fills" && field !== "fillStyleId") this._needFonts();
      if (field === "fontSize" && !(value >= 1)) throw new Error("in set_fontSize: Expected fontSize to be >= 1");
      if (field === "fontName" && !loaded.has(`${value.family}|${value.style}`)) throw new Error("unloaded font");
      this._empty[field] = clone(value);
      this._runs.forEach((r) => (r[field] = clone(value)));
    }
    get characters() {
      return this._text;
    }
    // ASSUMPTION, the kindest one for the plugin: characters keep the style they had at their index,
    // characters added past the old end take the style of the last character.
    set characters(v) {
      this._needFonts();
      const last = this._runs[this._runs.length - 1] || this._empty;
      this._runs = Array.from(v, (_c, i) => clone(this._runs[i] || last));
      this._text = v;
    }
    getStyledTextSegments(fields) {
      const out = [];
      for (let i = 0; i < this._runs.length; i++) {
        const prev = out[out.length - 1];
        if (prev && fields.every((f) => same(prev[f], this._runs[i][f]))) {
          prev.end = i + 1;
          prev.characters += this._text[i];
        } else {
          const seg = { characters: this._text[i], start: i, end: i + 1 };
          for (const f of fields) seg[f] = clone(this._runs[i][f]);
          out.push(seg);
        }
      }
      return out;
    }
    _range(field, start, end, value) {
      if (!(start >= 0) || !(end <= this._runs.length) || !(start < end)) throw new Error(`in setRange: range ${start}-${end} outside the text`);
      if (field === "fontSize" && !(value >= 1)) throw new Error("in setRangeFontSize: Expected fontSize to be >= 1");
      for (let i = start; i < end; i++) this._runs[i][field] = clone(value);
    }
    setRangeFontName(a, b, v) {
      if (!loaded.has(`${v.family}|${v.style}`)) throw new Error("unloaded font");
      this._range("fontName", a, b, v);
    }
    setRangeFontSize(a, b, v) {
      this._needFonts();
      this._range("fontSize", a, b, v);
    }
    setRangeFills(a, b, v) {
      this._range("fills", a, b, v);
    }
    setRangeTextCase(a, b, v) {
      this._range("textCase", a, b, v);
    }
    setRangeTextDecoration(a, b, v) {
      this._range("textDecoration", a, b, v);
    }
    setRangeLetterSpacing(a, b, v) {
      this._range("letterSpacing", a, b, v);
    }
    setRangeLineHeight(a, b, v) {
      this._range("lineHeight", a, b, v);
    }
    async setRangeTextStyleIdAsync(a, b, v) {
      this._range("textStyleId", a, b, v);
    }
    async setTextStyleIdAsync(v) {
      this._set("textStyleId", v);
    }
    async setFillStyleIdAsync(v) {
      this._set("fillStyleId", v);
    }
    async setRangeFillStyleIdAsync(a, b, v) {
      this._range("fillStyleId", a, b, v);
      if (v && styles.get(v)) this._range("fills", a, b, styles.get(v).paints);
    }
    setRangeHyperlink(a, b, v) {
      this._range("hyperlink", a, b, v);
    }
    _read(field, a, b) {
      const runs = this._runs.slice(a, b);
      return runs.every((r) => same(r[field], runs[0][field])) ? clone(runs[0][field]) : mixed;
    }
    getRangeTextStyleId(a, b) {
      return this._read("textStyleId", a, b);
    }
    getRangeTextCase(a, b) {
      return this._read("textCase", a, b);
    }
    getRangeTextDecoration(a, b) {
      return this._read("textDecoration", a, b);
    }
    getRangeHyperlink(a, b) {
      return this._read("hyperlink", a, b);
    }
    getRangeAllFontNames() {
      return this._fonts();
    }
  }
  for (const f of RANGE) {
    Object.defineProperty(Text.prototype, f, {
      get() {
        return this._get(f);
      },
      set(v) {
        this._set(f, v);
      },
      enumerable: true,
    });
  }

  const page = { id: "0:1", type: "PAGE", name: "Page 1", children: [], parent: null, removed: false, _selection: [] };
  Object.defineProperty(page, "selection", {
    get() {
      return page._selection.slice();
    },
    set(v) {
      page._selection = v.slice();
      (listeners.selectionchange || []).forEach((fn) => fn());
    },
  });
  page.appendChild = (n) => page.insertChild(page.children.length, n);
  page.insertChild = (i, n) => {
    if (n.parent) {
      const at = n.parent.children.indexOf(n);
      if (at >= 0) n.parent.children.splice(at, 1);
    }
    page.children.splice(i, 0, n);
    n.parent = page;
  };
  page.findAll = () => [];
  page.on = () => {};
  page.off = () => {};
  byId.set(page.id, page);

  const posted = [];
  const figma = {
    mixed,
    apiVersion: "1.0.0",
    root: { name: "Fake file", id: "0:0", type: "DOCUMENT", children: [page] },
    currentPage: page,
    viewport: { zoom: 1, center: { x: 0, y: 0 }, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, scrollAndZoomIntoView() {} },
    commitUndo: () => undo.push(Date.now()),
    getNodeByIdAsync: async (id) => byId.get(id) || null,
    loadFontAsync: async (font) => {
      const key = `${font.family}|${font.style}`;
      if (missingFonts.includes(key)) throw new Error(`The font "${font.family} ${font.style}" could not be loaded`);
      loaded.add(key);
    },
    listAvailableFontsAsync: async () => [
      { fontName: { family: "Inter", style: "Regular" } },
      { fontName: { family: "Inter", style: "Bold" } },
      { fontName: { family: "Inter", style: "Semi Bold" } },
    ],
    getStyleByIdAsync: async (id) => styles.get(id) || null,
    getLocalPaintStylesAsync: async () => Array.from(styles.values()).filter((s) => s.type === "PAINT"),
    getLocalTextStylesAsync: async () => Array.from(styles.values()).filter((s) => s.type === "TEXT"),
    getLocalEffectStylesAsync: async () => [],
    getLocalGridStylesAsync: async () => [],
    variables: {
      getLocalVariablesAsync: async () => Array.from(variables.values()),
      getVariableByIdAsync: async (id) => variables.get(id) || null,
      getLocalVariableCollectionsAsync: async () => [],
      getVariableCollectionByIdAsync: async () => null,
      setBoundVariableForPaint: (paint, _field, variable) => ({ ...paint, boundVariables: { color: { type: "VARIABLE_ALIAS", id: variable.id } } }),
    },
    createFrame: () => {
      const f = new Frame("Frame");
      page.appendChild(f);
      return f;
    },
    createRectangle: () => {
      const f = new Shape("RECTANGLE", "Rectangle");
      page.appendChild(f);
      return f;
    },
    createText: () => {
      const t = new Text("Text", "");
      page.appendChild(t);
      return t;
    },
    // figma.flatten: the nodes are replaced by one vector; the originals are removed
    flatten: (nodes, parent) => {
      const v = new Vector("Vector");
      (parent || nodes[0].parent).appendChild(v);
      nodes.forEach((n) => n.remove());
      return v;
    },
    on: (event, fn) => (listeners[event] = (listeners[event] || []).concat(fn)),
    off: () => {},
    once: () => {},
    notify: () => {},
    showUI: () => {},
    closePlugin: () => {},
    ui: {
      postMessage: (m) => posted.push(m),
      onmessage: null,
      resize: () => {},
      reposition: () => {},
      getPosition: () => ({ canvasSpace: { x: 0, y: 0 }, windowSpace: { x: 0, y: 0 } }),
      show: () => {},
      hide: () => {},
    },
    clientStorage: { getAsync: async () => undefined, setAsync: async () => {}, keysAsync: async () => [], deleteAsync: async () => {} },
    currentUser: { id: "u1", name: "Designer" },
    parameters: { on: () => {} },
    command: "",
    editorType: "figma",
    mode: "default",
  };

  const make = {
    frame: (name, parent = page) => {
      const f = new Frame(name);
      parent.appendChild(f);
      return f;
    },
    rect: (name, parent = page) => {
      const r = new Shape("RECTANGLE", name);
      parent.appendChild(r);
      return r;
    },
    vector: (name, parent = page) => {
      const v = new Vector(name);
      parent.appendChild(v);
      return v;
    },
    text: (name, text, style, parent = page) => {
      const t = new Text(name, text, style);
      for (const f of t._fonts()) loaded.add(`${f.family}|${f.style}`);
      parent.appendChild(t);
      return t;
    },
    paintStyle: (name, hexColor = { r: 1, g: 0, b: 0 }) => {
      const s = { id: `S:${nextId++},`, type: "PAINT", name, remote: false, paints: [{ type: "SOLID", color: hexColor, opacity: 1 }] };
      styles.set(s.id, s);
      return s;
    },
    textStyle: (name) => {
      const s = { id: `S:${nextId++},`, type: "TEXT", name, remote: false, fontName: { family: "Inter", style: "Regular" }, fontSize: 12, lineHeight: { unit: "AUTO" }, letterSpacing: { unit: "PERCENT", value: 0 } };
      styles.set(s.id, s);
      return s;
    },
    variable: (name, resolvedType, collection = "c1") => {
      const v = { id: `VariableID:${nextId++}`, name, resolvedType, remote: false, variableCollectionId: collection, valuesByMode: {}, description: "" };
      variables.set(v.id, v);
      return v;
    },
  };

  return { figma, page, make, posted, undo, loaded, listeners };
}

/** A read session over the given nodes, fingerprinted with the plugin's own revOf. */
export async function sessionOf(lib, nodes, sid = 1) {
  const session = { sid, legend: new lib.Legend(), chunks: new Map(), budget: 4000, revs: new Map(), nodes: new Map() };
  for (const n of nodes) {
    session.revs.set(n.id, await lib.revOf(n));
    session.nodes.set(n.id, n);
  }
  return session;
}

export const segs = (t, fields) => t.getStyledTextSegments(fields).map((s) => `${s.start}-${s.end}:` + fields.map((f) => JSON.stringify(s[f])).join("/")).join("  ");
