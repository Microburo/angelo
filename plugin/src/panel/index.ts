// Notes panel entry. It talks to the bridge over the plugin's WebSocket (frames notes-*, note-*), never over HTTP,
// and gets its two inputs from the bar: `main` for what the plugin's main thread posts, `frame` for what the bridge sends.

import { $, notify, post } from "./dom";
import { S } from "./state";
import { failAll, isOpen, settle } from "./link";
import { attach, renderFiles } from "./files";
import { loadModels, loadSkills, optionsSummary, quick, renderLibraries, showTokenRow, updateSend } from "./compose";
import { highlightFor, onImage, refilter, renderList } from "./list";
import { showMentions } from "./mentions";
import { renderPerms } from "./perms";
import { open, setOnline, showWaiting } from "./shell";
import { onTargetsAdded, renderTarget, showSetup } from "./target";

// messages from the plugin's main thread
function main(m: any) {
  if (m.type === "context") {
    S.ctx = m;
    showSetup();
    updateSend();
    refilter(true);
  } else if (m.type === "selection") {
    S.sel = m;
    renderTarget();
    highlightFor(m.path || []);
  } else if (m.type === "quick-note") quick(m.note);
  else if (m.type === "libraries") renderLibraries(m.names || []);
  else if (m.type === "prefs") {
    if (m.size?.w && m.size?.h) S.normalSize = { w: m.size.w, h: m.size.h };
    if (m.miniW > 0) S.miniW = m.miniW;
    S.markersOn = m.markers !== false;
    $("markers").checked = S.markersOn;
    S.ready = true;
    open(false);
    if (S.quickPending) quick(S.quickPending);
  } else if (m.type === "mention-results") showMentions(m.q, m.results || []);
  else if (m.type === "targets-added") onTargetsAdded(m.targets || []);
}

/** A frame from the bridge; true when it was one of the panel's. */
function frame(f: any): boolean {
  if (f.type === "notes") {
    S.allItems = Array.isArray(f.items) ? f.items : [];
    S.perms = Array.isArray(f.perms) ? f.perms : [];
    // agents on a note in Working: the main thread keeps their cursor up until it is done
    post({ type: "tasks", agents: Array.isArray(f.tasks) ? f.tasks : [] });
    const meta = f.meta || {};
    renderPerms();
    setOnline(true, !!meta.claude);
    S.hasCommentsToken = !!meta.comments;
    showTokenRow();
    loadSkills(meta.skills || []);
    loadModels(meta.models || []);
    refilter(false);
    if (S.quickPending) quick(S.quickPending);
  } else if (f.type === "figmaQueue") {
    // agents waiting for their turn in Figma (the bridge runs one call at a time)
    S.figmaWait = new Set(Array.isArray(f.waiting) ? f.waiting : []);
    if (notesOpen) renderList();
  } else if (f.type === "waiting") showWaiting();
  else if (f.type === "note-created") settle(f.ref, null, f.id);
  else if (f.type === "note-error") {
    if (!settle(f.ref, f.error)) notify(`${f.op}: ${f.error}`);
  } else if (f.type === "note-img") onImage(f);
  else return f.type === "notes-comments";
  return true;
}

// why: "taken" = the bridge refused this panel, Angelo is open in another Figma window (`where`
// names its file and page when known) · "released" = this window handed its slot over
function connected(on: boolean, why: "" | "taken" | "released" = "", where = "") {
  if (on) return send({ type: "notes-get" });
  S.perms = [];
  renderPerms();
  failAll("bridge closed");
  setOnline(false, false, why, where);
}

window.Notes = { frame, main, connected, quick, attach };
post({ type: "ready" });
renderTarget();
renderFiles();
optionsSummary();
setOnline(isOpen(), false);
if (isOpen()) connected(true);
