// Claude's replies: paragraphs, "- " lists, **bold**, [label](url) and bare links (opened in the browser).

import { esc } from "./dom";

const INLINE = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s)]*|https?:\/\/[^\s)]+)/gi;

function linkLabel(url: string) {
  const u = url.replace(/^https?:\/\//, "").replace(/^www\./, "");
  const [host, ...path] = u.split("/");
  return path.join("/").length > 12 ? `${host}/${path[0]}/…` : u;
}

function inlineText(raw: string) {
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  INLINE.lastIndex = 0;
  while ((m = INLINE.exec(raw))) {
    let [all, label, href, bold, bare] = m;
    let tail = "";
    if (bare) {
      const t = bare.match(/[.,;:!?]+$/);
      if (t) {
        tail = t[0];
        bare = bare.slice(0, -tail.length);
      }
    }
    out += esc(raw.slice(last, m.index));
    if (bold) out += `<b>${esc(bold)}</b>`;
    else {
      const url = href || (/^https?:/i.test(bare) ? bare : "https://" + bare);
      out += `<a data-href="${esc(url)}" title="${esc(url)}">${esc(label || linkLabel(bare))}</a>${esc(tail)}`;
    }
    last = m.index + all.length;
  }
  return out + esc(raw.slice(last));
}

export function richText(text: string) {
  const blocks: Array<{ type: string; lines?: string[] }> = [];
  for (const line of String(text).split("\n")) {
    const li = line.match(/^\s*([-•*]|\d+[.)])\s+(.*)$/);
    const kind = li && /\d/.test(li[1]) ? "ol" : "ul";
    const h = line.match(/^\s*#{1,4}\s+(.*)$/);
    if (h) {
      blocks.push({ type: "p", lines: ["**" + h[1].replace(/\*\*/g, "") + "**"] }, { type: "gap" });
      continue;
    }
    const prev = blocks[blocks.length - 1];
    if (li) prev && prev.type === kind ? prev.lines!.push(li[2]) : blocks.push({ type: kind, lines: [li[2]] });
    else if (!line.trim()) blocks.push({ type: "gap" });
    else prev && prev.type === "p" ? prev.lines!.push(line) : blocks.push({ type: "p", lines: [line] });
  }
  return blocks
    .map((b) =>
      b.type === "ul" || b.type === "ol"
        ? `<${b.type}>${b.lines!.map((l) => `<li>${inlineText(l)}</li>`).join("")}</${b.type}>`
        : b.type === "p"
          ? `<p>${b.lines!.map(inlineText).join("<br>")}</p>`
          : ""
    )
    .join("");
}
