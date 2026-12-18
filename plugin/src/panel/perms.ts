// Permission prompts, questions and plans from Claude Code (bridge/hooks), shown as cards over the composer.

import { $, esc, notify } from "./dom";
import { tell } from "./link";
import { S } from "./state";
import { richText } from "./markdown";
import { open, renderBadge } from "./shell";

let sig = "";

function permHtml(p: any) {
  const bubble = (html: string) => `<div class="bubble">${html}</div>`;
  const head = `<span class="ph2">${p.noteId ? `Note #${esc(p.noteId)} · ` : ""}${({ permission: "Asks for permission", question: "Claude asks you", plan: "Claude’s plan" } as Record<string, string>)[p.kind] || ""}</span>`;
  if (p.kind === "question") {
    return `${bubble(`${head}
      ${(p.questions || [])
        .map(
          (q: any, qi: number) => `<div class="pq" data-q="${qi}" data-multi="${q.multiSelect ? 1 : 0}">
        ${q.header ? `<span class="chip">${esc(q.header)}</span>` : ""}<b>${esc(q.question)}</b>
        <div class="pchoices">${(q.options || []).map((o: any, oi: number) => `<button class="pchoice" type="button" data-o="${oi}" title="${esc(o.description || "")}"><span>${esc(o.label)}</span>${o.description ? `<small>${esc(o.description)}</small>` : ""}</button>`).join("")}</div>
        <input class="pother" type="text" placeholder="Or write your own answer…">
      </div>`
        )
        .join("")}`)}
      <div class="pa"><button class="btn ghost sm" type="button" data-decide="skip">Skip</button><span class="grow"></span><button class="btn primary sm" type="button" data-decide="answer">Send answers</button></div>`;
  }
  if (p.kind === "plan") {
    return `${bubble(`${head}
      <div class="pplan">${richText(p.plan || "")}</div>
      <input class="pfeedback" type="text" placeholder="What should change? (for Change)">`)}
      <div class="pa"><button class="btn ghost sm" type="button" data-decide="revise">Change</button><span class="grow"></span><button class="btn primary sm" type="button" data-decide="approve">Approve plan</button></div>`;
  }
  return `${bubble(`${head}
    <b>${esc(p.title || "")}</b>
    ${p.sub ? `<span class="sub">${esc(p.sub)}</span>` : ""}
    ${p.detail ? `<details><summary>Details</summary><pre>${esc(p.detail)}</pre></details>` : ""}`)}
    <div class="pa">
      <button class="btn ghost sm" type="button" data-decide="deny">Decline</button>
      <span class="grow"></span>
      <button class="btn ghost sm" type="button" data-decide="always" title="${esc("Don't ask again for " + (p.rule || "this"))}">Always allow</button>
      <button class="btn primary sm" type="button" data-decide="once">Allow once</button>
    </div>`;
}

export function renderPerms() {
  const now = S.perms.map((p) => p.id).join();
  renderBadge();
  if (now === sig) return;
  const fresh = S.perms.some((p) => !sig.split(",").includes(p.id));
  sig = now;
  const box = $("perms");
  box.hidden = !S.perms.length;
  // Cards already up stay as they are: a choice ticked or an answer being typed lives in them
  const up = new Map<string, HTMLElement>([...box.querySelectorAll("[data-perm]")].map((card: HTMLElement) => [card.dataset.perm!, card]));
  for (const p of S.perms) {
    let card = up.get(String(p.id));
    up.delete(String(p.id));
    if (!card) {
      card = document.createElement("div");
      card.className = "perm";
      card.dataset.perm = p.id;
      card.dataset.kind = p.kind || "permission";
      card.innerHTML = permHtml(p);
      box.append(card);
    }
  }
  up.forEach((card) => card.remove());
  if (fresh) {
    notify(({ question: "Claude has a question for you", plan: "Claude made a plan for you to approve" } as Record<string, string>)[S.perms[S.perms.length - 1].kind] || "Claude needs your permission");
    if (!notesOpen) open(false);
  }
}

$("perms").addEventListener("click", (e: any) => {
  const choice = e.target.closest(".pchoice");
  if (choice) {
    const q = choice.closest(".pq");
    if (q.dataset.multi !== "1") q.querySelectorAll(".pchoice").forEach((x: HTMLElement) => x !== choice && x.classList.remove("on"));
    choice.classList.toggle("on");
    return;
  }
  const b = e.target.closest("[data-decide]");
  if (!b) return;
  const card = b.closest("[data-perm]");
  const id = card.dataset.perm;
  const p = S.perms.find((x) => x.id === id) || {};
  const body: Record<string, any> = { type: "perm-answer", id, decision: b.dataset.decide };
  if (p.kind === "question" && body.decision === "answer") {
    body.answers = {};
    for (const el of card.querySelectorAll(".pq")) {
      const q = p.questions[Number(el.dataset.q)];
      const picked = [...el.querySelectorAll(".pchoice.on")].map((x: any) => q.options[Number(x.dataset.o)].label);
      const own = el.querySelector(".pother").value.trim();
      if (own) picked.push(own);
      if (!picked.length) {
        notify("Pick an answer for every question, or Skip");
        el.querySelector(".pother").focus();
        return;
      }
      body.answers[q.question] = picked.join(", ");
    }
  }
  if (p.kind === "plan" && body.decision === "revise") {
    body.feedback = card.querySelector(".pfeedback").value.trim();
    if (!body.feedback) {
      notify("Write what should change");
      card.querySelector(".pfeedback").focus();
      return;
    }
  }
  if (!tell(body)) return;
  card.querySelectorAll("button, input").forEach((x: any) => (x.disabled = true));
  S.perms = S.perms.filter((x) => x.id !== id);
  renderPerms();
});
