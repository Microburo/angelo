// Agent cursor: a labelled arrow that moves across the canvas like a hand,
// so the user can follow a build live. Motion is deliberately imperfect: curved
// path, distance-based speed, tremor and idle drift. It stays near its work: the
// last position carries over from one exec to the next.
// Figma only repaints when the script yields, hence the 16 ms pauses.

import { loadFont } from "./fonts";
import { handingOver, ringOn, watchRing } from "./selection";

const ACCENT = { r: 0xd9 / 255, g: 0x77 / 255, b: 0x57 / 255 };
const WHITE = { r: 1, g: 1, b: 1 };
const ARROW = "M 0 0 L 0 17 L 4.6 12.8 L 7.6 19.6 L 10.4 18.4 L 7.4 11.6 L 13.4 11.6 Z";
const FRAME_MS = 16;

// Figma throttles plugin timers when it is not the active app (16 ms → up to 1 s): every
// animation frame then costs that much. Each timer that fires says how late it was, so the
// cursor jumps instead of gliding while it lasts, and glides again as soon as it stops.
const LAG_MS = 100;
let lagging = false;
// One late timer only says the thread was busy (a script building its nodes): throttling is a
// second late timer, set after the first one fired.
let lateAt = 0;
const mark = (started: number, late: number) => {
  if (late <= LAG_MS) {
    lagging = false;
    lateAt = 0;
  } else if (!lateAt) lateAt = Date.now();
  else if (started >= lateAt) lagging = true;
};
export const throttled = () => lagging;
export const pause = (ms: number) =>
  new Promise<void>((r) => {
    const t = Date.now();
    setTimeout(() => {
      mark(t, Date.now() - t - ms);
      r();
    }, ms);
  });
// Sizes, distances and speeds are meant in screen pixels: canvas units per screen pixel
const px = () => 1 / (figma.viewport.zoom || 1);
const OVERLAY = /^angelo-(cursor|ring)$/;
const rand = (a: number, b: number) => a + Math.random() * (b - a);

// Multicolour angular gradient, closed loop
const RAINBOW: ColorStop[] = [
  "#ff5f6d", "#ffb347", "#f9f871", "#4cd964", "#38bdf8", "#8b5cf6", "#ff5f6d",
].map((h, i, a) => {
  const n = parseInt(h.slice(1), 16);
  return { position: i / (a.length - 1), color: { r: (n >> 16) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255, a: 1 } };
});
const TICK_MS = 33;

// Where each agent's previous cursor stopped (plugin main outlives each exec)
const lasts = new Map<string, [number, number]>();
// Cursors left idling on their node between execs (c.hold()), one per agent, each taken over by
// that agent's next cursor
const held = new Map<string, { stop: () => void; nodes: SceneNode[] }>();
const HOLD_MAX_MS = 300000;
const WANDER_PX = 280; // a held cursor's longest hop inside its zone, per axis, on screen
// What the held cursor types in its tag while it waits (capture running in the page)
const MUSINGS = [
  "I don't know who I am", "is this a div or a span?", "counting pixels...", "waiting for the lazy images",
  "kerning is a state of mind", "who put 3 wrappers here?", "I should have stayed in CSS", "z-index: 9999, really?",
  "is anybody reading this?", "scroll, scroll, scroll", "I miss the grid", "just one more breakpoint",
  "measuring the unmeasurable", "this font looks familiar", "do I have a body?", "auto-layout or nothing",
  "the page is longer than I thought", "borrowing a few hex codes", "whose hero image is this?",
  "I think, therefore I render", "any cookie left?", "hold on, the carousel moved",
  "accepting all cookies, emotionally", "this margin has no meaning", "!important, they said",
  "the footer is further than it looks", "16 px of pure hope", "somebody centered this by hand",
  "flexbox knows what it did", "rounding up, nobody will know", "that shadow has 4 layers, why",
  "is 1.33 px a real number?", "the sticky header follows me", "lorem ipsum, my old friend",
  "this icon was 24 px once", "hover states I'll never see", "negotiating with a modal",
  "the skeleton is still loading", "rem or em, I forget who I am", "this gradient goes on and on",
  "I saw a hidden div, I said nothing", "pretending the sidebar isn't there", "one more wrapper, why not",
  "what's behind the overlay?", "that button is lying to me", "transparent, but at what cost",
  "the alt text says nothing", "the grid has 12 feelings", "rgba(0, 0, 0, 0.5) again",
  "inhaling a stylesheet", "a tooltip nobody will hover", "aspect ratio, a life choice",
  "the viewport is all I know", "I've seen things in the shadow DOM", "dark mode? not today",
  "that font took 3 seconds to arrive", "almost pixel perfect, almost", "reading the page, not the room",
  "the spinner never told me why", "looking for the fold", "a border or a very thin div?",
  "translateY(-50%), of course", "this hero has no cape", "line-height, the eternal question",
  "the marquee won't stop for me", "padding my feelings", "someone animated the logo",
  "there is no such thing as a block", "a text inside a span inside a span", "overflow: hidden, like me",
  "the placeholder has more to say", "the footer has 40 links, I'm fine", "was that a video or a gif?",
  "I only render what I'm shown", "nesting is a way of life", "every card looks the same to me",
  "the hamburger has 3 lines, I checked", "opacity: 0, still there", "ten thousand nodes, no big deal",
  "that's not a button, that's a div", "someone typed 13.5 px on purpose", "a very confident serif",
  "lost in a media query", "the logo is an svg in an svg", "waiting for the page to stop moving",
  "this card wants to be a component", "dreaming of auto-layout", "the map is not the territory",
  "the DOM goes deep tonight", "copying the vibe, not the code", "same blue, different hex",
  "is this hydration or a mood?", "tiptoeing past the newsletter popup", "a bounding box walks into a bar",
  "nothing is absolute, except this", "I blinked and the banner changed", "all this for a rounded corner",
  "the accordion knows my secrets", "somewhere, a 1 px gap", "I came for the text, stayed for the padding",
];
// No name: every held cursor (a job that ends)
export const release = (name?: string) => {
  for (const [k, h] of Array.from(held)) if (name === undefined || k === name) h.stop();
};

// Agents on a note in Working (told by the bridge through the panel): their held cursor stays over
// its zone until the note is no longer Working, whatever its own time limit
const TASK_HOLD_MS = 30 * 60 * 1000;
const tasks = new Set<string>();
// when each agent's note left Working: the exec carrying the finish may hold its cursor just after
const leftAt = new Map<string, number>();
const ENDED_MS = 5000;
// Claude's turn ended: its cursor goes, unless the agent is still on a note in Working
export const releaseIdle = (name = "main") => {
  if (!tasks.has(name)) release(name);
};
export const setTasks = (agents: unknown) => {
  const now = new Set(Array.isArray(agents) ? agents.filter((a): a is string => typeof a === "string") : []);
  for (const name of Array.from(tasks)) {
    if (now.has(name)) continue;
    // no held cursor yet: the exec carrying the finish is still in its closing pass, its hold
    // reads this when it begins
    if (held.has(name)) release(name);
    else leftAt.set(name, Date.now());
  }
  now.forEach((a) => leftAt.delete(a));
  tasks.clear();
  now.forEach((a) => tasks.add(a));
};

export interface Ring {
  // Outlines the node (eased), or hides when null
  follow: (target: SceneNode | null) => void;
  // Outlives the exec (left out of its cleanup); returns its nodes
  keep: () => SceneNode[];
  // Bounds of the node it outlines (absolute), null when none
  zone: () => Rect | null;
  done: () => void;
}

// Animated gradient outline around the node being worked on. Its own setTimeout
// loop advances whenever the script yields (cursor moves, pauses, awaits).
// Keeps the overlay (ring, cursor) above frames created after it on the page; moves nothing
// while only other overlays are above it (two agents' cursors would swap places on every tick).
function raise(nodes: SceneNode[]) {
  const page = figma.currentPage;
  const kids = page.children;
  let left = nodes.length;
  let covered = false;
  for (let i = kids.length - 1; i >= 0 && left > 0 && !covered; i--) {
    if (nodes.indexOf(kids[i]) >= 0) left--;
    else covered = !OVERLAY.test(kids[i].name);
  }
  if (!covered) return;
  for (const n of nodes) if (!n.removed && n.parent === page) page.appendChild(n);
}

// Overlays nobody animates any more (plugin closed or reloaded while a cursor was held)
export function sweep() {
  const kept = new Set<SceneNode>();
  held.forEach((h) => h.nodes.forEach((n) => kept.add(n)));
  for (const n of figma.currentPage.children.slice()) if (OVERLAY.test(n.name) && !kept.has(n)) n.remove();
}

// `progress` = the cursor's glide progress (0 → 1): the ring travels with the cursor instead of ahead of it.
// `each` runs on every tick (the cursor keeps its size on screen with it).
export function makeRing(live: Set<SceneNode>, above: SceneNode[] = [], progress?: () => number, each?: () => void): Ring {
  const make = (blur: number, opacity: number) => {
    const r = figma.createRectangle();
    figma.currentPage.appendChild(r);
    r.name = "angelo-ring";
    r.fills = [];
    r.strokeAlign = "OUTSIDE";
    r.opacity = opacity;
    r.visible = false;
    if (blur) r.effects = [{ type: "LAYER_BLUR", blurType: "NORMAL", radius: blur, visible: true } as Effect];
    live.add(r);
    return r;
  };
  const glow = make(4, 0.18);
  const line = make(0, 1);
  const rings = [glow, line];

  let target: SceneNode | null = null;
  // what is selected under the ring stays set aside as long as the ring is on it
  const unwatch = watchRing(line, () => target);
  let box = { x: 0, y: 0, w: 0, h: 0 };
  let from = box;
  let angle = 0;
  let stopped = false;
  let due = 0;

  const draw = () => {
    if (target && !target.removed) {
      const b = target.absoluteBoundingBox;
      if (b) {
        // aim = point on the way from the previous box to the target, as far as the cursor got
        const t = progress && from.w ? progress() : 1;
        const aim = { x: from.x + (b.x - from.x) * t, y: from.y + (b.y - from.y) * t, w: from.w + (b.width - from.w) * t, h: from.h + (b.height - from.h) * t };
        const k = box.w && !lagging ? 0.5 : 1;
        box = {
          x: box.x + (aim.x - box.x) * k,
          y: box.y + (aim.y - box.y) * k,
          w: box.w + (aim.w - box.w) * k,
          h: box.h + (aim.h - box.h) * k,
        };
      }
      angle += 0.12;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const paint: GradientPaint = {
        type: "GRADIENT_ANGULAR",
        gradientStops: RAINBOW,
        gradientTransform: [
          [c, s, 0.5 - 0.5 * c - 0.5 * s],
          [-s, c, 0.5 + 0.5 * s - 0.5 * c],
        ],
      };
      const weight = 1 / figma.viewport.zoom; // 1 px on screen
      for (const r of rings) {
        r.x = box.x;
        r.y = box.y;
        r.resize(Math.max(1, box.w), Math.max(1, box.h));
        r.strokes = [paint];
        r.strokeWeight = r === glow ? weight * 3 : weight;
        r.visible = true;
      }
      raise([...rings, ...above]);
    }
  };
  const tick = () => {
    if (stopped || line.removed) return;
    if (due) mark(due - TICK_MS, Date.now() - due);
    if (each) each();
    draw();
    due = Date.now() + TICK_MS;
    setTimeout(tick, TICK_MS);
  };
  setTimeout(tick, 0);

  return {
    follow: (t) => {
      if (t !== target) from = { ...box };
      target = t;
      if (t) ringOn(t);
      if (!t) for (const r of rings) r.visible = false;
      // throttled timers: the next tick is up to 1 s away, the cursor may be gone by then
      else if (lagging && !stopped && !line.removed) draw();
    },
    keep: () => {
      for (const r of rings) live.delete(r);
      return rings.slice();
    },
    zone: () => (target && !target.removed ? target.absoluteBoundingBox : null),
    done: () => {
      stopped = true;
      for (const r of rings) {
        live.delete(r);
        if (!r.removed) r.remove();
      }
      unwatch();
    },
  };
}

export interface StageOptions {
  name: string;
  width: number;
  height?: number;
  // Places the frame 300 px right of this node (root spacing)
  after?: SceneNode;
  x?: number;
  y?: number;
}

export interface Cursor {
  node: GroupNode;
  ring: Ring;
  // Creates the empty root frame at its final size and place, shown right away
  stage: (o: StageOptions) => Promise<FrameNode>;
  // Point (absolute canvas coords) or node → glides to it, in at most maxMs
  to: (target: SceneNode | [number, number], maxMs?: number) => Promise<void>;
  // Stays put with a slight drift
  idle: (ms: number) => Promise<void>;
  // Moves to the node, maybe hesitates, shows it, lingers
  reveal: (node: SceneNode) => Promise<void>;
  // Fast build step: glides to the (hidden) node in at most maxMs, then shows it
  put: (node: SceneNode, maxMs?: number) => Promise<void>;
  // Ends the exec but stays: idles on its node with the ring until the agent's next cursor takes
  // over, or maxMs; muse: types musings in its tag meanwhile (a capture running)
  hold: (maxMs?: number, muse?: boolean) => void;
  done: () => void;
}

// `live` tracks cursors of the current exec so runExec can remove leftovers on error.
export async function makeCursor(live: Set<SceneNode>, name = "main"): Promise<Cursor> {
  handingOver(() => release(name));
  // Leftovers of an exec cut short (timeout, plugin reloaded): its `live` set is gone, so nothing
  // removed them. This agent's held cursor was just released: any other one on the page that no
  // other agent holds is an orphan.
  const kept = new Set<SceneNode>();
  held.forEach((h) => h.nodes.forEach((n) => kept.add(n)));
  for (const n of figma.currentPage.children.slice()) if (OVERLAY.test(n.name) && !live.has(n) && !kept.has(n)) n.remove();
  const font = { family: "Inter", style: "Semi Bold" };
  await loadFont(font);

  const arrow = figma.createVector();
  figma.currentPage.appendChild(arrow);
  arrow.vectorPaths = [{ windingRule: "NONZERO", data: ARROW }];
  arrow.fills = [{ type: "SOLID", color: ACCENT }];
  arrow.strokes = [{ type: "SOLID", color: WHITE }];
  arrow.strokeWeight = 1.2;

  const tag = figma.createFrame();
  figma.currentPage.appendChild(tag);
  tag.layoutMode = "HORIZONTAL";
  tag.primaryAxisSizingMode = "AUTO";
  tag.counterAxisSizingMode = "AUTO";
  tag.paddingLeft = 8;
  tag.paddingRight = 8;
  tag.paddingTop = 3;
  tag.paddingBottom = 4;
  tag.cornerRadius = 10;
  tag.fills = [{ type: "SOLID", color: ACCENT }];
  tag.x = 12;
  tag.y = 18;

  const label = figma.createText();
  tag.appendChild(label);
  label.fontName = font;
  label.fontSize = 12;
  label.characters = name;
  label.fills = [{ type: "SOLID", color: WHITE }];

  // A group, not a frame: top-level frames show their name on the canvas
  arrow.x = 0;
  arrow.y = 0;
  const node = figma.group([arrow, tag], figma.currentPage);
  node.name = "angelo-cursor";
  live.add(node);

  // Resume where the last cursor stopped, else the middle of the viewport
  const vb = figma.viewport.bounds;
  const last = lasts.get(name);
  const seen = last && last[0] >= vb.x && last[0] <= vb.x + vb.width && last[1] >= vb.y && last[1] <= vb.y + vb.height;
  [node.x, node.y] = seen && last ? last : [vb.x + vb.width / 2, vb.y + vb.height / 2];

  // Same size on screen at any zoom, like the ring's stroke (at 10 % the tag was 1 px high)
  let scale = 1;
  const fit = () => {
    if (node.removed) return;
    const want = Math.max(0.25, Math.min(64, px()));
    if (Math.abs(want / scale - 1) < 0.02) return;
    try {
      node.rescale(want / scale);
      scale = want;
    } catch {}
  };
  fit();

  // Points at the element itself: small ones in their centre, texts at the start of
  // their first line, larger ones just inside their top-left corner
  const pointIn = (n: SceneNode): [number, number] => {
    const b = n.absoluteBoundingBox || { x: n.x, y: n.y, width: n.width, height: n.height };
    const u = px();
    const j = () => rand(-2, 2) * u;
    if (b.width <= 64 * u && b.height <= 64 * u) return [b.x + b.width / 2 + j(), b.y + b.height / 2 + j()];
    if (n.type === "TEXT") {
      const fs = typeof n.fontSize === "number" ? n.fontSize : 16;
      return [b.x + Math.min(6 * u, b.width / 4) + j(), b.y + Math.min(b.height / 2, fs * 0.6) + j()];
    }
    return [b.x + Math.min(16 * u, b.width / 4) + j(), b.y + Math.min(16 * u, b.height / 4) + j()];
  };

  // Glide progress of the current move, read by the ring
  let glide = 1;

  // Quick start, long settle
  const ease = (t: number) =>
    t < 0.35 ? (t / 0.35) * (t / 0.35) * 0.3 : 0.3 + 0.7 * (1 - Math.pow(1 - (t - 0.35) / 0.65, 3));

  const to = async (target: SceneNode | [number, number], maxMs = 900) => {
    glide = 0;
    // Removed mid-glide (auto cursor closed by H.cursor() or its drain budget while a pump
    // was in flight): any access on the removed node throws, as an unhandled rejection
    if (node.removed) return;
    const [x, y] = Array.isArray(target) ? target : pointIn(target);
    const x0 = node.x;
    const y0 = node.y;
    const dx = x - x0;
    const dy = y - y0;
    // screen distance: the same glide at any zoom
    const d = Math.hypot(dx, dy) / px();
    if (d < 1 || lagging) {
      node.x = x;
      node.y = y;
      glide = 1;
      return;
    }
    const ms = Math.max(1, Math.min(maxMs, (160 + 120 * Math.log2(1 + d / 30)) * rand(0.85, 1.2)));
    const bend = rand(0.03, 0.1) * (Math.random() < 0.5 ? -1 : 1);
    const cx = x0 + dx * rand(0.3, 0.6) - dy * bend;
    const cy = y0 + dy * rand(0.3, 0.6) + dx * bend;
    // Paced by the clock, not by frames: a timer that fires late (16 ms asked, 50–100 ms got while
    // a script builds) skips ahead on the path instead of stretching the glide
    const t0 = Date.now();
    for (;;) {
      if (node.removed) return;
      const p = Math.min(1, (Date.now() - t0) / ms);
      const k = p === 1 ? 1 : ease(p);
      glide = k;
      const u = 1 - k;
      const tremor = u * 0.8 * px();
      node.x = u * u * x0 + 2 * u * k * cx + k * k * x + rand(-tremor, tremor);
      node.y = u * u * y0 + 2 * u * k * cy + k * k * y + rand(-tremor, tremor);
      if (p === 1) return;
      await pause(FRAME_MS);
      // timers turned slow mid-glide: land now, the remaining frames would cost up to 1 s each
      if (lagging && !node.removed) {
        node.x = x;
        node.y = y;
        glide = 1;
        return;
      }
    }
  };

  const idle = async (ms: number) => {
    if (lagging || node.removed) return;
    const bx = node.x;
    const by = node.y;
    const end = Date.now() + ms;
    let ox = 0;
    let oy = 0;
    while (Date.now() < end && !node.removed && !lagging) {
      const u = px();
      ox = Math.max(-3, Math.min(3, ox + rand(-0.6, 0.6)));
      oy = Math.max(-3, Math.min(3, oy + rand(-0.6, 0.6)));
      node.x = bx + ox * u;
      node.y = by + oy * u;
      await pause(40);
    }
  };

  const ring = makeRing(live, [node], () => glide, fit);

  const stage = async (o: StageOptions) => {
    const f = figma.createFrame();
    figma.currentPage.insertChild(figma.currentPage.children.indexOf(node), f);
    f.name = o.name;
    f.resize(o.width, o.height || 100);
    f.fills = [{ type: "SOLID", color: WHITE }];
    if (o.after) {
      f.x = o.after.x + o.after.width + 300;
      f.y = o.after.y;
    } else {
      f.x = o.x || 0;
      f.y = o.y || 0;
    }
    figma.viewport.scrollAndZoomIntoView([f]);
    // A new frame resets the cursor: it starts on the frame, wherever it was left before
    node.x = f.x + Math.min(120, f.width / 4);
    node.y = f.y + Math.min(80, f.height / 4);
    ring.follow(f);
    await pause(FRAME_MS);
    // a glide slow enough to be followed by eye (the first block waits behind it)
    await to([f.x + 24, f.y + 14], 460);
    await idle(190);
    return f;
  };

  const reveal = async (n: SceneNode) => {
    ring.follow(n);
    await to(n);
    if (Math.random() < 0.2) await idle(rand(120, 300));
    n.visible = true;
    await idle(rand(140, 320));
  };

  // holdMs: the cursor rests on the shown node so the ring animates around it
  const put = async (n: SceneNode, maxMs = 80, holdMs = 0) => {
    ring.follow(n);
    await to(n, maxMs);
    n.visible = true;
    if (holdMs) await idle(holdMs);
  };

  const done = () => {
    if (!node.removed) lasts.set(name, [node.x, node.y]);
    ring.done();
    live.delete(node);
    if (!node.removed) node.remove();
  };

  // A point inside the ring's zone, on screen: where a held cursor goes next (null: stay put)
  const spot = (): [number, number] | null => {
    const z = ring.zone();
    if (!z) return null;
    const vb = figma.viewport.bounds;
    const u = px();
    // the tag hangs right of and below the arrow: kept on screen too
    const x0 = Math.max(z.x, vb.x);
    const y0 = Math.max(z.y, vb.y);
    const x1 = Math.min(z.x + z.width, vb.x + vb.width - 80 * u);
    const y1 = Math.min(z.y + z.height, vb.y + vb.height - 48 * u);
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < 24 * u || h < 24 * u) return null;
    const ix = Math.min(24 * u, w * 0.1);
    const iy = Math.min(24 * u, h * 0.1);
    // a hand at work moves on by a few hundred pixels: it does not cross a whole page every time
    const near = (lo: number, hi: number, at: number) => {
      const a = Math.max(lo, at - WANDER_PX * u);
      const b = Math.min(hi, at + WANDER_PX * u);
      return a < b ? rand(a, b) : rand(lo, hi);
    };
    return [near(x0 + ix, x1 - ix, node.x), near(y0 + iy, y1 - iy, node.y)];
  };

  const hold = (maxMs = HOLD_MAX_MS, muse = true) => {
    held.get(name)?.stop();
    live.delete(node);
    const nodes = [node as SceneNode, ...ring.keep()];
    // works over the zone: rests with a slight drift, then glides to another spot of it
    let bx = node.x;
    let by = node.y;
    let move: { x0: number; y0: number; x: number; y: number; cx: number; cy: number; t0: number; ms: number } | null = null;
    let next = Date.now() + rand(700, 1600);
    let mused = 0;
    const start = Date.now();
    const end = start + maxMs;
    let ox = 0;
    let oy = 0;
    let on = true;
    // typed one letter at a time, kept a moment, then the next one (shuffled, none twice in a row)
    const queue: string[] = [];
    let phrase = "";
    let typed = 0;
    let rest = 25;
    const set = (text: string) => {
      try { label.characters = text; } catch { /* the tag is gone: the cursor stops on its next tick */ }
    };
    const musing = () => {
      if (label.removed) return;
      if (rest > 0) return void rest--;
      if (typed < phrase.length) {
        typed++;
        set(phrase.slice(0, typed));
        rest = typed === phrase.length ? 55 : 1;
        return;
      }
      if (!queue.length) queue.push(...MUSINGS.filter((m) => m !== phrase).sort(() => Math.random() - 0.5));
      phrase = queue.pop() as string;
      typed = 0;
      set("|");
      rest = 6;
    };
    const drift = () => {
      if (!on) return;
      // removed from outside (deleted by hand, swept): the ring goes too, what it held comes back
      if (node.removed) return stop();
      const now = Date.now();
      if (now > end && !(tasks.has(name) && now < start + TASK_HOLD_MS)) return stop();
      // its note is done (the finish may arrive before or after this hold began)
      const left = leftAt.get(name);
      if (left && !tasks.has(name)) {
        // read once: the agent's next call, a moment later, lingers as usual
        leftAt.delete(name);
        if (left > start - ENDED_MS) return stop();
      }
      if (muse && now - mused >= 40) {
        mused = now;
        musing();
      }
      if (move) {
        // paced by the clock, like to()
        const p = lagging ? 1 : Math.min(1, (now - move.t0) / move.ms);
        const k = p === 1 ? 1 : ease(p);
        const u = 1 - k;
        node.x = u * u * move.x0 + 2 * u * k * move.cx + k * k * move.x;
        node.y = u * u * move.y0 + 2 * u * k * move.cy + k * k * move.y;
        if (k === 1) {
          bx = move.x;
          by = move.y;
          ox = 0;
          oy = 0;
          move = null;
          next = now + rand(900, 2400);
        }
        setTimeout(drift, move ? FRAME_MS : 40);
        return;
      }
      if (now > next) {
        const p = spot();
        next = now + rand(900, 2400);
        if (p) {
          const [x, y] = p;
          if (lagging) {
            // throttled timers: one jump, no frames
            bx = x;
            by = y;
          } else {
            const dx = x - node.x;
            const dy = y - node.y;
            const d = Math.hypot(dx, dy) / px();
            const ms = Math.min(1100, 260 + 140 * Math.log2(1 + d / 30)) * rand(0.85, 1.2);
            const bend = rand(0.04, 0.12) * (Math.random() < 0.5 ? -1 : 1);
            move = { x0: node.x, y0: node.y, x, y, cx: node.x + dx * rand(0.3, 0.6) - dy * bend, cy: node.y + dy * rand(0.3, 0.6) + dx * bend, t0: now, ms };
            setTimeout(drift, FRAME_MS);
            return;
          }
        }
      }
      ox = Math.max(-3, Math.min(3, ox + rand(-0.6, 0.6)));
      oy = Math.max(-3, Math.min(3, oy + rand(-0.6, 0.6)));
      node.x = bx + ox * px();
      node.y = by + oy * px();
      setTimeout(drift, 40);
    };
    const stop = () => {
      if (!on) return;
      on = false;
      if (held.get(name)?.stop === stop) held.delete(name);
      done();
    };
    held.set(name, { stop, nodes });
    drift();
  };

  return { node, ring, stage, to, idle, reveal, put, hold, done };
}
