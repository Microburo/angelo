// @mentions: typing "@" in the note searches variables, styles, components and libraries (the main thread answers).

import { $, esc, post } from "./dom";
import { S } from "./state";
import { optionsSummary, updateSend } from "./compose";

let options: any[] = [];
let index = 0;
let query: string | null = null;

const currentQuery = () => {
  const ta = $("note");
  return /(^|\s)@([^\s@]{0,40})$/.exec(ta.value.slice(0, ta.selectionStart))?.[2] ?? null;
};

export function hideMentions() {
  $("mention").hidden = true;
  options = [];
}

export function showMentions(q: string, results: any[]) {
  if (q !== query) return; // an older answer
  options = results;
  index = 0;
  const box = $("mention");
  box.innerHTML = results.length
    ? results.map((r, i) => `<div class="opt${i ? "" : " on"}" data-i="${i}"><b>${esc(r.name)}</b><span>${esc(r.sub)}${r.library ? " · " + esc(r.library) : ""}</span></div>`).join("")
    : `<div class="none">Nothing called “${esc(q)}” in this file or its libraries</div>`;
  box.hidden = false;
}

function pick(i: number) {
  const r = options[i];
  if (!r) return;
  const ta = $("note");
  const pos = ta.selectionStart;
  const start = ta.value.slice(0, pos).lastIndexOf("@");
  ta.value = ta.value.slice(0, start) + "@" + r.name + " " + ta.value.slice(pos);
  const caret = start + r.name.length + 2;
  ta.setSelectionRange(caret, caret);
  if (!S.mentions.some((m) => m.kind === r.kind && (m.key || m.id) === (r.key || r.id))) S.mentions.push(r);
  if (r.kind === "library" && [...$("library").options].some((o: any) => o.value === r.name)) {
    $("library").value = r.name;
    optionsSummary();
  }
  hideMentions();
  ta.focus();
  updateSend();
}

/** Keys for the open suggestion list; true when the key was taken. */
export function mentionKey(e: KeyboardEvent): boolean {
  if ($("mention").hidden || !options.length) {
    if (e.key === "Escape") hideMentions();
    return false;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    index = (index + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length;
    $("mention").querySelectorAll(".opt").forEach((o: HTMLElement, i: number) => o.classList.toggle("on", i === index));
  } else if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || e.key === "Tab") pick(index);
  else if (e.key === "Escape") hideMentions();
  else return false;
  e.preventDefault();
  return true;
}

$("note").addEventListener("input", () => {
  query = currentQuery();
  if (query === null) return hideMentions();
  post({ type: "mention-search", q: query });
});
$("note").addEventListener("blur", () => setTimeout(hideMentions, 150));
$("mention").addEventListener("mousedown", (e: any) => {
  const o = e.target.closest(".opt");
  if (!o) return;
  e.preventDefault();
  pick(Number(o.dataset.i));
});
