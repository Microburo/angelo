// The designer's selection, set aside while an agent works in it: its outline shakes on screen
// under the changes, and under the agent's ring and cursor animating over it.
// - a write (exec / apply / patch) sets everything selected aside for its duration
// - a ring going to a node sets aside what is selected on it, around it or inside it, for as long
//   as that ring stays there: the read's pointing pass and the cursor lingering between calls included
// It comes back once nothing holds it any more, unless the designer changed the selection meanwhile.

interface Held {
  page: PageNode;
  // what was selected before the first node was set aside, in its order
  order: SceneNode[];
  // set aside, not given back yet
  nodes: SceneNode[];
  // ids left selected by the last set-aside or give-back: anything else is the designer's doing
  rest: string[];
}

let held: Held | null = null;
let writes = 0;
// live rings: the rectangle of each one → the node it is on
const rings = new Map<SceneNode, () => SceneNode | null>();
let onBack: () => void = () => {};
// an agent's cursor is being replaced by its next one: nothing comes back in between
let handover = 0;

const within = (n: BaseNode, root: BaseNode): boolean => {
  for (let p = n.parent; p; p = p.parent) if (p === root) return true;
  return false;
};
const related = (a: SceneNode, b: SceneNode): boolean => a === b || within(a, b) || within(b, a);
const sameIds = (nodes: readonly SceneNode[], ids: string[]): boolean => nodes.length === ids.length && nodes.every((n) => ids.indexOf(n.id) >= 0);
// The selection is still as it was left: no click of the designer since
const untouched = (h: Held): boolean => !h.page.removed && sameIds(h.page.selection, h.rest);

function setAside(pick: (n: SceneNode) => boolean): void {
  const page = figma.currentPage;
  if (held && !untouched(held)) held = null;
  if (held && held.page !== page) {
    // one page at a time: the other page gets its selection back now
    try {
      held.page.selection = held.order.filter((n) => !n.removed);
    } catch {}
    held = null;
  }
  const now = page.selection;
  const out = now.filter(pick);
  if (!out.length) return;
  const left = now.filter((n) => out.indexOf(n) < 0);
  if (!held) held = { page, order: now.slice(), nodes: [], rest: [] };
  held.nodes.push(...out);
  held.rest = left.map((n) => n.id);
  page.selection = left;
}

// Gives back what nothing holds any more: all of it once no write runs and no ring is on it
function settle(): void {
  rings.forEach((_, rect) => {
    if (rect.removed) rings.delete(rect);
  });
  const h = held;
  if (!h || handover) return;
  try {
    if (!untouched(h)) {
      held = null;
      return;
    }
    const targets: SceneNode[] = [];
    rings.forEach((target) => {
      const t = target();
      if (t && !t.removed) targets.push(t);
    });
    const alive = h.nodes.filter((n) => !n.removed);
    const keep = writes > 0 ? alive : alive.filter((n) => targets.some((t) => related(n, t)));
    const give = alive.filter((n) => keep.indexOf(n) < 0);
    if (give.length) {
      const next = h.order.filter((n) => !n.removed && (h.rest.indexOf(n.id) >= 0 || give.indexOf(n) >= 0));
      h.page.selection = next;
      h.rest = next.map((n) => n.id);
    }
    h.nodes = keep;
    if (!keep.length) held = null;
  } catch {
    held = null;
  }
  if (!held) onBack();
}

// What the designer selected, set aside or not: what a script would have seen as figma.currentPage.selection
export const heldSelection = (): readonly SceneNode[] => {
  const now = figma.currentPage.selection;
  const h = held;
  if (!h || h.page !== figma.currentPage || !untouched(h)) return now;
  return h.order.filter((n) => !n.removed && (now.indexOf(n) >= 0 || h.nodes.indexOf(n) >= 0));
};

// A write begins: everything selected is set aside (nested writes share it)
export const holdSelection = (): void => {
  writes++;
  setAside(() => true);
};
// A write is over, its closing pass too
export const releaseSelection = (): void => {
  writes = Math.max(0, writes - 1);
  settle();
};

// A ring is on the canvas: `rect` is one of its rectangles, `target` the node it is on.
// Returns what ends it.
export const watchRing = (rect: SceneNode, target: () => SceneNode | null): (() => void) => {
  rings.set(rect, target);
  return () => {
    rings.delete(rect);
    settle();
  };
};
// The agent's previous cursor leaves for its next one: what it held stays set aside until the new
// ring ends (a give-back in between flashed the selection on screen between two calls)
export const handingOver = (leave: () => void): void => {
  handover++;
  try {
    leave();
  } finally {
    handover--;
  }
};
// A ring goes to this node: what is selected on it, around it or inside it is set aside
export const ringOn = (target: SceneNode): void => {
  try {
    setAside((n) => related(n, target));
  } catch {}
};

// A selectionchange event: false when it is this module's own set-aside or give-back, true when
// the designer selected something (what was set aside is then no longer given back)
export const selectionMoved = (): boolean => {
  if (!held) return true;
  if (untouched(held)) return held.page !== figma.currentPage;
  held = null;
  return true;
};
// Called when everything set aside has been given back or dropped
export const onSelectionBack = (listener: () => void): void => {
  onBack = listener;
};
