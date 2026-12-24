// Angelo MCP server: a thin stdio client in front of the local bridge.
// Starts the bridge itself when it is not already listening.
//
// Two families of tools over one channel: angelo_* reads the selection as compact
// text, local_figma_use runs arbitrary Plugin API JS. Same plugin, same undo
// model, same file guard.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { channelContent, noteLine } from "./note-line.mjs";
import { startFeed } from "./feed.mjs";
import { execFileSync } from "node:child_process";
import { claudeSession, figmaRunning, makeClient } from "./client.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ANGELO_PORT ?? 8787);
const BASE = `http://127.0.0.1:${PORT}`; // shown by angelo_status

// An exec result over MAX_RESULT chars fills the session's context (then a compaction makes the
// designer wait): the reply is its start and the path of the whole.
const MAX_RESULT = 12_000;
const RESULT_START = 4_000;
let results = 0;
function keepResult(body) {
  const path = join(tmpdir(), "angelo-results", `${process.pid}-${++results}.json`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, body, { mode: 0o600 });
  return path;
}

const PLUGIN_HINT =
  "Angelo plugin closed in Figma Desktop. Open it (Plugins → Development → Angelo) and leave it open.";

// Finding, starting and replacing the bridge is shared with the watcher (client.mjs).
const client = makeClient({ role: "mcp", entry: fileURLToPath(import.meta.url), port: PORT });
const ensureBridge = client.ensure;

// Hello every few seconds: the bridge knows a Claude session is there (shown in the plugin and
// in the extension), and a bridge that is gone or too old to answer is started again here,
// without waiting for the next tool call. Never while Figma is closed: nothing to bridge to.
const HELLO_MS = 5000;
let helloBusy = false;
setInterval(async () => {
  if (helloBusy) return;
  helloBusy = true;
  try {
    if (!(await client.hello()) && (await figmaRunning())) await ensureBridge();
  } catch {}
  helloBusy = false;
}, HELLO_MS).unref();
client.hello().catch(() => {});

// The bridge is assumed up: a call costs one round trip, not a health probe plus a call. Only a
// refused connection starts the bridge and retries (client.fetch, same rid). A closed plugin is
// reported by the bridge itself (503 "plugin disconnected"). Any other failure may come after the
// bridge took the call: a write sent again would run twice, so it is reported, never replayed.
const bridgeFetch = (path, method, body, timeout) => client.fetch(path, { method, body, timeout });

async function rpc(method, params, extra) {
  const response = await bridgeFetch("/rpc", "POST", { method, params, ...extra });
  const payload = await response.json().catch(() => ({ error: "unreadable bridge response" }));
  if (!response.ok || payload.error) {
    throw new Error(payload.error === "plugin disconnected" ? PLUGIN_HINT : payload.error);
  }
  return payload.result;
}

// Agent making the call (main or a helper: Berta, Maximus, Nora, Rosa). The bridge gives each
// agent its turn in Figma, the plugin keeps one read per agent: a helper's read never voids
// another agent's sid.
const AGENT_ARG = z.any().optional().describe('your agent name when the note was handed to you (e.g. "Berta"); default "main"');
const agentName = (a) => (typeof a === "string" && /^[A-Za-z][\w-]{0,39}$/.test(a) ? a : "main");

function text(value) {
  return { content: [{ type: "text", text: value }] };
}

function fail(value) {
  return { content: [{ type: "text", text: `Error: ${value}` }], isError: true };
}

// Channel mode (the `angelo` launcher sets it): panel notes are pushed into the session as
// <channel source="angelo"> messages by the notes feed, instead of a watcher under Monitor.
// The launcher sets ANGELO_CHANNEL to the pid of the Claude Code it becomes. Every child inherits
// the variable (a `claude -p` run from Bash or by the bridge): only the MCP whose own Claude Code
// is that pid (parent, or grandparent through a shell) opens the channel.
function launchedByChannel() {
  const owner = Number(process.env.ANGELO_CHANNEL);
  if (!owner) return false;
  if (owner === process.ppid) return true;
  try {
    return Number(execFileSync("ps", ["-o", "ppid=", "-p", String(process.ppid)], { encoding: "utf8" }).trim()) === owner;
  } catch {
    return false;
  }
}
const CHANNEL = launchedByChannel();
const RECEIVER = `mcp-${process.pid}`;
const CHANNEL_INSTRUCTIONS =
  'Angelo panel notes arrive as <channel source="angelo"> messages: each is a note already claimed for you; ' +
  "handle it with the angelo-notes skill, then end the turn. Never arm the notes watcher (Monitor) in this session.";

const server = new McpServer(
  { name: "angelo", version: "0.1.0" },
  CHANNEL ? { capabilities: { experimental: { "claude/channel": {} } }, instructions: CHANNEL_INSTRUCTIONS } : undefined
);

server.registerTool(
  "local_figma_use",
  {
    title: "Figma local exec",
    description:
      "To inspect layers (names, sizes, texts, layout, colors, styles), call angelo_read, one or several ids at once: no " +
      "script to write. This tool changes the file, or reads what angelo_read does not give. " +
      "Run Figma Plugin API JS (~56 ms) in the file where the Angelo plugin is open (Figma Desktop, local " +
      "fonts). Reply starts with [file › page]; `file` refuses any other file. Plain Plugin API only (no " +
      "figma.createAutoLayout / node.query / node.set / node.screenshot); async forms only: getMainComponentAsync(), " +
      "setTextStyleIdAsync(id), page.loadAsync() before its children. Not atomic: on error, earlier changes " +
      "stay; one script = one undo step. In scope: `figma` + `H`: hex('#f00') → rgb, hex(color) → '#FF0000', solid(h|color,opacity?), byId(id)*, " +
      "find(root,name), findAll(root,predOrName), frame({layoutMode,name,spacing,padding,fills,parent}), " +
      "text(chars,{textStyle,font,style,size,fills,name,parent})* [file's text styles first; textStyle = label/name to choose, null = raw font], " +
      "textStyles(node,{dry})* [existing texts onto the file's nearest text styles, colors untouched], loadFonts(root)* [every font under root], " +
      "varByName(name)*, style(label|name)* / variable(label|name)* [local style or variable from a read label like p.x or t.x, or its Figma name; null if none], bindFill(node,variable), shot(node,scale?)* [PNG, longest side ≤1024, max 6], " +
      "pause(ms)* [lets Figma repaint], cursor(name?)* → c.stage({name,width,height?,after?|x,y})* [empty root " +
      "frame shown at once], c.to(node|[x,y]), c.idle(ms), c.reveal(node), c.ring.follow(node|null), c.done() " +
      "— live agent cursor + ring, removed when the exec ends. * = async. Timeout 30 s.",
    // Both arguments stay loose on purpose: a schema rejection would surface as a
    // protocol error, and callers expect a readable isError instead.
    inputSchema: {
      code: z.any().optional().describe("Plugin API JS (`figma`, `H` in scope), top-level await + return"),
      file: z.any().optional().describe("Expected figma.root.name — refused in any other file"),
      note: z.any().optional().describe("Note id being worked on, only on a script that changes the file (slower: layers are recorded before and after): the change is recorded behind the note's Undo button (fetched nodes and up to 400 layers below are kept; create nodes with H.frame/H.text, H.keep(node) anything else, `undo` names what is not covered)"),
      finish: z.any().optional().describe("with note: reply text — on success the note is marked done (simple note = this one call)"),
      agent: AGENT_ARG,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true, // runs arbitrary JS: can delete or alter any node
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async ({ code, file, note, agent, finish }) => {
    if (typeof code !== "string" || code.trim() === "") {
      return fail(
        "`code` parameter required (non-empty string) — Figma Plugin API JS, `figma` and `H` in scope."
      );
    }
    if (file !== undefined && typeof file !== "string") {
      return fail("`file` parameter: string expected.");
    }

    let result;
    try {
      result = await rpc("exec", { code, file, agent: agentName(agent), ...(note != null ? { note: String(note) } : {}) });
    } catch (error) {
      return fail(String(error.message || error));
    }

    const where = result.file ? `[${result.file} › ${result.page}]` : "";
    const images = (result.images || []).map((image) => ({
      type: "image",
      data: image.data,
      mimeType: "image/png",
    }));

    if (result.error) {
      const lines = [`Error: ${result.error}`];
      if (result.at) lines.push(`  line ${result.at.line}:${result.at.col} → ${result.at.src}`);
      if (where) lines.push(where);
      if (result.at || result.images) {
        lines.push("Changes made before the error are kept — one Cmd+Z undoes the whole script.");
      }
      if (result.undo) lines.push(`(undo ${result.undo})`);
      return { content: [{ type: "text", text: lines.join("\n") }, ...images], isError: true };
    }

    let body = JSON.stringify(result.value ?? null);
    if (body.length > MAX_RESULT) {
      let path = null;
      try {
        path = keepResult(body);
      } catch {}
      body =
        body.slice(0, path ? RESULT_START : MAX_RESULT) +
        `\n… [cut: ${body.length} chars${path ? `, in full: ${path} (grep it)` : ""} — return only the fields you need]`;
    }
    const done = await finishNote(note, finish, { soft: true });
    const head = [where, result.undo ? `(undo ${result.undo})` : "", done].filter(Boolean).join(" ");
    return { content: [{ type: "text", text: head ? `${head}\n${body}` : body }, ...images] };
  }
);

server.registerTool(
  "angelo_status",
  {
    title: "Angelo status",
    description:
      "Angelo channel state: bridge, Figma plugin, file and current selection (ids, names, sizes). Call before angelo_read when unsure. fonts: lists the fonts installed here instead.",
    inputSchema: { fonts: z.any().optional().describe('part of a family name, e.g. "Waldenburg" ("" = all)') },
  },
  async ({ fonts }) => {
    if (typeof fonts === "string") {
      try {
        const list = (await rpc("fonts", { query: fonts })).fonts;
        return text(list.length ? list.map((f) => `${f.family}: ${f.styles.join(", ")}`).join("\n") : "(no matching fonts)");
      } catch (error) {
        return fail(String(error.message || error));
      }
    }
    const state = await ensureBridge();
    if (!state) return text(`bridge: not running on ${BASE}\nstart it with: npm run bridge`);
    const lines = [
      `bridge: ok (${BASE})${state.version ? ` · code ${state.version} · pid ${state.pid}` : " · old code (no version)"}${state.stale ? " · source changed, restarts as soon as it is idle" : ""}`,
      `plugin: ${state.plugin ? `connected since ${state.pluginSince}` : "disconnected"}`,
    ];
    if (state.links) lines.push(`extension: ${state.links.extension ? "panel open in the browser" : "no panel open"}`);
    if (client.outdated()) lines.push("mcp: this MCP server runs old code (source changed since it started) → /mcp reconnect angelo");
    lines.push(`channel: ${CHANNEL ? "on (notes arrive by themselves, never arm the watcher)" : "off"}`);
    const manifest = join(here, "..", "..", "plugin", "manifest.json");
    if (!state.plugin) lines.push(PLUGIN_HINT, ...(existsSync(manifest) ? [`manifest: ${manifest} (Plugins → Development → Import plugin from manifest…)`] : []));
    if (state.selection) {
      lines.push(`page: ${state.selection.page}`, `selection: ${state.selection.count} node(s)`);
      for (const node of state.selection.nodes ?? []) {
        lines.push(`  ${node.type} #${node.id} "${node.name}" ${node.width}x${node.height}`);
      }
    }
    return text(lines.join("\n"));
  }
);

server.registerTool(
  "angelo_read",
  {
    title: "Angelo read",
    description:
      "Read the Figma selection (or one or several nodes, or the page) as Angelo: manifest of what the scope references " +
      "(variables with alias targets, styles, components, fonts; any local label stays writable) + surface tree with numbered holes <chunk n>; angelo_expand opens a hole. Defaults " +
      "are omitted: no at: on auto-layout children, no autosize: when size: implies it, no text prop equal " +
      "to the bound style. A `# warn` section lists where the render differs from the declared props (invisible " +
      "opacity, clipped child, missing font, raw hex equal to a token, vector regions inside components) " +
      "each ending with `→ <fix op>`; its nodes are writable by angelo_apply without another read.",
    inputSchema: {
      target: z.union([z.string(), z.array(z.string())]).optional().describe('"selection" (default), "page", a node id like "1:234", or several: ["1:234", "1:240"]'),
      budget: z.number().optional().describe("token budget per chunk (default 4000)"),
      manifest: z.string().optional().describe('"full" lists every local variable and style (default "used")'),
      agent: AGENT_ARG,
    },
  },
  async ({ target, budget, manifest, agent }) => {
    const result = await rpc("read", { target: target ?? "selection", budget, manifest, agent: agentName(agent) });
    return text(result.angelo);
  }
);

server.registerTool(
  "angelo_expand",
  {
    title: "Angelo expand",
    description:
      "Open a hole of the last read: full detail (geometry, fills, strokes, effects, text) of the chunk's nodes. chunk: n, or id: one node.",
    inputSchema: {
      chunk: z.number().optional().describe("chunk number shown in the tree"),
      id: z.string().optional().describe('node id, e.g. "1:234"'),
      agent: AGENT_ARG,
    },
  },
  async ({ chunk, id, agent }) => {
    if (chunk === undefined && id === undefined) {
      throw new Error("give chunk: n or id: \"1:234\"");
    }
    const result = await rpc("expand", { ...(id === undefined ? { chunk } : { id }), agent: agentName(agent) });
    return text(result.angelo);
  }
);

server.registerTool(
  "angelo_apply",
  {
    title: "Angelo apply",
    description:
      "Batch of typed ops on nodes of the last read. Props use the read vocabulary: at:10,20 · wh:320x48 · " +
      "gap:16 · pad:24,16 · align:between,center · size:fill,hug · r:8 · fill:c.surface.default | #FFF | " +
      "p.gray-6 · stroke:1 inside #EBEBEB (0,0,1,0 = per side) · font:t.display-l | \"TWK Everett Regular 56\" · " +
      "text:\"…\" · fs:24|+2 family:\"X\" style:Bold (each run keeps its weight/size; seg:0-6 limits font, fs, family, style, lh, ls to that range) · lh (or auto) ls case deco talign rot op autosize hidden:on|off · regionfill:inherit (VEC, from a # warn line). gap/pad/r take a number or a " +
      "variable label (pad:s.gap-16 binds, pad:16 unbinds). Instances: ref:(cmp.button){size:l,state:hover} " +
      "switches component/variants (overrides survive), ov:{label=\"Send\", icon=on} sets instance props " +
      "(INSTANCE_SWAP takes a cmp.* label). Ops: {op:\"set\", id, props} · {op:\"insert\", parent, " +
      "type:FRAME|RECT|ELL|TEXT|LINE|STAR|POLY|INST, ref (cmp.* if INST), index?, name?, props?} · " +
      "{op:\"clone\", id, count?, parent?, index?, props?} (outside auto-layout, without at:, copies land beside the source) · {op:\"reorder\", parent, order:[ids]} · " +
      "{op:\"each\", match:{in?:ancestor id, type?:Angelo tag, ref?:cmp.*, name?:exact or glob \"Label*\"}, " +
      "props} (same props on every matching node of the read, closed chunks included; 500 max, one filter minimum). Everything is " +
      "checked before any write: an unread node, a node changed since the read or an invalid prop refuses the " +
      "whole batch; an op Figma refuses mid-batch rolls it back. One batch = one undo step; the reply is the real " +
      "diff (header counts nodes really changed, `unchanged` = already as asked). Not expressible (gradient, image, " +
      "vectors) → local_figma_use.",
    inputSchema: {
      ops: z.any().describe("ops list (see description), 200 max per batch"),
      sid: z.any().optional().describe("read number — refused if a later read replaced it"),
      file: z.any().optional().describe("expected figma.root.name — refused in any other file"),
      note: z.any().optional().describe("note id being worked on: the batch is recorded behind the note's Undo button"),
      finish: z.any().optional().describe("with note: reply text — on success the note is marked done (simple note = this one call)"),
      agent: AGENT_ARG,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async ({ ops, sid, file, note, agent, finish }) => {
    if (!Array.isArray(ops) || ops.length === 0) {
      return fail("`ops` parameter required: non-empty list of ops {op, …}.");
    }
    if (file !== undefined && typeof file !== "string") {
      return fail("`file` parameter: string expected.");
    }

    let result;
    try {
      result = await rpc("apply", { ops, sid, file, agent: agentName(agent), ...(note != null ? { note: String(note) } : {}) });
    } catch (error) {
      return fail(String(error.message || error));
    }

    const where = result.file ? `[${result.file} › ${result.page}]` : "";
    const done = await finishNote(note, finish, { soft: true });
    const head = [where, result.undo ? `(undo ${result.undo})` : "", done].filter(Boolean).join(" ");
    return text(head ? `${head}\n${result.angelo}` : result.angelo);
  }
);


// ---------- notes: the designer's requests from the plugin panel (bridge/src/notes.mjs) ----------

async function api(path, { method = "GET", body, timeout = 15000 } = {}) {
  const response = await bridgeFetch(path, method, body, timeout);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `bridge ${response.status}`);
  return payload;
}

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const readImages = (paths) =>
  (Array.isArray(paths) ? paths : []).map((p) => ({
    mime: MIME[String(p).split(".").pop().toLowerCase()] || "image/png",
    data: readFileSync(String(p)).toString("base64"),
  }));

// Reply + done in one go (the bridge picks the changed layers from the note's revert patch and
// takes the "after" picture). Soft = after a change call: a failure is a line, not an error.
async function finishNote(id, reply, { images, soft } = {}) {
  if (id == null || typeof reply !== "string" || !reply.trim()) return "";
  try {
    await api(`/notes/${id}/finish`, { method: "POST", body: { text: reply, images: readImages(images) } });
    return `#${id} done`;
  } catch (error) {
    if (!soft) throw error;
    return `#${id} not finished: ${error.message} (note_apply finish)`;
  }
}

const seen = new Map(); // note id → updatedAt already returned by a wait

const numbered = (items) => items.map(noteLine).join("\n");
const header = (n) => `angelo-notes/1 notes:${n}`;

function noteText(it) {
  const lines = [noteLine(it)];
  if (it.figmaUrl) lines.push(`figma: ${it.figmaUrl}`);
  lines.push(`note: ${it.note}`);
  for (const t of it.thread) {
    lines.push(`${t.from}${t.kind === "plan" ? " (plan)" : ""}: ${t.text}`);
    for (const im of t.images || []) lines.push(`  image: ${im.path}${im.link ? ` ${im.link}` : ""}${im.caption ? ` "${im.caption}"` : ""}`);
  }
  for (const a of it.attachments || []) lines.push(`attachment ${a.n}: ${a.name} ${a.path}`);
  if (it.mentions?.length) lines.push(`mentions: ${it.mentions.map((m) => `${m.kind} ${m.name}${m.id ? ` (${m.id})` : m.key ? ` (key ${m.key})` : ""}`).join(", ")}`);
  return lines.join("\n");
}

server.registerTool(
  "note_get",
  {
    title: "Angelo notes",
    description:
      "The designer's notes from the Angelo panel in Figma (handle them with the angelo-notes skill). No id: open notes (pending, working, question), one line each. id: that note in full (thread, targets, files, options). status: \"done\" or comma list instead of the open ones. comments: add the file's Figma comment threads. wait: seconds to hold for a new note or message when the watcher is not running (\"nothing yet\" → call again).",
    inputSchema: {
      id: z.any().optional(),
      status: z.any().optional(),
      comments: z.any().optional(),
      wait: z.any().optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ id, status, comments, wait }) => {
    try {
      if (id != null) {
        const it = await api(`/notes/${id}`);
        let out = noteText(it);
        if (comments) {
          if (!it.fileKey) throw new Error("the note has no file key: the designer pastes the file link once in the panel");
          const threads = await api(`/comments/${it.fileKey}?open=1`, { timeout: 20000 });
          out += `\ncomments:\n${JSON.stringify(threads, null, 1)}`;
        }
        return text(out);
      }
      if (wait != null) {
        const ms = Math.max(1, Math.min(Number(wait) || 45, 280)) * 1000;
        const items = await api("/notes/wait", { method: "POST", body: { timeout: ms, seen: Object.fromEntries(seen), ...(CHANNEL ? { receiver: RECEIVER } : {}) }, timeout: ms + 10000 });
        for (const it of items) seen.set(it.id, it.userAt || it.updatedAt);
        return text(items.length ? `${header(items.length)}\n${numbered(items)}` : "nothing yet: call note_get again");
      }
      const items = await api(`/notes?status=${encodeURIComponent(typeof status === "string" && status ? status : "pending,working,question")}`);
      return text(items.length ? `${header(items.length)}\n${numbered(items)}` : header(0));
    } catch (error) {
      return fail(String(error.message || error));
    }
  }
);

const CARDS = z.array(z.object({
  question: z.string(),
  header: z.string().optional(),
  multiSelect: z.boolean().optional(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
})).min(1).max(4);

// One op of a note_apply batch → one reply line.
const OPS = {
  async claim(id) {
    const r = await api(`/notes/${id}/claim`, { method: "POST", body: { session: claudeSession() } });
    return [`working → ${r.agent}`, r.readError ? `read failed: ${r.readError}` : r.read].filter(Boolean).join("\n");
  },
  async split(id, parts) {
    const r = await api(`/notes/${id}/split`, { method: "POST", body: { parts } });
    return r.helpers.length ? `${r.agent} + ${r.helpers.join(", ")}` : `no helper free, ${r.agent} does every part`;
  },
  async step(id, t) {
    await api(`/notes/${id}/progress`, { method: "POST", body: { text: t } });
    return "step shown";
  },
  async say(id, t, op) {
    await api(`/notes/${id}/messages`, { method: "POST", body: { from: "claude", text: t, images: readImages(op.images) } });
    return "said";
  },
  async rewrite(id, t) {
    await api(`/notes/${id}/messages`, { method: "POST", body: { from: "claude", text: t, replaceLast: true } });
    return "last reply replaced";
  },
  async plan(id, t) {
    await api(`/notes/${id}/messages`, { method: "POST", body: { from: "claude", text: t, status: "question", kind: "plan" } });
    return "plan shown, waiting for the designer";
  },
  async ask(id, a) {
    if (typeof a === "string") {
      await api(`/notes/${id}/messages`, { method: "POST", body: { from: "claude", text: a, status: "question" } });
      return "waiting for the designer";
    }
    const card = await api("/permissions", { method: "POST", body: { kind: "question", title: "Claude has a question", questions: a.questions, noteId: String(id) } });
    const ms = Math.max(1, Math.min(Number(a.wait) || 45, 280)) * 1000;
    const p = await api(`/permissions/${card.id}?wait=${ms}`, { timeout: ms + 5000 }).catch(() => null);
    if (p?.status === "answered") {
      return p.decision === "skip"
        ? "the designer skipped the questions: decide with the most sensible default and say which in the note"
        : `answers: ${JSON.stringify(p.answers)}`;
    }
    return "no answer yet: it is added to the note's thread when the designer answers (note_get)";
  },
  async finish(id, t, op) {
    return finishNote(id, t, { images: op.images });
  },
};

server.registerTool(
  "note_apply",
  {
    title: "Angelo note actions",
    description:
      "Act on a note, ops run in order, a failing op stops the batch. " +
      "{claim:true} starts it: reply = your agent name + the Angelo read of the note's first target (read it, then angelo_apply with note:id). " +
      "{split:n} reserve n helper agents for independent parts · {step:\"text\"} show progress · {say:\"text\",images?:[paths]} · {rewrite:\"text\"} replace your last reply · " +
      "{ask:\"text\"} open question, then stop · {ask:{questions:[1-4 choice questions {question,header?,multiSelect?,options:[{label,description?}]}],wait?:sec}} card, answers in the reply or later in the thread · " +
      "{plan:\"text\"} numbered plan with Approve/Change, then stop · {finish:\"text\",images?:[paths]} reply + done (very concise markdown).",
    inputSchema: { id: z.any(), ops: z.array(z.record(z.any())) },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async ({ id, ops }) => {
    if (id == null || !Array.isArray(ops) || !ops.length) return fail("`id` and a non-empty `ops` list required.");
    const out = [];
    for (const [i, op] of ops.entries()) {
      const name = Object.keys(OPS).find((k) => op?.[k] !== undefined);
      try {
        if (!name) throw new Error("unknown op (claim, split, step, say, rewrite, ask, plan, finish)");
        if (name === "ask" && typeof op.ask === "object" && !CARDS.safeParse(op.ask.questions).success) {
          throw new Error("ask: questions must be 1-4 {question, options:[{label}]}");
        }
        out.push(`#${id} ${name}: ${await OPS[name](id, op[name], op)}`);
      } catch (error) {
        out.push(`#${id} op ${i + 1}${name ? ` (${name})` : ""} failed: ${String(error.message || error)}`);
        return { content: [{ type: "text", text: out.join("\n") }], isError: true };
      }
    }
    return text(out.join("\n"));
  }
);

// Channel mode: once Claude Code is connected, the notes feed holds the bridge's wait for this
// session; each note goes in as one channel message. Outages and the rest only go to stderr (the
// MCP log), never into the conversation.
if (CHANNEL) {
  server.server.oninitialized = () => {
    startFeed({
      client,
      receiver: RECEIVER,
      onNote: (event) =>
        server.server
          .notification({ method: "notifications/claude/channel", params: { content: channelContent(event), meta: { note_id: event.id, agent: event.agent || "main" } } })
          .catch(() => {}),
      onStatus: (status) => process.stderr.write(`angelo channel: ${status}\n`),
    });
  };
}

await server.connect(new StdioServerTransport());

// Start the bridge with the session, not with the first call: the panel in Figma finds it
// on its next reconnection attempt (up to 5 s apart) and is connected by the time a tool runs.
ensureBridge().catch(() => {});
