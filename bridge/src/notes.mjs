// Notes: a designer leaves a note on layers or the page in the plugin panel, Claude picks it up,
// works on it with the Angelo tools and answers in the note.
//   - the panel talks over the plugin WebSocket (frames below), never over HTTP
//   - local tools (MCP, hooks, watcher) use HTTP routes that refuse any Origin, like /rpc; a write
//     carrying `x-angelo-rid` runs once (the bridge's `dedup`, shared with /rpc)
//   - waiting (new notes, answers) is one long poll held by the bridge (`hold`), not a polling loop
//   - storage: one file per note (<data>/notes/<id>.json) + <data>/meta.json (seq, skills, models)
//
// Panel → bridge frames: notes-get, note-create, note-reply, note-delete, note-undo,
//   note-img, perm-answer, note-config, notes-comments
// Bridge → panel frames: notes (whole state, debounced), note-created, note-img,
//   notes-comments, note-error
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, renameSync, readdirSync } from "node:fs";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { homedir } from "node:os";

const STATUSES = ["pending", "working", "question", "done"];
// "main" is the main session; the four helpers take the notes it hands out (5 at once at most)
export const AGENTS = ["main", "Berta", "Maximus", "Nora", "Rosa"];
const LISTENING_MS = 12000;
const PERM_TTL = 15 * 60 * 1000;
const DECISIONS = { permission: ["once", "always", "deny"], question: ["answer", "skip"], plan: ["approve", "revise"] };
const PATCH_KEYS = ["set", "remove", "move", "swap", "bind", "variables", "text"];
const MODEL_ID = /^[A-Za-z0-9._:-]{1,60}$/;
const IMG_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const MAX_BODY = 120 * 1024 * 1024;
const READ_MS = 120000;

const now = () => new Date().toISOString();
const str = (v, n = 120) => String(v ?? "").replace(/[\u0000-\u001f]/g, "").slice(0, n);
const emptyPatch = () => Object.fromEntries(PATCH_KEYS.map((k) => [k, []]));

const cleanQuestions = (qs) =>
  (Array.isArray(qs) ? qs : [])
    .slice(0, 4)
    .map((q) => ({
      question: String(q?.question ?? "").slice(0, 500),
      header: String(q?.header ?? "").slice(0, 40),
      multiSelect: !!q?.multiSelect,
      options: (Array.isArray(q?.options) ? q.options : [])
        .slice(0, 6)
        .map((o) => ({ label: String(o?.label ?? "").slice(0, 120), description: String(o?.description ?? "").slice(0, 400) })),
    }))
    .filter((q) => q.question);

export function createNotes({ send, call, panelOpen, log = () => {} }) {
  const DATA = process.env.ANGELO_DATA ? process.env.ANGELO_DATA : join(homedir(), ".angelo", "notes");
  const IMAGES = join(DATA, "images");
  const NOTES = join(DATA, "notes");
  const META = join(DATA, "meta.json");
  const LEGACY = join(DATA, "notes.json");
  const CONFIG = join(DATA, "config.json");
  mkdirSync(IMAGES, { recursive: true });
  mkdirSync(NOTES, { recursive: true });

  const bad = (message, code = 400) => Object.assign(new Error(message), { code });
  const ok = (body, status = 200) => ({ status, body });
  const needText = (b) => {
    if (!b.text || !String(b.text).trim()) throw bad("text required");
  };

  const imagePath = (file) => join(IMAGES, file);
  const noteFile = (id) => join(NOTES, `${id}.json`);
  const writeAtomic = (file, value) => {
    writeFileSync(file + ".tmp", JSON.stringify(value));
    renameSync(file + ".tmp", file);
  };

  // A single notes.json (before one file per note) is split once, then kept as notes.json.bak.
  // Fields of removed features go with it: Mobbin references, intent, the selection picture.
  if (existsSync(LEGACY)) {
    try {
      const old = JSON.parse(readFileSync(LEGACY, "utf8"));
      for (const it of old.items || []) {
        const gone = [it.imageFile, ...(it.nodes || []).map((n, i) => (n.hasImage ? `${it.id}-t${i + 1}.png` : null))];
        for (const f of gone) if (f) rmSync(imagePath(f), { force: true });
        delete it.imageFile;
        delete it.intent;
        delete it.references;
        for (const n of it.nodes || []) {
          delete n.image;
          delete n.hasImage;
        }
        writeAtomic(noteFile(it.id), it);
      }
      writeAtomic(META, { seq: old.seq || 0, skills: old.skills || [], models: old.models || [] });
      renameSync(LEGACY, LEGACY + ".bak");
    } catch (error) {
      log(`notes.json migration failed: ${error.message || error}`);
    }
  }

  const readJsonFile = (file) => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  };
  const meta0 = readJsonFile(META) || {};
  const meta = { seq: meta0.seq || 0, skills: meta0.skills || [], models: meta0.models || [] };
  let items = readdirSync(NOTES)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => readJsonFile(join(NOTES, f)))
    .filter((it) => it && it.id)
    .sort((a, b) => Number(a.id) - Number(b.id));
  for (const it of items) meta.seq = Math.max(meta.seq, Number(it.id));

  // only the note that changed is written
  const saveNote = (it) => writeAtomic(noteFile(it.id), it);
  const saveMeta = () => writeAtomic(META, meta);
  const find = (id) => items.find((i) => i.id === String(id));

  const config = () => {
    try {
      return JSON.parse(readFileSync(CONFIG, "utf8"));
    } catch {
      return {};
    }
  };
  const figmaToken = () => process.env.FIGMA_TOKEN || config().figmaToken || null;

  // ---------- presence: Claude is "listening" while a wait is held or it beat recently ----------
  let beatAt = 0;
  let waiting = 0;
  const listening = () => waiting > 0 || Date.now() - beatAt < LISTENING_MS;
  let lastListening = false;
  setInterval(() => {
    if (listening() !== lastListening) changed();
  }, 2000).unref();

  // ---------- one receiver on the wait: the newest wins, the older one is told "replaced" for good ----------
  // A note claimed by a receiver that holds no wait any more, untouched since the claim, goes back to
  // Pending: the session it was pushed to went away before doing anything with it.
  const ORPHAN_MS = Number(process.env.ANGELO_ORPHAN_MS ?? 90000);
  const REPLACED = Symbol("replaced");
  const startedAt = Date.now();
  let lease = null;
  const replaced = new Set();
  const holding = new Map(); // receiver → Set of done() of its held waits
  const lastSeen = new Map(); // receiver → last time a wait of it started or ended
  function takeLease(receiver) {
    if (replaced.has(receiver)) throw bad("replaced", 409);
    if (lease === receiver) return;
    if (lease) {
      replaced.add(lease);
      if (replaced.size > 100) replaced.delete(replaced.values().next().value);
      for (const done of holding.get(lease) || []) done(REPLACED);
    }
    lease = receiver;
  }
  // `claimedBy` is there only while the claim can still be handed back: the session's first own
  // write on the note ends that. The bridge's pictures and the designer's messages do not.
  const keepClaim = (it) => (it.claimedBy = it.claimedAt = undefined);
  setInterval(() => {
    const t = Date.now();
    for (const it of items) {
      const r = it.claimedBy;
      if (it.status !== "working" || !r || holding.get(r)?.size) continue;
      if (t - Math.max(lastSeen.get(r) || startedAt, Date.parse(it.claimedAt)) < ORPHAN_MS) continue;
      Object.assign(it, { status: "pending", agent: null, claimedBy: undefined, claimedAt: undefined, session: undefined, updatedAt: now() });
      saveNote(it);
      log(`note #${it.id} handed back to Pending: ${r} went away`);
      changed();
    }
  }, Math.min(2000, Math.max(200, ORPHAN_MS / 2))).unref();

  // ---------- permissions, questions, plans: memory only ----------
  const perms = new Map();
  let permSeq = 0;
  const publicPerm = (p) => ({
    id: p.id, kind: p.kind, status: p.status, decision: p.decision, answers: p.answers, feedback: p.feedback,
    title: p.title, sub: p.sub, detail: p.detail, rule: p.rule, questions: p.questions, plan: p.plan,
    noteId: p.noteId, createdAt: p.createdAt,
  });
  const prunePerms = () => {
    for (const [k, p] of perms) if (Date.now() - p.at > PERM_TTL) perms.delete(k);
  };

  // ---------- held waits (long polls) wake on every change ----------
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  let pushTimer = null;
  function changed() {
    lastListening = listening();
    bus.emit("change");
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      push();
    }, 50);
  }

  function publicItem(it) {
    const { attachments = [], ...rest } = it;
    return {
      ...rest,
      attachments: attachments.map((a) => ({ n: a.n, name: a.name, mime: a.mime, size: a.size || null, path: imagePath(a.file) })),
      thread: it.thread.map((t) => (t.images ? { ...t, images: t.images.map((im) => ({ ...im, path: imagePath(im.file) })) } : t)),
      hasBefore: existsSync(imagePath(`${it.id}-before.png`)),
      hasAfter: existsSync(imagePath(`${it.id}-after.png`)),
    };
  }
  // the panel needs no local paths and no raw patch, only whether Undo is possible
  function panelItem(it) {
    const { attachments = [], patch, ...rest } = it;
    return {
      ...rest,
      attachments: attachments.map((a) => ({ n: a.n, name: a.name, mime: a.mime, size: a.size || null })),
      hasPatch: !!patch && PATCH_KEYS.some((k) => patch[k]?.length),
      hasBefore: existsSync(imagePath(`${it.id}-before.png`)),
      hasAfter: existsSync(imagePath(`${it.id}-after.png`)),
    };
  }
  function figmaUrl(it) {
    if (!it.fileKey || !it.nodes?.length) return null;
    const realId = it.nodes[0].id;
    return `https://www.figma.com/design/${it.fileKey}/${encodeURIComponent(it.fileName || "file")}?node-id=${realId.replace(":", "-")}`;
  }

  const panelMeta = () => ({
    claude: listening(),
    comments: !!figmaToken(),
    skills: meta.skills,
    models: meta.models,
    count: items.length,
  });
  function push() {
    prunePerms();
    send({
      type: "notes",
      items: items.map(panelItem),
      perms: [...perms.values()].filter((p) => p.status === "pending").map(publicPerm),
      meta: panelMeta(),
      tasks: [...busyAgents()],
    });
  }

  // ---------- operations shared by HTTP and frames ----------
  function create(b) {
    if (!b.note || !String(b.note).trim()) throw bad("note required", 400);
    const id = String(++meta.seq);
    saveMeta();
    const attachments = [];
    for (const a of (Array.isArray(b.attachments) ? b.attachments : []).slice(0, 8)) {
      if (!a || !a.data) continue;
      const buf = Buffer.from(a.data, "base64");
      const mime = String(a.mime || "application/octet-stream").slice(0, 80);
      const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(a.name || ""));
      const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : m ? m[1].toLowerCase() : "bin";
      const n = attachments.length + 1;
      const file = `${id}-att${n}.${ext}`;
      writeFileSync(imagePath(file), buf);
      attachments.push({ n, file, mime, size: buf.length, name: str(a.name || file) });
    }
    const nodes = [];
    for (const raw of (Array.isArray(b.nodes) ? b.nodes : []).slice(0, 12)) {
      if (!raw || !raw.id) continue;
      const node = { id: String(raw.id), name: str(raw.name), type: String(raw.type || ""), w: raw.w ?? null, h: raw.h ?? null };
      if (raw.page) node.page = str(raw.page);
      if (raw.pageId) node.pageId = String(raw.pageId);
      nodes.push(node);
    }
    const it = {
      id,
      status: "pending",
      createdAt: now(),
      updatedAt: now(),
      fileKey: b.fileKey ? str(b.fileKey, 80) : null,
      fileName: b.fileName ? str(b.fileName) : null,
      pageName: b.pageName ? str(b.pageName) : null,
      pageId: b.pageId ? str(b.pageId, 40) : null,
      nodes,
      note: String(b.note).trim().slice(0, 20000),
      priority: b.priority === "urgent" ? "urgent" : "normal",
      batchId: b.batchId ? str(b.batchId, 40) : null,
      batchMode: b.batchMode === "parallel" ? "parallel" : b.batchId ? "order" : null,
      mentions: (Array.isArray(b.mentions) ? b.mentions : [])
        .slice(0, 20)
        .filter((m) => m && m.name)
        .map((m) => ({
          kind: str(m.kind, 20), id: m.id ? str(m.id, 80) : null, key: m.key ? str(m.key, 80) : null,
          name: str(m.name), sub: str(m.sub, 40), library: m.library ? str(m.library) : null,
        })),
      library: b.library ? str(b.library) : null,
      variations: Math.max(1, Math.min(6, Number(b.variations) || 1)),
      useComments: b.useComments === "summarize" ? "summarize" : b.useComments ? "apply" : null,
      model: b.model && MODEL_ID.test(b.model) ? String(b.model) : null,
      modelName: b.model && b.modelName ? str(b.modelName, 60) : null,
      planFirst: !!b.planFirst,
      skill: b.skill ? str(b.skill) : null,
      scope: b.scope === "file" ? "file" : null,
      attachments,
      thread: [],
    };
    items.push(it);
    saveNote(it);
    changed();
    return it;
  }

  function message(it, b) {
    const from = b.from === "claude" ? "claude" : "user";
    needText(b);
    if (from === "claude" && b.status && !STATUSES.includes(b.status)) throw bad("bad status", 400);
    const images = [];
    if (from === "claude" && Array.isArray(b.images)) {
      for (const im of b.images.slice(0, 16)) {
        if (!im || !IMG_EXT[im.mime] || !im.data) continue;
        const buf = Buffer.from(String(im.data), "base64");
        if (!buf.length || buf.length > 8 * 1024 * 1024) continue;
        const k = (it.imgSeq = (it.imgSeq || 0) + 1);
        const file = `${it.id}-m${k}.${IMG_EXT[im.mime]}`;
        writeFileSync(imagePath(file), buf);
        images.push({
          k, file, mime: im.mime,
          link: /^https:\/\//.test(im.link || "") ? String(im.link).slice(0, 500) : null,
          caption: im.caption ? String(im.caption).slice(0, 120) : null,
        });
      }
    }
    const text = String(b.text).trim().slice(0, 20000);
    const prev = from === "claude" && b.replaceLast ? it.thread.findLast((t) => t.from === "claude") : null;
    if (prev) {
      prev.text = text;
      if (images.length) prev.images = images;
    } else {
      it.thread.push({
        from, text, at: now(),
        ...(from === "claude" && b.kind === "plan" ? { kind: "plan" } : {}),
        ...(images.length ? { images } : {}),
      });
    }
    // a user message is unread until Claude answers; it re-opens a finished note
    if (from === "user") {
      it.unread = true;
      // the watcher's dedup key: Claude's own writes (patch, progress, pictures) bump updatedAt, not this
      it.userAt = now();
      if (it.status !== "working") it.status = "pending";
    } else {
      it.unread = false;
      keepClaim(it);
    }
    if (from === "claude" && b.status) it.status = b.status;
    it.updatedAt = now();
    saveNote(it);
    changed();
  }

  // The agent a note goes to when it enters Working: a batch "in order" stays with the agent of
  // its first note; a lone note with nothing in Working goes to main; otherwise the first free
  // helper, main last. null = all five busy (the note waits in Pending).
  // agents on a note in Working: its own agent and the helpers it was split between
  function busyAgents(except) {
    const busy = new Set();
    for (const i of items) {
      if (i === except || i.status !== "working") continue;
      if (i.agent) busy.add(i.agent);
      for (const h of i.helpers || []) busy.add(h);
    }
    return busy;
  }

  // A note split into independent parts: up to `parts` free helpers are reserved on it (none
  // when all are busy: its own agent does every part)
  function split(it, parts) {
    const busy = busyAgents(it);
    if (it.agent) busy.add(it.agent);
    keepClaim(it);
    it.helpers = AGENTS.slice(1).filter((a) => !busy.has(a)).slice(0, Math.max(0, Math.min(4, Number(parts) || 0)));
    it.updatedAt = now();
    saveNote(it);
    changed();
    return it.helpers;
  }

  function pickAgent(it) {
    const working = items.filter((i) => i !== it && i.status === "working" && AGENTS.includes(i.agent));
    if (it.batchId && it.batchMode === "order") {
      const mate = items.find((i) => i !== it && i.batchId === it.batchId && i.agent && i.status === "working");
      if (mate) return mate.agent;
    }
    const busy = busyAgents(it);
    if (it.agent && !busy.has(it.agent)) return it.agent;
    if (!working.length) return "main";
    return [...AGENTS.slice(1), AGENTS[0]].find((a) => !busy.has(a)) || null;
  }

  // The note enters Working (409 when no agent is free), steps reset
  function setWorking(it) {
    if (it.status !== "working") {
      const agent = pickAgent(it);
      if (!agent) throw bad("agents busy: all five are on a note", 409);
      Object.assign(it, { agent, progress: [], status: "working" });
    }
    it.unread = false;
    it.updatedAt = now();
    saveNote(it);
    changed();
  }

  // a revert goes in front: the newest change is undone first, the oldest state wins
  function addPatch(it, patch) {
    if (!patch || !PATCH_KEYS.some((k) => Array.isArray(patch[k]) && patch[k].length)) return false;
    const old = it.patch || emptyPatch();
    it.patch = Object.fromEntries(PATCH_KEYS.map((k) => [k, [...(Array.isArray(patch[k]) ? patch[k] : []), ...(old[k] || [])]]));
    it.reverted = false;
    keepClaim(it);
    it.updatedAt = now();
    saveNote(it);
    changed();
    return true;
  }

  function remove(it) {
    items = items.filter((i) => i !== it);
    const files = [`${it.id}-before.png`, `${it.id}-after.png`,
      ...(it.attachments || []).map((a) => a.file),
      ...it.thread.flatMap((t) => t.images || []).map((im) => im.file)];
    for (const f of files) rmSync(imagePath(f), { force: true });
    rmSync(noteFile(it.id), { force: true });
    changed();
  }

  async function undo(it, left) {
    if (!it.patch) throw new Error("nothing to undo");
    const result = await call("patch", it.patch, { left, timeout: 60000 });
    if (!find(it.id)) return result;
    it.reverted = true;
    it.thread.push({ from: "system", text: "Change reverted from the plugin.", at: now() });
    it.updatedAt = now();
    saveNote(it);
    changed();
    return result;
  }

  // before / after picture of the note's target, stored as a file next to the other images
  function snapshot(it, kind, base64) {
    writeFileSync(imagePath(`${it.id}-${kind}.png`), Buffer.from(base64, "base64"));
    it.updatedAt = now();
    saveNote(it);
    changed();
  }

  // The note enters Working (409 when no agent is free). A fresh Pending note with a target then gets,
  // through the Figma line, the Angelo read of its first node in its agent's own read session (so it
  // voids no other agent's sid; none for a follow-up, the agent may be applying on its last read) and
  // its "before" picture (queued). A read that fails is reported in readError, the claim stands.
  async function claim(it, left, { receiver, session }) {
    const wasPending = it.status === "pending";
    const followUp = Boolean(it.unread);
    setWorking(it);
    // a claim on behalf of a receiver: handed back if that receiver goes away before any change
    it.claimedBy = receiver ? str(receiver, 80) : undefined;
    it.claimedAt = it.claimedBy ? it.updatedAt : undefined;
    // the Claude Code session that took it: the hooks send that session's prompts to the panel, on this note
    if (session) it.session = str(session, 40);
    saveNote(it);
    const out = { agent: it.agent, read: null };
    if (!wasPending || it.scope === "file" || !it.nodes?.length) return out;
    const target = it.nodes[0].id;
    const agent = it.agent;
    if (!followUp) {
      try {
        out.read = (await call("read", { target, agent }, { agent, left, timeout: READ_MS })).angelo;
      } catch (error) {
        out.readError = String(error.message || error);
      }
      if (!find(it.id)) throw bad("not found", 404);
    }
    // The "before" picture is queued, not awaited (a large frame's export takes seconds): the
    // Figma line runs it ahead of any write the agent sends after this claim. No `left`: the
    // claim's caller is gone by then, the picture is still wanted.
    call("export", { id: target, maxPx: 1600, agent }, { agent })
      .then(({ data }) => find(it.id) && snapshot(it, "before", data))
      .catch(() => {});
    return out;
  }

  // Reply + done. The layers the note's writes changed or created (its revert patch, else its
  // targets) become the panel's "Select" offer. The "after" picture of the target follows in the
  // background, through the Figma line: the designer sees the answer at once.
  function finish(it, b) {
    const patch = it.patch || {};
    const ids = new Set(PATCH_KEYS.filter((k) => k !== "variables").flatMap((k) => (patch[k] || []).map((e) => (typeof e === "string" ? e : e?.id))));
    it.focus = [...ids].filter(Boolean).slice(0, 500);
    if (!it.focus.length) it.focus = (it.nodes || []).map((n) => n.id);
    message(it, { from: "claude", text: b.text, status: "done", images: b.images });
    shoot(it, "after", it.agent);
  }

  // The picture of a note's target, taken in the background through the Figma line. `agent`: the
  // one whose turn it takes (none for a bridge job: its calls never wait behind a build).
  function shoot(it, kind, agent = null) {
    const target = it.nodes?.[0]?.id || it.focus?.[0];
    if (!target) return;
    call("export", { id: target, maxPx: 1600, ...(agent ? { agent } : {}) }, { agent })
      .then(({ data }) => find(it.id) && snapshot(it, kind, data))
      .catch(() => {});
  }

  function imageOf(it, kind) {
    const att = /^att(\d+)$/.exec(kind);
    const msg = /^m(\d+)$/.exec(kind);
    if (msg) {
      const im = it.thread.flatMap((t) => t.images || []).find((x) => x.k === Number(msg[1]));
      return im ? { file: im.file, mime: im.mime } : null;
    }
    if (att) {
      const a = (it.attachments || []).find((x) => x.n === Number(att[1]));
      return a ? { file: a.file, mime: a.mime } : null;
    }
    if (kind === "before" || kind === "after") return { file: `${it.id}-${kind}.png`, mime: "image/png" };
    return null;
  }

  function setConfig(b) {
    const token = String(b.figmaToken || "").trim();
    if (token && !/^figd_[A-Za-z0-9_-]{10,200}$/.test(token)) throw bad("that does not look like a Figma token (figd_…)", 400);
    const cfg = config();
    if (token) cfg.figmaToken = token;
    else delete cfg.figmaToken;
    writeFileSync(CONFIG, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    changed();
  }

  async function fileComments(fileKey) {
    const token = figmaToken();
    if (!token) throw bad("no Figma token: set it in the panel (Options → Comments) or FIGMA_TOKEN", 412);
    const r = await fetch(`https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}/comments`, {
      headers: { "X-Figma-Token": token },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw bad(`Figma API ${r.status}: ${(await r.text()).slice(0, 200)}`, 502);
    const { comments = [] } = await r.json();
    const threads = new Map();
    for (const c of comments.filter((c) => !c.parent_id)) {
      threads.set(c.id, { id: c.id, nodeId: c.client_meta?.node_id || null, resolved: !!c.resolved_at, messages: [] });
    }
    for (const c of comments.slice().sort((a, b) => a.created_at.localeCompare(b.created_at))) {
      const t = threads.get(c.parent_id || c.id);
      if (t) t.messages.push({ who: c.user?.handle || "someone", text: c.message, at: c.created_at });
    }
    return [...threads.values()];
  }

  function answerPerm(p, b) {
    if (!DECISIONS[p.kind].includes(b.decision)) throw bad("decision: " + DECISIONS[p.kind].join("|"), 400);
    if (p.status !== "pending") throw bad("already " + p.status, 409);
    const answers = p.kind === "question" && b.answers && typeof b.answers === "object"
      ? Object.fromEntries(p.questions.map((q) => [q.question, String(b.answers[q.question] ?? "").slice(0, 2000)]))
      : null;
    Object.assign(p, { status: "answered", decision: b.decision, answers, feedback: b.feedback ? String(b.feedback).slice(0, 4000) : null });
    // Nobody is holding this card (the ask timed out): the answer goes in the thread, where
    // note_get and the watcher find it
    const it = p.kind === "question" && !p.waiters && p.noteId && find(p.noteId);
    if (it) {
      const lines = answers ? Object.entries(answers).map(([q, a]) => `${q} → ${a}`) : [];
      message(it, { from: "user", text: ["Answer to your questions:", ...(b.decision === "skip" ? ["(skipped: decide with the most sensible default)"] : lines)].join("\n") });
    } else changed();
  }

  // hold a request until test() returns a value, the timeout passes, or the client leaves.
  // `counts`: the held wait is Claude listening (presence).
  // `receiver`: the wait belongs to it (released with REPLACED when a newer receiver takes the lease).
  function hold(request, timeoutMs, test, counts = false, receiver = null) {
    if (receiver) lastSeen.set(receiver, Date.now());
    return new Promise((resolve) => {
      const first = test();
      if (first) return resolve(first);
      let over = false;
      const done = (value) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        bus.off("change", check);
        request.off("close", gone);
        if (receiver) {
          holding.get(receiver)?.delete(done);
          lastSeen.set(receiver, Date.now());
        }
        if (counts) {
          waiting--;
          beatAt = Date.now();
          changed();
        }
        resolve(value);
      };
      const check = () => {
        const value = test();
        if (value) done(value);
      };
      const gone = () => done(null);
      const timer = setTimeout(done, timeoutMs, null);
      bus.on("change", check);
      request.on("close", gone);
      if (receiver) {
        if (!holding.has(receiver)) holding.set(receiver, new Set());
        holding.get(receiver).add(done);
      }
      if (counts) {
        waiting++;
        changed();
      }
    });
  }

  // ---------- HTTP for local tools (MCP, hooks, watcher): any Origin is refused ----------
  const ROUTE = /^\/(notes|permissions|presence|skills|models|comments|notes-config)(\/|$)/;

  // `dedup(rid, run)` (the bridge's, shared with /rpc): run(left) → { status, body, notRun } once per rid
  async function http(request, url, json, readJson, dedup) {
    if (!ROUTE.test(url.pathname)) return false;
    if (request.headers.origin !== undefined) {
      json(403, { error: "origin refused" });
      return true;
    }
    const parts = url.pathname.split("/").filter(Boolean);
    const m = request.method;
    const b = m === "POST" ? await readJson(MAX_BODY) : {};
    if (b === null) return true;
    // a read, a beat or a held wait is not a write: nothing to replay
    const write = m !== "GET" && parts[0] !== "presence" && !(parts[0] === "notes" && parts[1] === "wait");
    const run = async (left) => {
      try {
        return await route(request, url, parts, m, b, left);
      } catch (error) {
        const status = error.code >= 400 && error.code < 600 ? error.code : 500;
        return { status, body: { error: String(error.message || error) }, notRun: true };
      }
    };
    const out = write ? await dedup(request.headers["x-angelo-rid"], run) : await run(null);
    if (out.raw) json.raw(200, out.raw.mime, out.raw.buf);
    else json(out.status, out.body);
    return true;
  }

  async function route(request, url, parts, m, b, left) {
    if (parts[0] === "presence" && m === "POST") {
      beatAt = Date.now();
      // a receiver's beat keeps its claims while it works between two waits
      if (b.receiver) lastSeen.set(str(b.receiver, 80), beatAt);
      // a beat changes nothing the panel shows unless Claude was not listening
      if (!lastListening) changed();
      return ok({ ok: true });
    }
    if (parts[0] === "notes-config" && m === "POST") {
      setConfig(b);
      return ok({ ok: true, comments: !!figmaToken() });
    }
    if (parts[0] === "skills" || parts[0] === "models") {
      if (m === "GET") return ok(meta[parts[0]]);
      if (parts[0] === "skills") {
        meta.skills = (Array.isArray(b.skills) ? b.skills : []).slice(0, 200).filter((k) => k && k.name)
          .map((k) => ({ name: str(k.name), description: str(k.description, 200) }));
      } else {
        meta.models = (Array.isArray(b.models) ? b.models : []).slice(0, 20).filter((x) => x && x.id && MODEL_ID.test(x.id))
          .map((x) => ({ id: String(x.id), name: str(x.name || x.id, 60) }));
      }
      saveMeta();
      changed();
      return ok({ ok: true, count: meta[parts[0]].length });
    }
    if (parts[0] === "comments" && parts.length === 2 && m === "GET") {
      const threads = await fileComments(parts[1]);
      return ok(url.searchParams.get("open") === "1" ? threads.filter((t) => !t.resolved) : threads);
    }
    if (parts[0] === "permissions") {
      prunePerms();
      if (parts.length === 1 && m === "GET") {
        const status = url.searchParams.get("status");
        return ok([...perms.values()].filter((p) => !status || p.status === status).map(publicPerm));
      }
      if (parts.length === 1 && m === "POST") {
        const kind = DECISIONS[b.kind] ? b.kind : "permission";
        const p = {
          id: String(++permSeq), kind, at: Date.now(), createdAt: now(), status: "pending",
          decision: null, answers: null, feedback: null,
          title: str(b.title, 120), sub: str(b.sub, 300), detail: String(b.detail ?? "").slice(0, 4000), rule: str(b.rule, 200),
          noteId: b.noteId ? str(b.noteId, 12) : null,
          questions: kind === "question" ? cleanQuestions(b.questions) : null,
          plan: kind === "plan" ? String(b.plan ?? "").slice(0, 20000) : null,
        };
        perms.set(p.id, p);
        changed();
        return ok(publicPerm(p), 201);
      }
      const p = perms.get(parts[1]);
      if (!p) throw bad("not found", 404);
      // ?wait=ms holds until the panel answers
      if (parts.length === 2 && m === "GET") {
        const wait = Math.min(Number(url.searchParams.get("wait")) || 0, 300000);
        if (wait > 0) {
          p.waiters = (p.waiters || 0) + 1;
          try {
            await hold(request, wait, () => p.status !== "pending" && p);
          } finally {
            p.waiters--;
          }
          // its asker died (a killed hook never expires its card): nobody is left to answer.
          // A note's question stays, its answer goes in the thread.
          if (p.status === "pending" && !p.waiters && request.socket.destroyed && !(p.kind === "question" && p.noteId)) {
            p.status = "expired";
            changed();
          }
        }
        return ok(publicPerm(p));
      }
      if (parts.length === 2 && m === "POST") {
        answerPerm(p, b);
        return ok(publicPerm(p));
      }
      if (parts[2] === "expire" && m === "POST") {
        if (p.status === "pending") p.status = "expired";
        changed();
        return ok(publicPerm(p));
      }
    }
    if (parts[0] !== "notes") throw bad("no route", 404);
    // panel state for hooks: is the panel open, and which note is Claude on (?session=: that session's own)
    if (parts[1] === "health" && m === "GET") {
      const session = url.searchParams.get("session");
      const working = items
        .filter((i) => i.status === "working" && (!session || i.session === session))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      return ok({ ok: true, panel: panelOpen(), claude: listening(), working: working ? working.id : null, count: items.length, data: DATA });
    }
    // long poll: notes waiting or with an unread message, not in `seen` ({ id: updatedAt })
    if (parts[1] === "wait" && m === "POST") {
      const seen = b.seen && typeof b.seen === "object" ? b.seen : {};
      const timeout = Math.max(1000, Math.min(Number(b.timeout) || 45000, 600000));
      const fresh = () => {
        // a pending note waits here until an agent is free to take it
        const f = items.filter((i) => (i.status === "pending" || i.unread) && seen[i.id] !== (i.userAt || i.updatedAt) && (i.status !== "pending" || pickAgent(i)));
        return f.length ? f : null;
      };
      const receiver = b.receiver ? str(b.receiver, 80) : null;
      if (receiver) takeLease(receiver);
      const got = await hold(request, timeout, fresh, true, receiver);
      if (got === REPLACED) throw bad("replaced", 409);
      return ok((got || []).map(publicItem));
    }
    if (parts.length === 1 && m === "GET") {
      const status = url.searchParams.get("status");
      const fileKey = url.searchParams.get("fileKey");
      const unread = url.searchParams.get("unread") === "1";
      let list = items;
      if (status) list = list.filter((i) => status.split(",").includes(i.status) || (unread && i.unread));
      if (fileKey) list = list.filter((i) => i.fileKey === fileKey);
      return ok(list.map(publicItem));
    }
    if (parts.length === 1 && m === "POST") return ok(publicItem(create(b)), 201);
    const it = find(parts[1]);
    if (!it) throw bad("not found", 404);
    if (parts[2] === "image" && parts.length === 4 && m === "GET") {
      const f = imageOf(it, parts[3]);
      if (!f || !existsSync(imagePath(f.file))) throw bad("no image", 404);
      return { raw: { mime: f.mime, buf: readFileSync(imagePath(f.file)) } };
    }
    if (parts.length === 2 && m === "GET") return ok({ ...publicItem(it), figmaUrl: figmaUrl(it) });
    if (parts.length === 2 && m === "DELETE") {
      remove(it);
      return ok({ ok: true });
    }
    if (parts[2] === "messages" && m === "POST") {
      message(it, b);
      return ok(publicItem(it));
    }
    if (parts[2] === "claim" && m === "POST") {
      return ok(await claim(it, left, b));
    }
    if (parts[2] === "split" && m === "POST") {
      if (it.status !== "working") throw bad("split: the note is not in Working", 409);
      return ok({ agent: it.agent, helpers: split(it, b.parts) });
    }
    if (parts[2] === "progress" && m === "POST") {
      needText(b);
      keepClaim(it);
      it.progress = [...(it.progress || []), { text: String(b.text).replace(/\s+/g, " ").trim().slice(0, 200), at: now() }].slice(-40);
      it.updatedAt = now();
      saveNote(it);
      changed();
      return ok({ ok: true });
    }
    if (parts[2] === "finish" && m === "POST") {
      needText(b);
      finish(it, b);
      return ok({ ok: true });
    }
    if (parts[2] === "undo" && m === "POST") return ok({ ok: true, result: await undo(it, left) });
    throw bad("no route", 404);
  }

  // ---------- frames from the panel ----------
  const FRAMES = new Set(["notes-get", "note-create", "note-reply", "note-delete", "note-undo", "note-img", "perm-answer", "note-config", "notes-comments"]);
  async function frame(f) {
    if (!FRAMES.has(f.type)) return false;
    const fail = (error) => send({ type: "note-error", ref: f.ref ?? null, op: f.type, error: String(error.message || error) });
    try {
      if (f.type === "notes-get") push();
      else if (f.type === "note-create") {
        const it = create(f.note || {});
        send({ type: "note-created", ref: f.ref ?? null, id: it.id });
      } else if (f.type === "perm-answer") {
        const p = perms.get(String(f.id));
        if (!p) throw new Error("that prompt is gone");
        answerPerm(p, f);
      } else if (f.type === "note-config") setConfig(f);
      else if (f.type === "notes-comments") {
        const threads = await fileComments(String(f.fileKey || ""));
        send({ type: "notes-comments", fileKey: f.fileKey, threads });
      } else {
        const it = find(f.id);
        if (!it) throw new Error("note not found");
        if (f.type === "note-reply") message(it, { from: "user", text: f.text });
        else if (f.type === "note-delete") remove(it);
        else if (f.type === "note-undo") await undo(it);
        else if (f.type === "note-img") {
          const file = imageOf(it, String(f.kind));
          const p = file && imagePath(file.file);
          if (!p || !existsSync(p)) send({ type: "note-img", id: it.id, kind: f.kind, missing: true });
          else send({ type: "note-img", id: it.id, kind: f.kind, mime: file.mime, data: readFileSync(p).toString("base64") });
        }
      }
    } catch (error) {
      log(`${f.type} : ${error.message || error}`);
      fail(error);
    }
    return true;
  }

  // a revert captured by apply/exec on a note's behalf
  function addRevert(noteId, revert) {
    // "kept" | "missing" (no such note) | "empty" (nothing revertible in the patch)
    const it = find(noteId);
    if (!it) return "missing";
    return revert && addPatch(it, revert) ? "kept" : "empty";
  }

  // A bridge job shown in the panel like a note (the auto-correction after a build): Working with
  // short steps, then a closing line. Its agent is outside AGENTS, so it holds no agent slot, and
  // it is never pending nor unread, so the watcher does not hand it to Claude. It is claimed and
  // finished by the bridge, not through claim() / finish(): its before and after pictures (the
  // panel's thumbnail needs both) are taken here.
  function job({ title, node, fileName = null }) {
    const it = create({ note: title, nodes: node ? [node] : [], fileName });
    Object.assign(it, { status: "working", agent: "auto", progress: [] });
    saveNote(it);
    changed();
    shoot(it, "before");
    let open = true;
    return {
      step(text) {
        if (!open || !find(it.id)) return;
        it.progress = [...it.progress, { text: String(text).slice(0, 200), at: now() }].slice(-40);
        it.updatedAt = now();
        saveNote(it);
        changed();
      },
      finish(text) {
        if (!open || !find(it.id)) return;
        open = false;
        message(it, { from: "claude", text, status: "done" });
        shoot(it, "after");
      },
    };
  }

  return { http, frame, push, addRevert, listening, job };
}
