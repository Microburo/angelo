// Notes panel, main-thread entry: wiring (quick action, selection events), UI message dispatch, rpc `export`.

import { nodeOrNull } from "../lookup";
import { setTasks } from "../cursor";
import { exportPng } from "../exec";
import { bus, send, Post } from "./bus";
import { focus, loadSavedKey, pushContext, pushSelection, saveKey, targetsFromSelection } from "./context";
import { clearMarkers, syncMarkers } from "./markers";
import { libraryNames, searchMentions } from "./mentions";

const PREF_KEYS = ["size", "mini", "miniW", "markers", "optionsOpen", "view"];
const IDEAS = [
  "Make 3 variations",
  "Convert to dark mode",
  "Fix spacing to the 8 pt grid",
  "Use components and variables from the design system",
  "Replace placeholder copy and images with realistic content",
  "Apply the comments on this screen",
];

let uiReady = false;
let quickNote: string | null = null;
let sizeWindow: (w: number, h: number) => void = () => {};

/** rpc `export {id, maxPx}` → base64 PNG (note snapshots taken by Claude). */
export async function exportForRpc(params: Record<string, unknown>): Promise<unknown> {
  const id = String(params.id || "");
  if (!id) throw new Error("export: `id` missing");
  const node = await nodeOrNull(id);
  if (!node || !("exportAsync" in node)) throw new Error(`export: unknown or non-exportable node #${id}`);
  const n = node as SceneNode;
  const maxPx = Number(params.maxPx) || 1600;
  const scale = Math.max(0.1, Math.min(2, maxPx / Math.max("width" in n ? n.width : 1, "height" in n ? n.height : 1, 1)));
  try {
    return { data: await exportPng(n, scale), mime: "image/png" };
  } catch {
    throw new Error(`export: failed on #${id}`);
  }
}

// Quick action: Cmd+/ → angelo → type the note, Enter sends it with the selection
function sendQuick(): void {
  if (!quickNote || !uiReady) return;
  send("quick-note", { note: quickNote });
  quickNote = null;
}

export function initNotes(post: Post, sizeTo: (w: number, h: number) => void): void {
  bus.post = post;
  sizeWindow = sizeTo;
  figma.parameters.on("input", ({ key, query, result }) => {
    if (key !== "note") return;
    const q = query.trim();
    const lq = q.toLowerCase();
    result.setSuggestions((q ? [q] : []).concat(IDEAS.filter((s) => s !== q && s.toLowerCase().includes(lq))));
  });
  figma.on("run", ({ parameters }) => {
    if (!parameters || !parameters.note) return;
    quickNote = String(parameters.note);
    sendQuick();
  });
  figma.on("selectionchange", pushSelection);
  figma.on("currentpagechange", () => {
    pushContext();
    pushSelection();
  });
}

/** UI → main messages of the notes panel. */
export async function onNotesMessage(msg: Record<string, any>): Promise<void> {
  switch (msg.type) {
    case "tasks":
      setTasks(msg.agents);
      return;
    case "ready": {
      await loadSavedKey();
      const values = await Promise.all(PREF_KEYS.map((key) => figma.clientStorage.getAsync("notes." + key)));
      const prefs: Record<string, unknown> = Object.fromEntries(PREF_KEYS.map((key, i) => [key, values[i]]));
      bus.open = prefs.mini === false;
      send("prefs", prefs);
      pushContext();
      pushSelection();
      uiReady = true;
      sendQuick();
      libraryNames().then((names) => send("libraries", { names }));
      return;
    }
    case "panel":
      // The panel is shown (true) or folded back into the bar (false)
      bus.open = !!msg.open;
      await figma.clientStorage.setAsync("notes.mini", !bus.open);
      if (bus.open) pushSelection();
      return;
    case "set-pref":
      if (PREF_KEYS.includes(msg.key)) await figma.clientStorage.setAsync("notes." + msg.key, msg.value);
      return;
    case "resize":
      sizeWindow(Math.round(msg.w), Math.round(msg.h));
      return;
    case "save-file-key":
      await saveKey(String(msg.key || ""));
      pushContext();
      return;
    case "sync-markers":
      await syncMarkers(msg.items, !!msg.enabled);
      return;
    case "clear-markers":
      await clearMarkers(String(msg.id), msg.nodeIds);
      return;
    case "focus":
      await focus(msg.ids);
      return;
    case "add-selection":
      send("targets-added", { targets: targetsFromSelection() });
      return;
    case "mention-search":
      send("mention-results", { q: msg.q, results: await searchMentions(msg.q) });
      return;
    case "notify":
      figma.notify(String(msg.text || ""));
      return;
    case "open-url":
      if (/^https?:\/\//.test(msg.url || "")) figma.openExternal(msg.url);
      return;
  }
}
