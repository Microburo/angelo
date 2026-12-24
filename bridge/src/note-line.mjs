// A note text that sends the agent elsewhere (another frame, a mail, a link, a draft) or asks for
// a whole new screen is never a one-call note, however short.
const ELSEWHERE = /https?:|www\.|@|e-?mail|\bmail|courriel|frame|frêne|page|brouillon|draft|source|lien|link|version|mobile|desktop|tablet|écran|screen|maquette|mockup|design (de|du|of)/i;
const SHORT_NOTE = 120;

// Nothing beyond the note line itself: no options, files, mentions or extra messages, a short
// text that points nowhere else, so note_get would add nothing and the note can be done in one call.
export function isSimple(it) {
  return (
    it.scope !== "file" && !(it.variations > 1) && !it.useComments && !it.model && !it.planFirst &&
    !it.skill && !it.library && !it.mentions?.length && !it.attachments?.length && !it.batchId &&
    !it.thread.some((m) => m.from === "user") &&
    typeof it.note === "string" && it.note.length <= SHORT_NOTE && !ELSEWHERE.test(it.note)
  );
}

// A notes-feed event as one channel message: what the watcher puts on one JSON line, as text.
export function channelContent(event) {
  return [
    "Angelo note (already claimed, handle it with the angelo-notes skill):",
    event.note,
    event.read ? `read: ${event.read}` : "",
    event.tree ? `tree:\n${event.tree}` : "",
    event.fast ? `fast: ${event.fast}` : "",
  ].filter(Boolean).join("\n");
}

// Claude Code's Monitor cuts each stdout line at 500 characters and a burst of lines at about 3000,
// and strips indentation: the tree's nesting is printed as one "·" per level.
const LINE_MAX = 480;
const EVENT_MAX = 2700;
const fold = (line) => line.match(new RegExp(`.{1,${LINE_MAX}}`, "gu")) || [];

const dotted = (line) => line.replace(/^(?: {2})+/, (pad) => "·".repeat(pad.length / 2));

// A notes-feed event as the lines the watcher prints: the note, `fast` and `read` as JSON first (one
// line, two when long), then the tree as it is. A tree that would be cut is left to the `read` file,
// and `fast` with it: it promises a complete event.
export function watchLines({ note, read, tree, fast }) {
  const build = (extra, body) => {
    const one = JSON.stringify({ note, ...extra });
    if (one.length <= LINE_MAX) return [one, ...body];
    let short = note;
    while (JSON.stringify({ note: short }).length > LINE_MAX) short = `${short.slice(0, -21)}…`;
    return [JSON.stringify({ note: short }), JSON.stringify(extra), ...body];
  };
  const where = read ? { read } : {};
  const whole = build({ ...(fast ? { fast } : {}), ...where }, tree ? ["tree (· = one level):", ...tree.split("\n").map(dotted).flatMap(fold)] : []);
  return whole.join("\n").length <= EVENT_MAX ? whole : build(where, []);
}

// One line per note, shared by note_get (MCP) and the notes watcher.
export function noteLine(it) {
  const last = it.thread.at(-1);
  const fromUser = last?.from === "user";
  const kind = fromUser ? (it.status === "working" ? " (message while working)" : " (follow-up)") : "";
  const opts = [
    it.scope === "file" ? "whole file" : "",
    it.variations > 1 ? `${it.variations} versions` : "",
    it.useComments ? `comments: ${it.useComments}` : "",
    it.model ? `model ${it.modelName || it.model} (id ${it.model})` : "",
    it.planFirst ? "plan first" : "",
    it.skill ? `skill ${it.skill}` : "",
    it.library ? `library ${it.library}` : "",
    it.mentions?.length ? `${it.mentions.length} mention(s)` : "",
    it.attachments?.length ? `${it.attachments.length} file(s)` : "",
    it.batchId ? `batch ${it.batchId} (${it.batchMode})` : "",
    it.priority === "urgent" ? "urgent" : "",
  ].filter(Boolean).join(", ");
  const where = it.scope === "file"
    ? "whole file"
    : it.nodes.length
    ? it.nodes.map((n) => `${n.name} (${n.id})`).join(", ")
    : `page "${it.pageName || "?"}"`;
  const agent = it.agent ? ` → ${it.agent}` : "";
  return `#${it.id} [${it.status}]${agent}${kind}${opts ? ` [${opts}]` : ""}: ${(fromUser ? last.text : it.note).replace(/\s+/g, " ").slice(0, 300)} — ${where}`;
}
