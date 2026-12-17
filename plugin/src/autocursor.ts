// Automatic agent cursor: any write (exec or apply) shows the cursor and the
// gradient ring on the nodes it touches, without code in the script.
// - created lazily on the first change; nodes a script only fetched are shown when nothing changed
// - stays in the designer's view: an off-screen node is skipped while something on screen is shown
// - apply knows its targets: visit(node) glides there before the change lands
// - exec listens to nodechange; reflow-only changes (a hug parent resizing, a fill
//   child following) are ignored unless nothing else changed
// - a script that calls H.cursor() takes over: the auto cursor steps aside
// Changes are delivered when the script yields, in batches ~100 ms later; a fully
// synchronous script only shows the closing pass.

import { Cursor, makeCursor, pause, throttled } from "./cursor";

// Few nodes → precise (glide + dwell on each) · beyond PRECISE_MAX → bulk: the sections the changes
// belong to (children of a top-level frame), each shown once like a precise node. Hopping over the
// last leaves changed (40 ms each, no dwell) showed a 64-text edit as a 0.8 s flicker.
const PRECISE_MAX = 12;
const STEP_MS = 160; // precise: glide per node
const HOP_MS = 40; // rush: shortest glide
const DWELL_MS = 70; // stays on each node so the ring is seen around it
const SECTION_DWELL_MS = 260; // bulk: a section is larger, the ring needs longer to settle around it
const SECTION_MAX = 8; // bulk: sections shown per job (first ones seen)
const QUEUE_MAX = 10; // pending nodes kept (latest win)
const DRAIN_MS = 2000; // closing pass budget, well under the 30 s exec timeout
const DRAIN_SECTIONS_MS = 3000; // same in bulk: up to SECTION_MAX sections, each long enough to be seen
// The closing pass runs after the reply and is cut short as soon as a request waits (hurry): it
// shows fewer nodes, each long enough to follow, rather than all of them in a flicker
const DRAIN_KEEP = 6; // precise: nodes shown by the closing pass (latest win)
const DRAIN_GLIDE_MS = 420; // closing pass: longest glide per node (the cursor's own pace below that)
const DRAIN_DWELL_MS = 280; // closing pass: longest rest per node
const RUSH_MS = 600; // same, once another request is waiting behind the closing pass
const RUSH_KEEP = 3; // nodes shown in that time (latest win)
const VISIT_MS = 3000; // apply: past this, the ring jumps from node to node
const VISIT_KEEP = 3; // apply: nodes (or sections) the cursor glides to and rests on; past them the ring jumps
const REST_MS = 225; // stays on the last node before leaving
// Then stays, working over the ring's zone, until the agent's next call takes it over or its note
// is finished (the model thinks between calls, often longer than a few seconds)
export const LINGER_MS = 90000;
const SETTLE_MS = 150; // nodechange events come in batches ~100 ms after the write

// Properties that change as a consequence of layout, not of the script's intent
const REFLOW = new Set(["x", "y", "width", "height", "relativeTransform", "minWidth", "maxWidth", "minHeight", "maxHeight"]);

export interface AutoCursor {
  // apply: shows the node about to change (cursor glides there, ring around it)
  visit: (n: SceneNode) => Promise<void>;
  // exec: a node the script fetched by id, shown like a change (queued, nothing awaited)
  point: (n: BaseNode | null) => void;
  // Script drives its own cursor: remove ours and stop listening
  yieldTo: () => void;
  // End of the job: show what is left (capped), then remove the cursor
  finish: () => Promise<void>;
  // Another request waits behind the closing pass: show the rest quickly
  hurry: () => void;
}

const isCursorNode = (n: BaseNode | null): boolean => {
  for (let p = n; p && p.type !== "PAGE"; p = p.parent) if (/^angelo-(cursor|ring)$/.test(p.name)) return true;
  return false;
};

// The nearest node the user can actually see
const visibleOf = (n: SceneNode): SceneNode | null => {
  let best: SceneNode | null = null;
  for (let p: BaseNode | null = n; p && p.type !== "PAGE" && p.type !== "DOCUMENT"; p = p.parent) {
    const s = p as SceneNode;
    if (!s.visible) best = null;
    else if (!best && s.absoluteBoundingBox && s.width > 0 && s.height > 0) best = s;
  }
  return best;
};

// The child of a top-level frame that holds n (n itself when it is top-level or one level below)
// Whether n is (at least partly) on screen; no viewport (fake plugin) counts as on screen
const onScreen = (n: SceneNode | null): boolean => {
  const b = n && !n.removed ? n.absoluteBoundingBox : null;
  const vb = figma.viewport && figma.viewport.bounds;
  if (!b || !vb) return true;
  return b.x < vb.x + vb.width && b.x + b.width > vb.x && b.y < vb.y + vb.height && b.y + b.height > vb.y;
};

const sectionOf = (n: SceneNode): SceneNode => {
  let s = n;
  for (let p = n.parent; p && p.type !== "PAGE" && p.type !== "DOCUMENT"; p = p.parent) {
    if (p.parent && p.parent.type === "PAGE") return s;
    s = p as SceneNode;
  }
  return s;
};

// listen: exec (unknown targets, nodechange) · false: apply (visit per target, `expected` known up front)
// name: the agent shown on the cursor (main or a helper)
export function autoCursor(listen: boolean, expected = 0, name = "main"): AutoCursor {
  const page = figma.currentPage;
  const live = new Set<SceneNode>();
  const queue: SceneNode[] = [];
  const reflow: SceneNode[] = [];
  const fetched: SceneNode[] = [];
  let cursor: Cursor | null = null;
  let starting: Promise<void> | null = null;
  let off = false;
  let pumping: Promise<void> | null = null;
  let draining = false;
  let drainEnd = 0;
  let rushEnd = 0;
  // batches of changes received (finish waits for the one its last writes produce)
  let batches = 0;
  const t0 = Date.now();
  // exec: switches to bulk once more distinct nodes than PRECISE_MAX have changed
  const seen = new Set<string>();
  const bulk = () => expected > PRECISE_MAX || seen.size > PRECISE_MAX;
  // bulk: sections queued so far (each shown once), and whether the queue was converted to them
  const sections = new Set<SceneNode>();
  let sectioned = false;
  const addSection = (v: SceneNode) => {
    const s = visibleOf(sectionOf(v)) || v;
    if (sections.has(s) || sections.size >= SECTION_MAX) return false;
    sections.add(s);
    queue.push(s);
    return true;
  };
  // past PRECISE_MAX: the nodes still queued give way to their sections
  const toBulk = () => {
    if (sectioned || !bulk()) return;
    sectioned = true;
    for (const v of queue.splice(0)) addSection(v);
  };
  // the node the cursor is on: a change on it again (a rename and back, a style then a fill)
  // does not glide in place and dwell a second time
  let current: SceneNode | null = null;
  // apply: glides done so far (VISIT_KEEP)
  let visits = 0;

  const show = async (n: SceneNode, maxMs: number, dwell: number) => {
    if (!cursor || n.removed) return;
    current = n;
    cursor.ring.follow(n);
    await cursor.to(n, maxMs);
    // in short beats: a request that starts waiting cuts the rest short
    const end = Date.now() + dwell;
    while (cursor && !cursor.node.removed && !rushEnd && !throttled() && Date.now() < end) await cursor.idle(Math.min(80, end - Date.now()));
  };

  const pump = async () => {
    while (queue.length && cursor && !off) {
      if (rushEnd && queue.length > RUSH_KEEP) queue.splice(0, queue.length - RUSH_KEEP);
      const n = queue.shift()!;
      if (n === current) continue;
      // Off screen while there is something on screen to show: skipped, the cursor does not
      // leave the designer's view to visit a far frame and come back
      if (!onScreen(n) && ((current && onScreen(current)) || queue.some(onScreen))) continue;
      const dwell = sectioned ? SECTION_DWELL_MS : DWELL_MS;
      // what is left of the rush budget, shared between the nodes still to show
      if (rushEnd) await show(n, Math.max(HOP_MS, Math.min(STEP_MS, (rushEnd - Date.now()) / (queue.length + 1))), 0);
      else if (!draining) await show(n, STEP_MS, dwell);
      else {
        // what is left of the drain budget, shared the same way: 60 % gliding, 40 % resting
        const each = Math.max(0, drainEnd - Date.now()) / (queue.length + 1);
        await show(n, Math.max(STEP_MS, Math.min(DRAIN_GLIDE_MS, each * 0.6)), Math.max(dwell, Math.min(DRAIN_DWELL_MS, each * 0.4)));
      }
    }
  };
  const kick = () => {
    if (!pumping) pumping = pump().finally(() => (pumping = null));
  };

  const ensure = () => {
    if (cursor || off) return Promise.resolve();
    if (!starting) {
      starting = makeCursor(live, name)
        .then((c) => {
          if (off) c.done();
          else cursor = c;
        })
        .catch(() => {})
        .finally(() => (starting = null));
    }
    return starting;
  };

  const push = (into: SceneNode[], v: SceneNode) => {
    const i = into.indexOf(v);
    if (i >= 0) into.splice(i, 1);
    into.push(v);
    if (into.length > QUEUE_MAX) into.splice(0, into.length - QUEUE_MAX);
  };

  const onChange = (e: NodeChangeEvent) => {
    if (off) return;
    batches++;
    let added = false;
    for (const ch of e.nodeChanges) {
      if (ch.type === "DELETE" || ch.origin !== "LOCAL" || ch.node.removed) continue;
      const n = ch.node as SceneNode;
      if (isCursorNode(n)) continue;
      const v = visibleOf(n);
      if (!v) continue;
      if (ch.type === "PROPERTY_CHANGE" && ch.properties.every((p) => REFLOW.has(p))) {
        push(reflow, v);
        continue;
      }
      seen.add(n.id);
      toBulk();
      if (sectioned) added = addSection(v) || added;
      else {
        push(queue, v);
        added = true;
      }
    }
    if (added) ensure().then(kick);
  };

  let listening = false;
  if (listen) {
    try {
      page.on("nodechange", onChange);
      listening = true;
    } catch {}
  }
  const unlisten = () => {
    if (!listening) return;
    listening = false;
    try {
      page.off("nodechange", onChange);
    } catch {}
  };

  // linger: the cursor stays on its last node (end of the pass), else it is removed (taken over)
  const close = (linger = false) => {
    off = true;
    unlisten();
    queue.length = 0;
    if (cursor) linger ? cursor.hold(LINGER_MS, false) : cursor.done();
    cursor = null;
    live.forEach((n) => {
      try {
        if (!n.removed) n.remove();
      } catch {}
    });
  };

  return {
    visit: async (n) => {
      if (off) return;
      const v = visibleOf(n);
      if (!v) return;
      await ensure();
      if (!cursor) return;
      // throttled timers (Figma in the background): every glide costs a full timer beat, the ring jumps
      const late = Date.now() - t0 > VISIT_MS || visits >= VISIT_KEEP || throttled();
      if (!bulk()) {
        if (!onScreen(v) && current && onScreen(current)) return;
        if (late) cursor.ring.follow(v);
        else if (v !== current) {
          visits++;
          await show(v, STEP_MS, DWELL_MS);
        }
      } else {
        // bulk: the target's section, the first time one of its nodes changes (late: the ring
        // jumps to it, it does not start hopping over the leaves)
        const s = visibleOf(sectionOf(v)) || v;
        if (sections.has(s)) return;
        if (late) {
          sections.add(s);
          cursor.ring.follow(s);
        } else if (sections.size < SECTION_MAX) {
          sections.add(s);
          visits++;
          await show(s, STEP_MS, SECTION_DWELL_MS);
        }
      }
    },
    // A fetch is not a change: kept aside, shown only when the script changes nothing (a node
    // fetched only to be read, e.g. a colour reference in another frame, sent the cursor there)
    point: (n) => {
      if (off || !n || !("visible" in n) || isCursorNode(n)) return;
      const v = visibleOf(n as SceneNode);
      if (v) push(fetched, v);
    },
    yieldTo: () => close(),
    finish: async () => {
      if (off) return;
      // the script is over: what its last batch brings is already shown at the closing pace
      draining = true;
      drainEnd = Date.now() + DRAIN_MS;
      if (listening) {
        // The last changes reach the listener only once the script has yielded, in batches: wait
        // for the one that follows the script's end, cursor already shown or not (a script that
        // fetched a frame, then built inside it, showed the frame and never what it built)
        const t = Date.now();
        const had = batches;
        while (batches === had && Date.now() - t < SETTLE_MS) await pause(16);
        // One more beat for the rest of the batch, only when a change was seen: a timer
        // costs up to 1 s in Figma, and a read-only script has nothing left to wait for
        // (throttled timers: the wait above was a full beat already, the batch is in)
        if ((cursor || starting || queue.length || reflow.length) && !(throttled() && Date.now() - t >= SETTLE_MS)) await pause(16);
        unlisten();
        // Only reflow seen (a script that only moved or resized nodes): show that
        if (!queue.length && !cursor && reflow.length) queue.push(...reflow);
      }
      // Nothing changed: the nodes the script fetched (as before, a read-only script points at them)
      if (!queue.length && !cursor && fetched.length) queue.push(...fetched);
      if (queue.length) await ensure();
      if (!cursor) return close();
      // precise: the latest nodes, the script's last gestures (sections are capped already)
      if (!sectioned && queue.length > DRAIN_KEEP) queue.splice(0, queue.length - DRAIN_KEEP);
      const budget = sectioned ? DRAIN_SECTIONS_MS : DRAIN_MS;
      drainEnd = Date.now() + budget;
      const end = drainEnd + 1500;
      while ((pumping || queue.length) && Date.now() < end && !off) {
        kick();
        await pause(30);
      }
      if (cursor && !off) {
        // Throttled timers: idle() returns at once. An exec has already waited a beat with the
        // cursor shown; apply has not, its cursor would be removed before it was ever painted.
        if (!throttled()) await cursor.idle(rushEnd ? REST_MS / 2 : REST_MS);
        else if (!listen) await pause(REST_MS);
      }
      close(!off);
    },
    hurry: () => {
      if (!rushEnd) rushEnd = Date.now() + RUSH_MS;
    },
  };
}

// Read / expand: the cursor glides to what the agent is reading, rests there, then leaves.
// Runs beside the read (both yield); the reply does not wait for it. hurry(): another request
// waits behind it, cut the rest short.
const POINT_MAX = 3; // targets shown (a selection of many: the first ones)
const POINT_MS = 900; // rest on the last target so the user sees it
const POINT_MIN_MS = 500; // same, once another request waits behind the pass

export function pointAt(nodes: SceneNode[], name = "main"): { done: Promise<void>; hurry: () => void } {
  let rush = false;
  const live = new Set<SceneNode>();
  const done = (async () => {
    const targets = nodes.map(visibleOf).filter((n): n is SceneNode => !!n).slice(0, POINT_MAX);
    if (!targets.length) return;
    const cursor = await makeCursor(live, name);
    let shown = false;
    try {
      for (const n of targets) {
        if (n.removed) continue;
        cursor.ring.follow(n);
        await cursor.to(n, rush ? HOP_MS : STEP_MS);
        if (!rush) await cursor.idle(DWELL_MS);
      }
      // hurried (a request waits): the glide shortens, but the cursor still rests on the target a moment
      const start = Date.now();
      while (!throttled() && Date.now() < start + (rush ? POINT_MIN_MS : POINT_MS)) await cursor.idle(100);
      if (throttled() && !rush) await pause(REST_MS);
      shown = true;
    } finally {
      if (shown) cursor.hold(LINGER_MS, false);
      else cursor.done();
      live.forEach((n) => {
        try {
          if (!n.removed) n.remove();
        } catch {}
      });
    }
  })().catch(() => {});
  return { done, hurry: () => (rush = true) };
}
