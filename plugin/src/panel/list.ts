// The notes list: one card per note, redrawn only when it changed, with its thread, steps, pictures and actions.

import { $, ICON, esc, extOf, fmtSize, notify, post } from "./dom";
import { tell } from "./link";
import { richText } from "./markdown";
import { S } from "./state";
import { effectiveKey } from "./target";
import { renderBadge } from "./shell";

const LABEL: Record<string, string> = { pending: "Waiting", working: "Working", question: "Needs answer", done: "Done" };
const openSteps = new Set<string>();
const openReplies = new Set<string>();
const replyDrafts: Record<string, string> = {};
const imgCache = new Map<string, string>(); // cache key -> blob URL
const imgAsked = new Map<string, string>(); // "id:kind" -> the cache key asked for

export const nodeLabel = (nodes: any[], scope?: string | null) => {
  if (scope === "file") return "Whole file";
  if (!nodes.length) return "Whole page";
  const names = nodes.slice(0, 2).map((n) => n.name);
  return names.join(", ") + (nodes.length > 2 ? ` +${nodes.length - 2}` : "");
};

// ---------- pictures: they come over the socket (note-img, base64) and are kept as blob URLs ----------
const imgKey = (it: any, kind: string) => (/^(att|m)\d+$/.test(kind) ? `${it.id}:${kind}` : `${it.id}:${kind}:${it.updatedAt}`);
const imgStyle = (it: any, kind: string) => {
  const u = imgCache.get(imgKey(it, kind));
  return u ? `style="background-image:url(${u})"` : "";
};

function loadImages() {
  for (const it of S.items) {
    const kinds: string[] = [];
    (it.attachments || []).forEach((a: any) => a.mime.startsWith("image/") && kinds.push("att" + a.n));
    it.thread.forEach((t: any) => (t.images || []).forEach((im: any) => kinds.push("m" + im.k)));
    if (it.status === "done" && it.hasBefore && it.hasAfter) kinds.push("before", "after");
    for (const kind of kinds) {
      const key = imgKey(it, kind);
      if (imgCache.has(key) || imgAsked.get(`${it.id}:${kind}`) === key) continue;
      imgAsked.set(`${it.id}:${kind}`, key);
      send({ type: "note-img", id: it.id, kind });
    }
  }
}

export function onImage(f: any) {
  const key = imgAsked.get(`${f.id}:${f.kind}`);
  if (!key || f.missing || !f.data) return;
  const bin = atob(f.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const old = imgCache.get(key);
  if (old) URL.revokeObjectURL(old);
  const url = URL.createObjectURL(new Blob([bytes], { type: f.mime || "image/png" }));
  imgCache.set(key, url);
  const el = document.querySelector<HTMLElement>(`[data-img="${f.id}:${f.kind}"]`);
  if (el) el.style.backgroundImage = `url(${url})`;
}

// ---------- one note ----------
const waitsFigma = (it: any) => it.status === "working" && !!it.agent && S.figmaWait.has(it.agent);

function mediaHtml(it: any) {
  const html = (it.attachments || [])
    .map((a: any) =>
      a.mime.startsWith("image/")
        ? `<span class="ph" title="${esc(a.name)}" data-img="${it.id}:att${a.n}" ${imgStyle(it, "att" + a.n)}></span>`
        : `<span class="fchip" title="${esc(a.name)}"><span class="ext">${esc((extOf(a.name) || "file").slice(0, 4).toUpperCase())}</span><span class="fn">${esc(a.name)}</span>${a.size ? `<span class="muted">${fmtSize(a.size)}</span>` : ""}</span>`
    )
    .join("");
  return html ? `<div class="media">${html}</div>` : "";
}

function itemHtml(it: any) {
  const lastPlan = it.status === "question" && it.thread.at(-1)?.kind === "plan";
  const thread = it.thread
    .map(
      (t: any, i: number) =>
        `<div class="msg ${t.from}${t.kind === "plan" ? " plan" : ""}">${t.from === "system" ? "" : `<small>${t.from === "claude" ? (t.kind === "plan" ? "Claude plan" : "Claude") : "You"}</small>`}${t.from === "claude" ? richText(t.text) : esc(t.text)}${
          (t.images || []).length
            ? `<div class="refs">${t.images.map((im: any) => `<span class="ref${im.link ? " linked" : ""}" ${im.link ? `data-href="${esc(im.link)}"` : ""} title="${esc(im.caption || im.link || "")}"><span class="ph" data-img="${it.id}:m${im.k}" ${imgStyle(it, "m" + im.k)}></span>${im.caption ? `<small>${esc(im.caption)}</small>` : ""}</span>`).join("")}</div>`
            : ""
        }${lastPlan && i === it.thread.length - 1 ? `<div class="pa"><button class="btn ghost sm" type="button" data-plan-change="${it.id}">Change something</button><span class="grow"></span><button class="btn primary sm" type="button" data-plan-ok="${it.id}">Approve plan</button></div>` : ""}</div>`
    )
    .join("");
  const meta = [
    it.priority === "urgent" ? "urgent" : "",
    it.variations > 1 ? `${it.variations} versions` : "",
    it.library ? `library: ${it.library === "local" ? "this file" : it.library}` : "",
    (it.mentions || []).length ? "@ " + it.mentions.map((m: any) => m.name).join(", ") : "",
    it.useComments ? (it.useComments === "summarize" ? "summarize comments" : "apply comments") : "",
    it.model ? it.modelName || it.model : "",
    it.skill ? "skill: " + it.skill : "",
    it.planFirst ? "plan first" : "",
    it.batchMode === "parallel" ? "parallel" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const showCmp = it.status === "done" && it.hasBefore && it.hasAfter;
  const canUndo = it.status === "done" && it.hasPatch && !it.reverted;
  const replyOpen = !it.reverted && (it.status === "question" || openReplies.has(it.id) || replyDrafts[it.id]);
  const placeholder = ({ question: "Answer Claude…", done: "Not quite right? Say why…", working: "Add something while Claude works…", pending: "Add to this note…" } as Record<string, string>)[it.status];
  const st = it.reverted ? "reverted" : it.status;
  const steps = it.progress || [];
  const lines = (list: any[]) => list.map((p) => `<div class="done">${esc(p.text)}</div>`).join("");
  const progress = !steps.length ? "" : it.status === "working" ? `<div class="prog">${lines(steps.slice(0, -1).slice(-3))}<div class="now">${esc(steps.at(-1).text)}</div></div>` : openSteps.has(it.id) ? `<div class="prog">${lines(steps)}</div>` : "";
  const hasSteps = steps.length && it.status !== "working";
  const chev = hasSteps ? `<button class="ib chev${openSteps.has(it.id) ? " on" : ""}" type="button" data-steps="${it.id}" title="Steps">${ICON.chev}</button>` : "";
  const stepsN = hasSteps ? `<span class="n" data-steps="${it.id}">${steps.length} step${steps.length > 1 ? "s" : ""}</span>` : "";
  return `<article class="item${it.id === S.hitId ? " hit" : ""}" data-id="${it.id}">
            <div class="head"><div class="top"><span class="who" title="${esc(nodeLabel(it.nodes, it.scope))}">#${it.id} ${esc(nodeLabel(it.nodes, it.scope))}${it.batchId ? " · batch" : ""}${it.agent ? ` · ${esc([it.agent, ...(it.helpers || [])].join(" + "))}` : ""}</span><span class="st ${st}">${waitsFigma(it) ? "waiting for figma" : (it.reverted ? "Reverted" : LABEL[it.status] || it.status).toLowerCase()}</span></div>
            <div class="you">${esc(it.note)}</div>
            ${meta ? `<div class="meta">${esc(meta)}</div>` : ""}${mediaHtml(it)}</div>${thread}${progress}
            ${showCmp ? `<div class="cmp"><figure><div class="img" data-img="${it.id}:before" ${imgStyle(it, "before")}></div><figcaption>Before</figcaption></figure><figure><div class="img" data-img="${it.id}:after" ${imgStyle(it, "after")}></div><figcaption>After</figcaption></figure></div>` : ""}
            ${replyOpen ? `<div class="reply"><input class="replyInput" type="text" data-id="${it.id}" value="${esc(replyDrafts[it.id] || "")}" placeholder="${placeholder}"></div>` : ""}
            <div class="acts">
              ${chev}<span class="grp">${stepsN}
              ${it.focus && it.focus.length ? `<button class="tl" type="button" data-select="${it.id}">Select</button>` : ""}
              ${canUndo ? `<button class="tl" type="button" data-undo="${it.id}">Undo</button>` : ""}</span>
              <span class="grow"></span>
              <span class="end">
              ${!it.reverted && !replyOpen ? `<button class="ib" type="button" data-reply="${it.id}" title="Reply">${ICON.reply}</button>` : ""}
              <button class="ib" type="button" data-del="${it.id}" title="Delete">${ICON.trash}</button></span>
            </div>
          </article>`;
}

// only the notes that changed are redrawn, so scrolling, typing and pictures stay put
const itemSig = (it: any) =>
  JSON.stringify([it.updatedAt, it.status, it.thread.length, (it.progress || []).length, it.reverted, (it.focus || []).length, !!it.hasPatch, it.hasBefore, it.hasAfter, openReplies.has(it.id), !!replyDrafts[it.id], openSteps.has(it.id), it.agent || "", (it.helpers || []).join(), waitsFigma(it)]);

// first run, or no bridge: what the panel needs, so it explains itself
export function renderWelcome() {
  if (S.items.length) return;
  $("list").innerHTML = `<div class="empty">Select a layer, write what should change and send. Nothing leaves your computer.</div>`;
  S.shownCount = 0;
}

export function renderList() {
  renderBadge();
  $("clearAll").hidden = !S.items.length;
  const list = $("list");
  if (!S.items.length && S.connState === "off") return renderWelcome();
  if (!S.items.length) {
    list.innerHTML = `<div class="empty">Select layers, a frame or nothing for the whole page, then write what should change.</div>`;
    S.shownCount = 0;
    return;
  }
  list.querySelector(".empty")?.remove();
  const sc = $("scroll");
  const atBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 40;
  const grew = S.items.length > S.shownCount;
  S.shownCount = S.items.length;
  const seen = new Set<string>();
  let prev: Element | null = null;
  for (const it of S.items) {
    seen.add(it.id);
    let el = list.querySelector(`.item[data-id="${it.id}"]`);
    const sig = itemSig(it);
    const typing = el && document.activeElement && el.contains(document.activeElement);
    if ((!el || el.dataset.sig !== sig) && !typing) {
      const tmp = document.createElement("div");
      tmp.innerHTML = itemHtml(it).trim();
      const fresh = tmp.firstElementChild as HTMLElement;
      fresh.dataset.sig = sig;
      if (el) el.replaceWith(fresh);
      else if (prev) prev.after(fresh);
      else list.prepend(fresh);
      el = fresh;
    }
    if (prev ? prev.nextElementSibling !== el : list.firstElementChild !== el) {
      if (prev) prev.after(el);
      else list.prepend(el);
    }
    prev = el;
  }
  list.querySelectorAll(".item").forEach((el: HTMLElement) => seen.has(el.dataset.id!) || el.remove());
  if (grew || atBottom) sc.scrollTop = sc.scrollHeight;
  loadImages();
}

// the notes of the file being worked on; redrawn when they changed
export function refilter(force: boolean) {
  const key = effectiveKey();
  S.items = key ? S.allItems.filter((i) => i.fileKey === key) : S.allItems.slice();
  renderBadge();
  const sig = JSON.stringify(S.items);
  if (force || sig !== S.lastSig) {
    S.lastSig = sig;
    if (notesOpen) renderList();
    syncMarkers();
  }
}

export const syncMarkers = () =>
  post({ type: "sync-markers", enabled: S.markersOn, items: S.items.map((it) => ({ id: it.id, status: it.status, note: it.note, nodeIds: it.nodes.map((n: any) => n.id) })) });

export function deleteNote(it: any) {
  post({ type: "clear-markers", id: it.id, nodeIds: it.nodes.map((n: any) => n.id) });
  tell({ type: "note-delete", id: it.id });
}

// selecting a layer on the canvas highlights the note about it
const covers = (it: any, path: string[]) => it.nodes.some((n: any) => path.includes(n.id));
export function highlightFor(path: string[]) {
  const it = path.length ? S.items.find((i) => i.status !== "done" && covers(i, path)) || S.items.find((i) => covers(i, path)) : null;
  S.hitId = it ? it.id : null;
  document.querySelectorAll(".item.hit").forEach((el) => el.classList.remove("hit"));
  const el = S.hitId && document.querySelector(`.item[data-id="${S.hitId}"]`);
  if (el) {
    el.classList.add("hit");
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

// ---------- actions ----------
const byId = (id: string) => S.items.find((i) => i.id === id);
function redrawItem(id: string) {
  const el = document.querySelector<HTMLElement>(`.item[data-id="${id}"]`);
  if (!el) return;
  el.dataset.sig = "";
  renderList();
}
function openReply(id: string, placeholder?: string) {
  openReplies.add(id);
  redrawItem(id);
  const input = document.querySelector<HTMLInputElement>(`.replyInput[data-id="${id}"]`);
  if (!input) return;
  if (placeholder) input.placeholder = placeholder;
  input.focus();
}
function sendReply(id: string, text: string) {
  if (!tell({ type: "note-reply", id, text })) return;
  delete replyDrafts[id];
  openReplies.delete(id);
}

$("list").addEventListener("click", (e: any) => {
  const link = e.target.closest("a[data-href], .ref.linked");
  if (link) {
    e.preventDefault();
    e.stopPropagation();
    return post({ type: "open-url", url: link.dataset.href });
  }
  const planOk = e.target.closest("[data-plan-ok]");
  if (planOk) {
    planOk.disabled = true;
    return sendReply(planOk.dataset.planOk, "Plan approved. Go ahead.");
  }
  const planChange = e.target.closest("[data-plan-change]");
  if (planChange) return openReply(planChange.dataset.planChange, "What should change in the plan?");
  const stepsBtn = e.target.closest("[data-steps]");
  if (stepsBtn) {
    const id = stepsBtn.dataset.steps;
    openSteps.has(id) ? openSteps.delete(id) : openSteps.add(id);
    return redrawItem(id);
  }
  const select = e.target.closest("[data-select]");
  if (select) {
    const it = byId(select.dataset.select);
    if (it?.focus) post({ type: "focus", ids: it.focus });
    return;
  }
  const undo = e.target.closest("[data-undo]");
  if (undo) {
    if (tell({ type: "note-undo", id: undo.dataset.undo })) {
      undo.disabled = true;
      notify("Reverting…");
    }
    return;
  }
  const reply = e.target.closest("[data-reply]");
  if (reply) return openReply(reply.dataset.reply);
  const del = e.target.closest("[data-del]");
  if (del) {
    const it = byId(del.dataset.del);
    return it ? deleteNote(it) : void tell({ type: "note-delete", id: del.dataset.del });
  }
  if (e.target.closest(".reply")) return;
  // click a note: go to its layers
  const it = byId(e.target.closest(".item")?.dataset.id);
  const ids = it?.nodes.map((n: any) => n.id);
  if (ids?.length) post({ type: "focus", ids });
});
$("list").addEventListener("input", (e: any) => {
  if (e.target.classList.contains("replyInput")) replyDrafts[e.target.dataset.id] = e.target.value;
});
$("list").addEventListener("focusout", (e: any) => {
  if (!e.target.classList.contains("replyInput")) return;
  const id = e.target.dataset.id;
  if (!e.target.value.trim()) {
    delete replyDrafts[id];
    openReplies.delete(id);
  }
  setTimeout(renderList); // anything that changed while typing
});
$("list").addEventListener("keydown", (e: any) => {
  if (!e.target.classList.contains("replyInput")) return;
  if (e.key === "Escape") {
    e.target.value = "";
    return e.target.blur();
  }
  if (e.key !== "Enter" || e.isComposing) return;
  const text = e.target.value.trim();
  if (!text) return;
  e.target.value = "";
  e.target.blur();
  sendReply(e.target.dataset.id, text);
});
