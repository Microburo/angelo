// What a note is about: the file (its key), the current selection, and the layers added to the note.

import { $, ICON, esc, post, q } from "./dom";
import { S } from "./state";
import { refilter, syncMarkers } from "./list";
import { updateSend, wholeFile } from "./compose";

const fileKeyFromUrl = (u: string) => /figma\.com\/(?:design|file|board)\/([A-Za-z0-9]+)/.exec(u || "")?.[1] || null;
export const effectiveKey = () => S.ctx.fileKey || fileKeyFromUrl($("fileUrl").value);
// off: the welcome screen comes first
export const showSetup = () => ($("setup").hidden = !!effectiveKey() || S.connState === "off");

$("fileUrl").addEventListener("input", () => {
  const key = fileKeyFromUrl($("fileUrl").value);
  $("fileUrl").classList.toggle("bad", !!$("fileUrl").value.trim() && !key);
  if (!key) return updateSend();
  post({ type: "save-file-key", key });
  S.ctx.fileKey = key;
  $("fileUrl").value = "";
  showSetup();
  updateSend();
  refilter(true);
});

$("markers").addEventListener("change", (e: any) => {
  S.markersOn = e.target.checked;
  post({ type: "set-pref", key: "markers", value: S.markersOn });
  syncMarkers();
});

// ---------- the current selection ----------
export function renderTarget() {
  // nothing selected and nothing added: the block stays out of the way
  q(".ctx").hidden = !wholeFile() && !S.sel.nodes.length && !S.targets.length;
  if (wholeFile()) {
    $("tName").textContent = "Whole file";
    $("tMeta").textContent = `Every page of ${S.ctx.fileName ? "“" + S.ctx.fileName + "”" : "this file"}.`;
  } else if (!S.sel.nodes.length) {
    $("tName").textContent = S.targets.length ? `${S.targets.length} added` : "Nothing selected";
    $("tMeta").textContent = S.targets.length ? "Select more to add them too." : `The note is about the page${S.ctx.pageName ? " “" + S.ctx.pageName + "”" : ""}.`;
  } else {
    const first = S.sel.nodes[0];
    $("tName").textContent = S.sel.total > 1 ? `${first.name} + ${S.sel.total - 1} more` : first.name;
    $("tMeta").textContent = S.sel.total > 1 ? `${S.sel.total} layers selected` : `${first.type.toLowerCase()} · ${first.w}×${first.h}`;
  }
  updateSend();
}

// ---------- layers added to the note ----------
function renderTargets() {
  $("targets").hidden = !S.targets.length;
  $("targets").innerHTML = S.targets
    .map((t, i) => `<span class="tchip" title="${esc(t.name)}"><span class="tn">${esc(t.name)}</span><button class="x" type="button" data-rm-target="${i}" title="Remove">${ICON.x}</button></span>`)
    .join("");
}

export function clearTargets() {
  S.targets = [];
  renderTargets();
}

export function onTargetsAdded(list: any[]) {
  if (S.quickSink) return S.quickSink(list);
  for (const t of list) if (!S.targets.some((x) => x.id === t.id)) S.targets.push(t);
  renderTargets();
  if (S.pendingAdd) {
    S.pendingAdd();
    S.pendingAdd = null;
  }
  renderTarget();
}

$("targets").addEventListener("click", (e: any) => {
  const rm = e.target.closest("[data-rm-target]");
  if (!rm) return;
  S.targets.splice(Number(rm.dataset.rmTarget), 1);
  renderTargets();
  renderTarget();
});

$("addSel").onclick = async () => {
  if (!S.sel.nodes.length) return;
  $("addSel").disabled = true;
  await new Promise<void>((resolve) => {
    S.pendingAdd = resolve;
    post({ type: "add-selection" });
  });
  updateSend();
};
