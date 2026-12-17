// The panel's frame: open and fold, minimize, resize from the corner, the badge, the connection help and "delete all".

import { $, notify, post, q, resizeWindow } from "./dom";
import { S } from "./state";
import { deleteNote, refilter, renderList, renderWelcome } from "./list";
import { setOpts, updateSend } from "./compose";
import { showSetup } from "./target";

export function open(save = true) {
  if (notesOpen) return;
  notesOpen = true;
  document.body.classList.add("open");
  post({ type: "panel", open: true });
  resizeWindow(S.normalSize.w, S.normalSize.h);
  sizeSent = -1;
  S.lastSig = "";
  refilter(true);
  if (save) setTimeout(() => $("note").focus(), 50);
}

function fold() {
  if (!notesOpen) return;
  setOpts(false);
  notesOpen = false;
  document.body.classList.remove("open");
  post({ type: "panel", open: false });
  sizeSent = -1;
  fit();
}
$("notesBtn").onclick = () => (notesOpen ? fold() : open(true));

// minimize: the window keeps only the input (top edge stays put); the same button restores it
const miniH = () => Math.ceil(q(".field").getBoundingClientRect().height) + 8 + 12;
const miniSize = () => S.mini && resizeWindow(S.miniW, miniH());
$("minBtn").onclick = () => {
  S.mini = !S.mini;
  setOpts(false);
  document.body.classList.toggle("mini", S.mini);
  if (S.mini) miniSize();
  else resizeWindow(S.normalSize.w, S.normalSize.h);
};
new ResizeObserver(miniSize).observe(q(".field"));

export function renderBadge() {
  const live = S.items.filter((i) => !i.reverted);
  const askN = live.filter((i) => i.status === "question").length + S.perms.length;
  const busyN = live.filter((i) => i.status === "working" || i.status === "pending").length;
  const n = askN || busyN;
  $("notesBadge").hidden = !n;
  $("notesBadge").textContent = n ? String(n) : "";
  $("notesBadge").classList.toggle("ask", !!askN);
  $("notesBtn").title = askN ? `${askN} need${askN > 1 ? "" : "s"} an answer` : busyN ? `${busyN} in progress` : "Notes for Claude";
}

// ---------- connection: bridge off / bridge on but no Claude watching / Claude ready ----------
const HELP: Record<string, { text: string; cmd: string }> = {
  off: { text: "To connect Claude, run in a terminal:", cmd: "angelo" },
  taken: { text: "Angelo is already open in another Figma tab or file. Close it there, or click Release in its panel: this one connects by itself.", cmd: "" },
  released: { text: "Angelo was handed to another Figma window.", cmd: "" },
  idle: { text: "Notes wait here. To connect Claude, run in a terminal:", cmd: "angelo" },
  ready: { text: "", cmd: "" },
};

// file and page of the window that holds Angelo, when the bridge named them
let holder = "";

function renderHelp() {
  const h = HELP[S.connState];
  if (!h) return;
  const text = S.connState === "taken" && holder ? `Angelo is open in ${holder}. Close it there, or click Release in its panel: this one connects by itself.` : h.text;
  $("help").hidden = false;
  $("helpText").hidden = !text;
  $("helpText").textContent = text;
  $("helpBack").hidden = S.connState !== "released";
  if (S.connState !== "ready") $("helpWait").hidden = true;
  $("helpCmdRow").hidden = !h.cmd;
  $("helpCmd").textContent = h.cmd;
  $("helpReady").hidden = S.connState !== "ready";
  $("helpLbl").hidden = S.connState === "ready";
  $("help").classList.toggle("ready", S.connState === "ready");
}

export function setOnline(online: boolean, isClaude: boolean, why: "" | "taken" | "released" = "", where = "") {
  S.online = online;
  S.claude = online && isClaude;
  const state = !online ? why || "off" : S.claude ? "ready" : "idle";
  if (where !== holder) {
    holder = where;
    if (state === S.connState) renderHelp();
  }
  if (state !== S.connState) {
    S.connState = state;
    renderHelp();
    showSetup();
    if (!online) renderWelcome();
    else if (!S.items.length && notesOpen) renderList();
  }
  updateSend();
}

// Another Figma window was refused the bridge's only slot: offer to hand it over. The bridge
// repeats this every few seconds while that window keeps asking; silence hides the offer.
let waitTimer = 0;
export function showWaiting() {
  if (!S.online) return;
  $("helpWait").hidden = false;
  clearTimeout(waitTimer);
  waitTimer = window.setTimeout(() => ($("helpWait").hidden = true), 8000);
}
$("helpRelease").onclick = () => {
  $("helpWait").hidden = true;
  release();
};
$("helpReconnect").onclick = () => reconnect();

$("helpCopy").onclick = () => {
  const ta = document.createElement("textarea");
  ta.value = $("helpCmd").textContent;
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  ta.remove();
  notify(ok ? "Copied" : "Select the text and copy it");
};

// compact header: sticks over the list, shown again as soon as the list moves up
let lastTop = 0;
$("scroll").addEventListener(
  "scroll",
  () => {
    const top = $("scroll").scrollTop;
    const help = $("help");
    if (top <= 0 || top < lastTop) help.classList.remove("tuck");
    else if (top > lastTop && top > help.offsetHeight) help.classList.add("tuck");
    lastTop = top;
  },
  { passive: true }
);

// delete every note of this file, after a confirmation in the header (no browser dialog in a plugin)
let clearTimer = 0;
function clearAsk(on: boolean) {
  clearTimeout(clearTimer);
  $("hacts").hidden = on;
  $("clearAsk").hidden = !on;
  if (!on) return;
  $("clearMsg").textContent = `Delete ${S.items.length} note${S.items.length > 1 ? "s" : ""}?`;
  clearTimer = window.setTimeout(() => clearAsk(false), 5000);
}
$("clearAll").onclick = () => S.items.length && clearAsk(true);
$("clearNo").onclick = () => clearAsk(false);
$("clearYes").onclick = () => {
  S.items.slice().forEach(deleteNote);
  clearAsk(false);
};

// ---------- resizing the panel from its corner (the top edge stays put) ----------
{
  const grip = $("grip");
  let start: { x: number; y: number; w: number; h: number } | null = null;
  let next: { w: number; h: number } | null = null;
  let raf = 0;
  grip.addEventListener("pointerdown", (e: PointerEvent) => {
    e.preventDefault();
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {}
    start = { x: e.screenX, y: e.screenY, w: window.innerWidth || S.normalSize.w, h: window.innerHeight || S.normalSize.h };
    next = null;
  });
  grip.addEventListener("pointermove", (e: PointerEvent) => {
    if (!start) return;
    const w = Math.min(900, Math.max(S.mini ? 240 : 300, start.w + e.screenX - start.x));
    next = S.mini ? { w, h: miniH() } : { w, h: Math.min(1200, Math.max(420, start.h + e.screenY - start.y)) };
    if (!raf)
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (next) post({ type: "resize", w: next.w, h: next.h });
      });
  });
  const end = () => {
    if (!start) return;
    start = null;
    if (!next) return;
    if (S.mini) {
      S.miniW = next.w;
      post({ type: "set-pref", key: "miniW", value: S.miniW });
    } else {
      S.normalSize = next;
      post({ type: "set-pref", key: "size", value: next });
    }
  };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
}
