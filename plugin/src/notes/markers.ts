// Canvas markers: one native annotation per note per layer, "Claude #<id>". Others' annotations stay.

import { nodeOrNull } from "../lookup";

const STATUS_LABEL: Record<string, string> = {
  pending: "Waiting",
  working: "Claude is working",
  question: "Needs your answer",
  done: "Done",
};

const state = new Map<string, string>(); // note id → signature last applied ('none' = removed)

const MARKER = /^\W*Claude #(\w+)\b/;
const markerId = (a: Annotation) => MARKER.exec(a.labelMarkdown || a.label || "")?.[1];

async function setMarker(nodeId: string, id: string, markdown: string | null): Promise<void> {
  const node = await nodeOrNull(nodeId);
  if (!node || !("annotations" in node)) return;
  const target = node as SceneNode & AnnotationsMixin;
  const others = (target.annotations || []).filter((a) => markerId(a) !== id);
  target.annotations = markdown ? others.concat([{ labelMarkdown: markdown }]) : others;
}

async function setAll(id: string, nodeIds: string[], markdown: string | null): Promise<void> {
  for (const nodeId of nodeIds || []) {
    try {
      await setMarker(nodeId, id, markdown);
    } catch {} // layer gone or type without annotations
  }
}

// findAll throws on the whole page when one layer has a node type the plugin API does not know
// (e.g. a detached slot); this walk skips the unreadable branch instead.
function safeFindAll(root: BaseNode & ChildrenMixin, pred: (n: SceneNode) => boolean): SceneNode[] {
  try {
    return root.findAll(pred);
  } catch {}
  const out: SceneNode[] = [];
  const walk = (n: BaseNode) => {
    let kids: readonly SceneNode[];
    try {
      kids = "children" in n ? (n as ChildrenMixin).children : [];
    } catch {
      return; // unknown child type
    }
    for (const k of kids) {
      try {
        if (pred(k)) out.push(k);
      } catch {}
      walk(k);
    }
  };
  walk(root);
  return out;
}

// A note's marker travels with its layer when the layer is duplicated: removal sweeps the page,
// not only the note's targets, so no copy keeps it.
function sweep(ids: Set<string>): void {
  if (!ids.size) return;
  const swept = (a: Annotation) => ids.has(markerId(a) as string);
  for (const n of safeFindAll(figma.currentPage, (n) => "annotations" in n && (n as any).annotations.some(swept))) {
    try {
      const target = n as SceneNode & AnnotationsMixin;
      target.annotations = target.annotations.filter((a) => !swept(a));
    } catch {} // locked or read-only layer
  }
}

export async function syncMarkers(items: Array<{ id: string | number; status: string; note: string; nodeIds: string[] }>, enabled: boolean): Promise<void> {
  const gone = new Set<string>();
  for (const it of items || []) {
    const id = String(it.id);
    const want = enabled && it.status !== "done" ? `${it.status}|${it.note}` : "none";
    if (state.get(id) === want) continue;
    const md = want === "none" ? null : `**Claude #${id}** · ${STATUS_LABEL[it.status] || it.status}\n${String(it.note).slice(0, 220)}`;
    await setAll(id, it.nodeIds, md);
    if (!md) gone.add(id);
    state.set(id, want);
  }
  sweep(gone);
}

export async function clearMarkers(id: string, nodeIds: string[]): Promise<void> {
  await setAll(id, nodeIds, null);
  sweep(new Set([id]));
  state.delete(id);
}
