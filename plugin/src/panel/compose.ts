// The composer: the note box, its options, and sending (one note, or a batch).

import { $, ICON, esc, notify, post } from "./dom";
import { ask, isOpen, tell } from "./link";
import { S } from "./state";
import { nodeLabel } from "./list";
import { hideMentions, mentionKey } from "./mentions";
import { clearFiles } from "./files";
import { clearTargets, effectiveKey, renderTarget } from "./target";

// ---------- options ----------
function seg(id: string) {
  const root = $(id);
  root.addEventListener("click", (e: any) => {
    const b = e.target.closest("button");
    if (!b) return;
    root.querySelectorAll("button").forEach((x: HTMLElement) => x.classList.toggle("on", x === b));
  });
}
const segValue = (id: string) => $(id).querySelector(".on")?.dataset.v || "";
["variations", "scope", "comments"].forEach(seg);
// read from the button itself, so it also works for code that runs before this line
export const wholeFile = () => segValue("scope") === "file";

// options open over the notes and close when you click elsewhere
export function setOpts(show: boolean) {
  $("opts").hidden = !show;
  $("optsBtn").setAttribute("aria-expanded", String(show));
  $("optsBtn").classList.toggle("on", show);
}
$("optsBtn").onclick = (e: Event) => {
  e.stopPropagation();
  setOpts($("opts").hidden);
};
document.addEventListener("mousedown", (e: any) => {
  if (!$("opts").hidden && !e.target.closest("#opts, #optsBtn")) setOpts(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("opts").hidden) setOpts(false);
});

const pickedText = (id: string) => (($(id).value && $(id).selectedOptions[0].textContent) as string) || "";

// a non-default option shows under the note, so a closed menu never hides a choice
export function optionsSummary() {
  const v = segValue("variations");
  const lib = $("library").value;
  const comments = segValue("comments");
  const on = [
    wholeFile() ? "whole file" : "",
    v !== "1" ? v + " versions" : "",
    lib ? (lib === "local" ? "this file only" : lib) : "",
    comments ? (comments === "summarize" ? "summarize comments" : "apply comments") : "",
    pickedText("model"),
    $("skill").value ? "skill: " + $("skill").value : "",
    $("planFirst").checked ? "plan first" : "",
    $("urgent").checked ? "urgent" : "",
  ].filter(Boolean);
  $("optsBadge").hidden = !on.length;
  $("optLine").hidden = !on.length;
  $("optLine").textContent = on.join(" · ");
  $("optsBtn").title = on.length ? "Options: " + on.join(", ") : "Options";
}
["library", "model", "skill", "planFirst", "urgent"].forEach((id) => $(id).addEventListener("change", optionsSummary));
$("comments").addEventListener("click", () => setTimeout(() => (optionsSummary(), showTokenRow())));
$("variations").addEventListener("click", () => setTimeout(optionsSummary));
$("scope").addEventListener("click", () => setTimeout(() => (optionsSummary(), renderTarget())));

// libraries, skills and models: the lists come from the file and from the watching Claude Code session
export function renderLibraries(names: string[]) {
  const keep = $("library").value;
  $("library").innerHTML = '<option value="">Any library</option><option value="local">This file only</option>' + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
  $("library").value = [...$("library").options].some((o: any) => o.value === keep) ? keep : "";
}

const lastSig: Record<string, string> = {};
function loadChoices(id: string, rowId: string, none: string, list: any[], value: (x: any) => string, label: (x: any) => string, title?: (x: any) => string) {
  const sig = JSON.stringify(list);
  if (sig === lastSig[id]) return;
  lastSig[id] = sig;
  const cur = $(id).value;
  $(id).innerHTML = `<option value="">${none}</option>` + list.map((x) => `<option value="${esc(value(x))}"${title ? ` title="${esc(title(x))}"` : ""}>${esc(label(x))}</option>`).join("");
  $(id).value = list.some((x) => value(x) === cur) ? cur : "";
  $(rowId).hidden = !list.length;
  optionsSummary();
}
export const loadSkills = (list: any[]) => loadChoices("skill", "skillRow", "None", list, (k) => k.name, (k) => k.name, (k) => k.description || "");
export const loadModels = (list: any[]) => loadChoices("model", "modelRow", "Session default", list, (m) => m.id, (m) => m.name);

// Figma token for comments: asked for only when Comments is on and the bridge has none
export const showTokenRow = () => ($("tokenRow").hidden = S.hasCommentsToken || !segValue("comments"));
$("tokenSave").onclick = () => {
  const token = $("figmaToken").value.trim();
  if (!token) return $("figmaToken").focus();
  if (!tell({ type: "note-config", figmaToken: token })) return;
  $("figmaToken").value = "";
  notify("Token saved on this computer");
};

// ---------- the note ----------
export function updateSend() {
  const text = $("note").value.trim();
  $("send").disabled = !(S.online && text);
  $("send").title = !S.online ? "The bridge isn’t running" : !text ? "Write a note first" : "Send (↵). New line: ⇧↵";
  $("queue").disabled = !text; // no target is fine: the note is then about the whole page
  $("addSel").disabled = !S.sel.nodes.length;
  $("batchSend").disabled = !S.online || !S.drafts.length;
}

// a note with every option at its default
const baseDraft = () => ({
  fileKey: effectiveKey(), fileName: S.ctx.fileName, pageName: S.ctx.pageName, pageId: S.ctx.pageId,
  nodes: [] as any[], note: "", priority: "normal", mentions: [] as any[], library: null as string | null, variations: 1,
  useComments: null as string | null, model: null as string | null, modelName: null as string | null, skill: null as string | null,
  planFirst: false, scope: null as string | null, attachments: [] as any[],
});

// the targets the designer added; if none, whatever is selected right now
const gatherNodes = () => (wholeFile() ? [] : S.targets.length ? S.targets : S.sel.nodes.map((n: any) => ({ ...n, page: S.ctx.pageName })));

function currentDraft() {
  const note = $("note").value.trim();
  return {
    ...baseDraft(),
    nodes: gatherNodes(),
    note,
    priority: $("urgent").checked ? "urgent" : "normal",
    mentions: S.mentions.filter((m) => note.includes("@" + m.name)),
    library: $("library").value || null,
    variations: Number(segValue("variations")),
    useComments: segValue("comments") || null,
    model: $("model").value || null,
    modelName: pickedText("model") || null,
    skill: $("skill").value || null,
    planFirst: $("planFirst").checked,
    scope: wholeFile() ? "file" : null,
    attachments: S.files.map((p) => ({ name: p.name, mime: p.mime, data: p.data })),
  };
}
const postNote = (note: unknown) => ask({ type: "note-create", note });

// versions and comments are per note; the library choice stays
function resetComposer() {
  $("note").value = "";
  S.mentions = [];
  hideMentions();
  clearFiles();
  clearTargets();
  const reset = (id: string, v: string) => $(id).querySelectorAll("button").forEach((b: any) => b.classList.toggle("on", b.dataset.v === v));
  reset("variations", "1");
  reset("scope", "sel");
  reset("comments", "");
  $("planFirst").checked = false;
  $("urgent").checked = false;
  optionsSummary();
  showTokenRow();
  renderTarget();
}

async function sendNote() {
  if ($("send").disabled) return;
  $("send").disabled = true;
  try {
    await postNote(currentDraft());
    resetComposer();
    notify("Sent to Claude");
  } catch (err: any) {
    notify("Could not send: " + err.message);
  }
  updateSend();
}

// a note typed in the bar, or in Figma's quick actions: it goes out with the selection
export async function quick(text: unknown) {
  const note = String(text || "").trim();
  if (!note) return;
  if (!S.ready || !isOpen()) {
    S.quickPending = note;
    if (!isOpen()) showStatus("note waits for the bridge…", false);
    return;
  }
  S.quickPending = null;
  showStatus("sending note…", false);
  try {
    const nodes = await new Promise<any[]>((resolve) => {
      const done = (list: any[]) => {
        clearTimeout(timer);
        S.quickSink = null;
        resolve(list);
      };
      const timer = window.setTimeout(() => done([]), 4000);
      S.quickSink = done;
      post({ type: "add-selection" });
    });
    const id = await postNote({ ...baseDraft(), nodes, note });
    showStatus(`note #${id} sent to Claude`, true);
  } catch (error: any) {
    showStatus(`note not sent: ${error.message}`, true);
  }
}

// ---------- batch ----------
function renderDrafts() {
  $("batch").hidden = !S.drafts.length;
  $("batchTitle").textContent = `${S.drafts.length} note${S.drafts.length === 1 ? "" : "s"} in batch`;
  $("drafts").innerHTML = S.drafts
    .map((d, i) => `<div class="draft"><span class="muted">${i + 1}.</span><span class="t" title="${esc(d.note)}">${esc(nodeLabel(d.nodes, d.scope))}: ${esc(d.note)}${d.attachments.length ? ` (+${d.attachments.length})` : ""}</span><button class="x" type="button" data-rm="${i}" title="Remove">${ICON.x}</button></div>`)
    .join("");
}

function addToBatch() {
  if ($("queue").disabled) return;
  S.drafts.push(currentDraft());
  resetComposer();
  renderDrafts();
  updateSend();
}

$("drafts").addEventListener("click", (e: any) => {
  const rm = e.target.closest("[data-rm]");
  if (!rm) return;
  S.drafts.splice(Number(rm.dataset.rm), 1);
  renderDrafts();
  updateSend();
});
$("batchClear").onclick = () => {
  S.drafts = [];
  renderDrafts();
  updateSend();
};
$("batchSend").onclick = async () => {
  if (!S.drafts.length) return;
  $("batchSend").disabled = true;
  const batchId = "b" + Date.now().toString(36).slice(-5);
  const total = S.drafts.length;
  try {
    const batchMode = $("parallel").checked ? "parallel" : "order";
    while (S.drafts.length) {
      await postNote({ ...S.drafts[0], batchId, batchMode });
      S.drafts.shift();
      renderDrafts();
    }
    notify(`Sent ${total} notes to Claude`);
  } catch (err: any) {
    notify(`Sent ${total - S.drafts.length} of ${total}: ${err.message}`);
  }
  updateSend();
};

$("send").onclick = sendNote;
$("queue").onclick = addToBatch;
$("note").addEventListener("input", () => {
  updateSend();
  keepBottom();
});
$("note").addEventListener("keydown", (e: KeyboardEvent) => {
  if (mentionKey(e)) return;
  if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return; // 229: an input method is still composing
  // Enter sends, Shift+Enter is a new line, ⌘⇧Enter adds to the batch
  if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
    e.preventDefault();
    addToBatch();
    return;
  }
  if (e.shiftKey) return;
  e.preventDefault();
  sendNote();
});

// when the note box grows, the newest note stays in view
let wasAtBottom = true;
$("scroll").addEventListener(
  "scroll",
  () => {
    const l = $("scroll");
    wasAtBottom = l.scrollHeight - l.scrollTop - l.clientHeight < 40;
  },
  { passive: true }
);
function keepBottom() {
  if (wasAtBottom) requestAnimationFrame(() => ($("scroll").scrollTop = $("scroll").scrollHeight));
}

