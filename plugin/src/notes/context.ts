// What the panel needs to know about the file and the selection, and the one thing it can do to the canvas: focus.

import { nodeOrNull } from "../lookup";
import { bus, send } from "./bus";

const MAX_NODES = 12;
const MAX_TARGETS = 6;

/** Everything selected becomes a target. */
export const targetsFromSelection = () =>
  figma.currentPage.selection.slice(0, MAX_TARGETS).map((n) => ({
    id: n.id, name: n.name, type: n.type,
    w: Math.round(n.width), h: Math.round(n.height),
    pageId: figma.currentPage.id, page: figma.currentPage.name,
  }));

export function pushSelection(): void {
  if (!bus.open) return;
  const all = figma.currentPage.selection;
  const sel = all.slice(0, MAX_NODES);
  // The selected layer and its parents, so the panel can open the note that covers it
  const path: string[] = [];
  for (let n: BaseNode | null = sel[0] || null; n && n.type !== "PAGE" && n.type !== "DOCUMENT"; n = n.parent) path.push(n.id);
  send("selection", {
    nodes: sel.map((n) => ({
      id: n.id, name: n.name, type: n.type,
      w: "width" in n ? Math.round(n.width) : null,
      h: "height" in n ? Math.round(n.height) : null,
    })),
    total: all.length,
    path,
  });
}

// Plugins outside the private dev build get no figma.fileKey. The designer pastes the file's link once:
// kept in the document (plugin data, right for everyone opening it) and on this computer under the
// file's name for view-only files, where the document can't be written.
const KEY_DATA = "angelo:fileKey";
const localKeyName = () => "fileKey:" + figma.root.name;
let savedKey: string | null = null;

export async function loadSavedKey(): Promise<void> {
  savedKey = figma.root.getPluginData(KEY_DATA) || (await figma.clientStorage.getAsync(localKeyName())) || null;
}

export async function saveKey(key: string): Promise<void> {
  savedKey = key || null;
  try {
    figma.root.setPluginData(KEY_DATA, key || "");
  } catch {}
  await figma.clientStorage.setAsync(localKeyName(), key || "");
}

export const pushContext = () =>
  send("context", {
    fileKey: figma.fileKey || savedKey || null,
    fileName: figma.root.name,
    pageName: figma.currentPage.name,
    pageId: figma.currentPage.id,
  });

const pageOf = (node: BaseNode): PageNode | null => {
  let n: BaseNode | null = node;
  while (n && n.type !== "PAGE") n = n.parent;
  return n as PageNode | null;
};

export async function focus(ids: string[]): Promise<void> {
  const found: SceneNode[] = [];
  for (const id of ids || []) {
    const n = await nodeOrNull(id);
    if (n && n.type !== "DOCUMENT" && n.type !== "PAGE") found.push(n as SceneNode);
  }
  if (!found.length) {
    figma.notify("Those layers no longer exist.");
    return;
  }
  const page = pageOf(found[0]);
  if (page && page !== figma.currentPage) await figma.setCurrentPageAsync(page);
  figma.currentPage.selection = found;
  figma.viewport.scrollAndZoomIntoView(found);
}
