// Arbitrary Plugin API execution, ported from figma-local-mcp.
//
// One exec is one undo step: commitUndo runs before and after, so a script that
// throws halfway can still be undone with a single Cmd+Z. Failures come back in
// the payload rather than as a rejection, because the caller wants to show the
// failing line next to the changes that survived it.

import { adapt, readBrand, textOfStyle, textStyles } from "./adapt";
import { capsOf, nearestText, type TextToken } from "./adapt-rules.mjs";
import { AutoCursor, autoCursor } from "./autocursor";
import { makeCursor, pause, release, releaseIdle } from "./cursor";
import { loadFont } from "./fonts";
import { icon } from "./icons";
import { kit } from "./kit";
import { lintNodes } from "./lint";
import { heldSelection } from "./selection";
import { Patch, RevertLog } from "./write/patch";
import { Legend } from "./serialize/legend";
import { slug } from "./serialize/format";

// `read`: the legend of the agent's read. Two names can share a slug, and which one carries the bare
// label depends on the order they were met: a label means what the read showed, never a fresh count.
async function localByLabel(label: string, kind: "styles" | "vars", read?: Legend): Promise<BaseStyle | Variable | null> {
  type Entry = { label: string; style?: BaseStyle; variable?: Variable };
  const found = (e: Entry) => e.style || e.variable || null;
  const locals = new Legend();
  await locals.registerLocals();
  const legends = read ? [read, locals] : [locals];
  for (const legend of legends) {
    for (const e of legend[kind].values()) if (e.label === label) return found(e as Entry);
  }
  const entries = Array.from<Entry>((locals[kind] as ReadonlyMap<string, Entry>).values());
  const named = entries.filter((e) => (found(e) as { name: string }).name === label);
  if (named.length === 1) return found(named[0]);
  const bare = slug(label);
  const close = named.length ? named : entries.filter((e) => bare && e.label.slice(e.label.indexOf(".") + 1) === bare);
  if (close.length > 1) throw new Error(`"${label}" names several: ${close.map((e) => e.label).join(", ")} — use one of these labels`);
  return close.length ? found(close[0]) : null;
}

// The file's text style for a new text: the one named; else the nearest to what the script asks. With a font named,
// only a style in that font at a neighbouring size; without one, the closest of the file's scale.
const styleForText = async (chars: string, o: any, locals: TextToken[], read?: Legend): Promise<TextStyle | null> => {
  if (o.textStyle === null || o.textStyle === false) return null;
  if (typeof o.textStyle === "string") {
    const named = await localByLabel(o.textStyle, "styles", read);
    if (!named || (named as BaseStyle).type !== "TEXT") throw new Error(`H.text: no text style "${o.textStyle}" in this file (${locals.map((t) => t.name).join(", ") || "it has none"})`);
    return named as TextStyle;
  }
  if (o.textStyle) return o.textStyle as TextStyle;
  const font = o.font || { family: "Inter", style: o.style || "Regular" };
  const m = nearestText({ family: font.family, style: font.style, size: o.size || DEFAULT_SIZE, caps: capsOf(chars) }, locals, { near: !!o.font });
  return m && !m.far ? ((await figma.getStyleByIdAsync(m.token.id!)) as TextStyle | null) : null;
};
const DEFAULT_SIZE = 12; // Figma's own for a new text

const MAX_IMAGES = 6;
const SHOT_MAX_DIM = 1024; // px, longest side by default

/** The one PNG export path: H.shot and the rpc `export` (note snapshots) both go through it. Base64. */
export const exportPng = async (node: any, scale: number): Promise<string> =>
  figma.base64Encode(await node.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: scale } }));

export interface ExecImage {
  label: string;
  data: string;
}

export interface ExecLocation {
  line: number;
  col: number;
  src: string;
}

export interface ExecResult {
  file: string;
  page: string;
  value?: unknown;
  images: ExecImage[];
  error?: string;
  at?: ExecLocation | null;
  revert?: Patch | null;
}

const toRgb = (h: string): RGB => {
  let s = h.replace("#", "");
  if (s.length === 3) {
    s = s
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const n = parseInt(s, 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
};

// H.hex and H.solid take what a script has in hand: hex text, or a colour read from a node
const toHex = (c: RGB): string =>
  `#${[c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

// A lookup that found nothing is the usual cause: said as such, not as a property of null
const given = <T>(node: T, helper: string): T => {
  if (!node) throw new Error(`${helper}: no layer given (${node}) — the lookup before it found nothing`);
  return node;
};

// One H per exec: H.shot collects the images of that exec only.
const makeH = (
  images: ExecImage[],
  cursors: Set<SceneNode>,
  auto: AutoCursor,
  log: RevertLog | null,
  agent: string,
  read?: Legend,
  // the file's text styles, read once per exec (a style the script creates is taken by `textStyle`)
  locals: { texts?: TextToken[] } = {}
): Record<string, any> => ({
  // '#ff0000' → normalised {r,g,b}, and back: a node's {r,g,b} → '#FF0000'
  hex: (c: string | RGB) => (typeof c === "string" ? toRgb(c) : toHex(c)),

  // '#ff0000' → SOLID paint
  solid: (h: string | RGB, opacity?: number) => ({
    type: "SOLID",
    color: typeof h === "string" ? toRgb(h) : { r: h.r, g: h.g, b: h.b },
    opacity: opacity === undefined ? 1 : opacity,
  }),

  // The designer's selection: it is set aside while the agent works in it (figma.currentPage.selection is then empty), this keeps it
  get selection() {
    return heldSelection().slice();
  },

  // getNodeByIdAsync shorthand (the sync one is deprecated)
  byId: async (id: string) => {
    const node = await figma.getNodeByIdAsync(id);
    log?.keepTree(node, KEEP_DEEP);
    auto.point(node);
    return node;
  },

  // Records a node's state before the script changes it, for a note's Undo (no-op otherwise).
  // Nodes from byId / getNodeByIdAsync and the selection are kept already; found ones are not:
  // H.keep(node | [nodes], { deep: true }) also keeps the descendants. Returns what it got.
  keep: (target: any, opts?: { deep?: boolean }) => {
    if (log) {
      for (const node of Array.isArray(target) ? target : [target]) {
        log.keep(node);
        if (opts && opts.deep && node && "findAll" in node) node.findAll(() => true).forEach((n: SceneNode) => log.keep(n));
      }
    }
    return target;
  },

  // First node named `name` under root
  find: (root: any, name: string) => given(root, "H.find").findOne((n: any) => n.name === name),

  // Every node matching a predicate, or a name when given a string
  findAll: (root: any, predOrName: any) => {
    const pred =
      typeof predOrName === "function" ? predOrName : (n: any) => n.name === predOrName;
    return given(root, "H.findAll").findAll(pred);
  },

  // Auto-layout frame by default (VERTICAL, sizing AUTO/AUTO)
  frame: (opts?: any) => {
    const o = opts || {};
    const f = figma.createFrame();
    log?.created(f);
    f.layoutMode = o.layoutMode || "VERTICAL";
    f.primaryAxisSizingMode = o.primaryAxisSizingMode || "AUTO";
    f.counterAxisSizingMode = o.counterAxisSizingMode || "AUTO";
    if (o.name) f.name = o.name;
    if (o.spacing !== undefined) f.itemSpacing = o.spacing;
    if (o.padding !== undefined) {
      f.paddingTop = o.padding;
      f.paddingBottom = o.padding;
      f.paddingLeft = o.padding;
      f.paddingRight = o.padding;
    }
    if (o.fills) f.fills = o.fills;
    if (o.parent) o.parent.appendChild(f);
    return f;
  },

  // Text node, on the file's text styles first: `textStyle` (label, name or style) names one, else the nearest one
  // is taken; the raw font and size only when none fits, or with `textStyle: null`
  text: async (chars: string, opts?: any) => {
    const o = { ...opts };
    if (typeof o.font === "string") o.font = { family: o.font, style: o.style || "Regular" };
    locals.texts = locals.texts || (await figma.getLocalTextStylesAsync()).map(textOfStyle);
    const style = await styleForText(chars, o, locals.texts, read);
    const font = style ? style.fontName : o.font || { family: "Inter", style: o.style || "Regular" };
    await loadFont(font);
    const t = figma.createText();
    log?.created(t);
    t.fontName = font;
    t.characters = chars;
    if (style) await t.setTextStyleIdAsync(style.id);
    else if (o.size) t.fontSize = o.size;
    if (o.fills) t.fills = o.fills;
    if (o.name) t.name = o.name;
    if (o.parent) o.parent.appendChild(t);
    return t;
  },

  // Loads every font used by the texts under root (or root itself) → "Family Style" list
  loadFonts: async (root: any) => {
    given(root, "H.loadFonts");
    const texts: any[] =
      root.type === "TEXT" ? [root] : root.findAllWithCriteria({ types: ["TEXT"] });
    const seen = new Map<string, FontName>();
    for (const t of texts) {
      if (t.characters.length === 0) {
        if (t.fontName !== figma.mixed) {
          seen.set(`${t.fontName.family}|${t.fontName.style}`, t.fontName);
        }
        continue;
      }
      for (const f of t.getRangeAllFontNames(0, t.characters.length)) {
        seen.set(`${f.family}|${f.style}`, f);
      }
    }
    const fonts = Array.from(seen.values());
    await Promise.all(fonts.map((f) => loadFont(f)));
    return fonts.map((f) => `${f.family} ${f.style}`);
  },

  // Local variable by exact name, or null
  varByName: async (name: string) => {
    const vars = await figma.variables.getLocalVariablesAsync();
    return vars.filter((v) => v.name === name)[0] || null;
  },

  // Local style by its Angelo label ("p.shared.gray-2-black-text", "t.font.body") or its Figma
  // name ("Shared/Gray 2 - Black text"), or null: the labels of a read, resolved the read's way
  style: async (label: string) => (await localByLabel(label, "styles", read)) as BaseStyle | null,

  // Local variable by its Angelo label ("c.surface.default") or its Figma name, or null
  variable: async (label: string) => (await localByLabel(label, "vars", read)) as Variable | null,

  // Binds a colour variable onto a node's fill
  bindFill: (node: any, variable: Variable) => {
    const paint = figma.variables.setBoundVariableForPaint(
      { type: "SOLID", color: { r: 0, g: 0, b: 0 } },
      "color",
      variable
    );
    node.fills = [paint];
    return node;
  },

  // Lucide component of the file by name, created on first use, null if Lucide has no such name:
  // (await H.icon("plus")).createInstance() · H.icon("plus", { stroke: 1.5 }) draws a missing one thinner
  icon,

  // What a kit component is made of (level, heights, axes, props, slots): H.kit("Button"), H.kit() lists the names
  kit,

  // Structure, naming, variant and property rules on the file's components:
  // await H.lint() (selection, else page) · H.lint(node | [nodes], { rule, limit }) → { ms, clean, errors, byRule, issues }
  lint: lintNodes,

  // The file's rules, and a frame made elsewhere taking them on, in place:
  // await H.brand() → { colors, texts, grids, source } · await H.adapt(node, { dry: true }) reports · H.adapt(node, { grid: false }) applies
  // await H.textStyles(node, { dry }) : only its texts, on the file's text styles (same family, neighbouring size)
  brand: readBrand,
  adapt,
  textStyles,

  // Lets Figma repaint mid-script (live progress)
  pause,

  // Labelled cursor + gradient ring (replaces the automatic one for this exec): c.stage({name,width,height?,after?|x,y}), c.to(node|[x,y], maxMs?), c.idle(ms), c.reveal(node), c.put(node, maxMs?), c.ring.follow(node|null), c.hold() (stays idling until the next cursor), c.done()
  cursor: (name?: string) => {
    auto.yieldTo();
    return makeCursor(cursors, name ?? agent);
  },
  // Removes a held cursor (a job that ends without a next cursor)
  release,
  // Same, unless that agent is on a note in Working (Claude's turn ended)
  releaseIdle,

  // PNG of the node, returned as an image in the MCP response.
  // Default scale keeps the longest side under SHOT_MAX_DIM.
  shot: async (node: any, scale?: number) => {
    given(node, "H.shot");
    if (images.length >= MAX_IMAGES) {
      throw new Error(`H.shot: ${MAX_IMAGES} images max per exec`);
    }
    const s = scale || Math.min(1, SHOT_MAX_DIM / Math.max(node.width, node.height));
    const data = await exportPng(node, s);
    const label = `${node.name} (${Math.round(node.width)}x${Math.round(
      node.height
    )} @${s.toFixed(2)})`;
    images.push({ label, data });
    return `[image ${images.length}: ${label}]`;
  },
});

// figma.mixed (a symbol) and undefined do not survive postMessage → JSON-safe values
const toJSONSafe = (v: unknown): unknown => {
  if (v === undefined) return null;
  const s = JSON.stringify(v, (_k, x) => (typeof x === "symbol" ? "MIXED" : x));
  return s === undefined ? null : JSON.parse(s);
};

// QuickJS stack: "at … (<input>:L:C)". The new Function header is 2 lines, plus
// the async wrapper line — hence 3. Changing WRAPPER changes this offset.
const USER_LINE_OFFSET = 3;

const locate = (err: unknown, code: string): ExecLocation | null => {
  const stack = String((err as any) && (err as any).stack);
  const m = /<input>:(\d+):(\d+)/.exec(stack);
  if (!m) return null;
  const line = Number(m[1]) - USER_LINE_OFFSET;
  const src = code.split("\n")[line - 1];
  if (src === undefined) return null;
  return { line, col: Number(m[2]), src: src.trim().slice(0, 160) };
};

const context = () => ({ file: figma.root.name, page: figma.currentPage.name });

// The `figma` a script sees: getNodeByIdAsync shows the node it returns (agent cursor) and, when
// the changes must be revertible, keeps it; create* calls register the new node. Methods stay
// bound to the real API.
// The proxy stands on an empty target: `figma`'s own methods are frozen, and a get trap may not
// return anything else for a frozen property ("proxy: inconsistent get").
const recording = (log: RevertLog | null, seen: (n: BaseNode | null) => void): PluginAPI => {
  const bound = new Map<PropertyKey, unknown>();
  const note = (made: unknown) => {
    if (!log) return made;
    if (made && typeof (made as any).then === "function") {
      return (made as Promise<unknown>).then((n) => (log.created(n as BaseNode), n));
    }
    log.created(made as BaseNode);
    return made;
  };
  return new Proxy({} as PluginAPI, {
    has: (_, prop) => prop in figma,
    set: (_, prop, value) => Reflect.set(figma, prop, value),
    get(_, prop) {
      const value = (figma as any)[prop];
      if (typeof value !== "function") return value;
      if (!bound.has(prop)) {
        const name = String(prop);
        bound.set(
          prop,
          name === "getNodeByIdAsync"
            ? async (id: string) => {
                const n = await figma.getNodeByIdAsync(id);
                log?.keepTree(n, KEEP_DEEP);
                seen(n);
                return n;
              }
            : /^(create|group$|flatten$|union$|subtract$|intersect$|exclude$)/.test(name)
            ? (...args: unknown[]) => note(value.apply(figma, args))
            : value.bind(figma)
        );
      }
      return bound.get(prop);
    },
  });
};

// A note's Undo covers what a script fetched and, below it, up to this many layers in all:
// edits reached through `.children` are covered without an H.keep
const KEEP_DEEP = 400;
const list = (ids: string[]): string => `#${ids.slice(0, 3).join(", #")}${ids.length > 3 ? " …" : ""}`;
// What Undo will not put back, said in the reply: layers the script removed, and roots whose
// layers were not all kept (the agent can H.keep the rest)
const gap = (log: RevertLog): { undoGap?: string } => {
  const said: string[] = [];
  if (log.gone.length) {
    said.push(`${list(log.gone)} removed by the script: Undo cannot bring ${log.gone.length > 1 ? "them" : "it"} back, the new layers stay`);
  }
  if (log.partial.length) {
    said.push(
      `layers below ${list(log.partial)} past the first ${KEEP_DEEP} are not covered — H.keep(node) the ones the script changed`
    );
  }
  return said.length ? { undoGap: said.join("; ") } : {};
};

// Closing pass of the last exec; any request touching the document awaits it first
let closing: Promise<void> = Promise.resolve();
// A closing pass that never ends must not turn every later request into a timeout until the plugin is reloaded.
const CLOSING_MAX_MS = 6000;
// The closing cursor pass shortens once a request waits behind it (tools chaining visible execs)
let hurry: () => void = () => {};
// A cursor pass started outside an exec (read / expand pointing at its target): later requests wait for it the same way
export const afterward = (pass: { done: Promise<void>; hurry: () => void }): void => {
  hurry = pass.hurry;
  closing = Promise.all([closing, pass.done]).then(() => {});
};
// The closing pass is over, or took too long
export const afterClosing = (): Promise<void> => Promise.race([closing, pause(CLOSING_MAX_MS)]);
export const settled = (): Promise<void> => {
  hurry();
  return afterClosing();
};

// A script that never ends would hold every later request, and the designer's selection, until the
// plugin is reloaded. The bridge sends its own limit (call timeout + late hold); this one is the default.
const EXEC_MAX_MS = 150000;

// quiet: no agent cursor and no closing wait. Plugin timers are clamped to ~1 s, so the
// nodechange settle of a cursor pass costs 1–6 s per exec: tools issuing many small execs
// (the auto-correction loop) pass it.
export async function runExec(
  code: string,
  file?: unknown,
  quiet = false,
  revert = false,
  agent = "main",
  read?: Legend,
  deadline = EXEC_MAX_MS
): Promise<ExecResult> {
  // File guard: refuse to run in a file the caller did not expect.
  if (typeof file === "string" && file !== figma.root.name) {
    return {
      ...context(),
      images: [],
      error: `plugin connected to "${figma.root.name}", expected "${file}" — relaunch the plugin in the right file`,
    };
  }

  const images: ExecImage[] = [];
  const cursors = new Set<SceneNode>();
  // A cursor that will not go (parent gone with it) must not skip the closing
  // commitUndo nor turn the result into a rejection.
  const dropCursors = () =>
    cursors.forEach((c) => {
      try {
        if (!c.removed) c.remove();
      } catch {}
    });
  // Every write, and every node the script fetches, shows the agent cursor on it
  const auto = autoCursor(!quiet, 0, agent);
  const settle = async () => {
    try {
      await auto.finish();
    } catch {}
  };
  const log = revert ? new RevertLog() : null;
  if (log) heldSelection().slice(0, 50).forEach((n) => log.keepTree(n, KEEP_DEEP));
  figma.commitUndo();
  // The cursor's closing pass, the drop of script cursors and the undo commit run
  // after the reply: a read-only script no longer waits for the nodechange settle.
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    hurry = auto.hurry;
    closing = settle().then(() => {
      dropCursors();
      figma.commitUndo();
    }).catch(() => {});
  };
  // the revert is taken once: a result that fails to serialize must not patch the log twice
  let back: { revert?: Patch | null; undoGap?: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fn = new Function("figma", "H", `return (async () => {\n${code}\n})()`);
    const value = await Promise.race([
      fn(log || !quiet ? recording(log, quiet ? () => {} : auto.point) : figma, makeH(images, cursors, auto, log, agent, read)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`script not finished after ${Math.round(deadline / 1000)}s: the plugin stopped waiting, it may still be writing — read before retrying`)),
          deadline
        );
      }),
    ]);
    back = log ? { revert: await log.patch(), ...gap(log) } : {};
    const safe = toJSONSafe(value);
    close();
    return { ...context(), value: safe, images, ...back };
  } catch (err: any) {
    // What ran before the throw is still in the file: its revert stays usable
    if (!back) back = log ? { revert: await log.patch().catch(() => null), ...gap(log) } : {};
    close();
    return {
      ...context(),
      images,
      error: (err && err.message) || String(err),
      at: locate(err, code),
      ...back,
    };
  } finally {
    clearTimeout(timer);
  }
}
