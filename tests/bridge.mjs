// Bridge and notes under bad timing: a socket that drops, a plugin that never answers, a session
// that dies, a note deleted while a call is in flight. Each group runs its own bridge on its own
// port and data folder, all groups at once; verify.mjs (fixed ports 3077-3080) is untouched.
//
//   node tests/bridge.mjs

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { WebSocket } from "ws";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==";
const CARD = { id: "1:2", name: "Card", type: "FRAME" };

const results = [];
const check = (name, pass, detail = "") => {
  results.push(pass);
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (test, ms) => {
  for (const end = Date.now() + ms; ; await wait(40)) {
    const value = await test();
    if (value || Date.now() > end) return value || null;
  }
};

const children = new Set();
const folders = [];
process.on("exit", () => {
  for (const c of children) c.kill();
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

async function bridge(port, env = {}) {
  const data = mkdtempSync(join(tmpdir(), "angelo-bridge-"));
  folders.push(data);
  const log = join(data, "bridge.log");
  const full = { ...process.env, ANGELO_PORT: String(port), ANGELO_DATA: data, ANGELO_LOG: log, ANGELO_NO_RESTART: "1", ANGELO_SESSION: "", ...env };
  const child = spawn(process.execPath, [join(ROOT, "bridge/src/server.mjs")], { env: full, stdio: "ignore" });
  children.add(child);
  const base = `http://127.0.0.1:${port}`;
  const get = (path, options) => fetch(base + path, options).then((r) => r.json());
  const post = (path, body, options = {}) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body), ...options })
      .then(async (r) => ({ status: r.status, body: await r.json() }));
  const exec = (code) => post("/rpc", { method: "exec", params: { code } });
  if (!(await until(() => get("/health").catch(() => null), 5000))) throw new Error(`no bridge on ${port}`);
  return { data, env: full, get, post, exec, logged: () => readFileSync(log, "utf8"), ws: `ws://127.0.0.1:${port}/plugin` };
}

// a fake panel: `answer(frame)` gives the result, a promise of it, or undefined for no answer
async function panel(url, { instance, answer = () => ({}) } = {}) {
  const ws = new WebSocket(url);
  const p = { ws, calls: [], frames: [], closed: null, held: false };
  ws.on("message", async (raw) => {
    const frame = JSON.parse(raw);
    p.frames.push(frame);
    if (frame.type === "hello") p.held = true;
    if (frame.type !== "request") return;
    p.calls.push(frame);
    const result = await answer(frame);
    if (result !== undefined && ws.readyState === 1) ws.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result }));
  });
  ws.on("close", (code) => (p.closed = code));
  ws.on("error", () => {});
  await new Promise((r) => ws.on("open", r).on("error", r));
  if (instance) ws.send(JSON.stringify({ type: "hello", role: "plugin", version: "dev", instance }));
  p.execs = (code) => p.calls.filter((f) => f.method === "exec" && f.params.code === code).length;
  return p;
}

const figma = (frame) => {
  if (frame.method === "read") return { sid: 1, angelo: "# tree\nFRAME#1:2", nodes: 1, chunks: [], full: true };
  if (frame.method === "export") return { data: PNG };
  return { file: "Demo", page: "Home", value: "ran", images: [] };
};

// ── a session that dies while its note is in Working
async function orphans() {
  const b = await bridge(3085, { ANGELO_ORPHAN_MS: "1500" });
  await panel(b.ws, { instance: "A", answer: figma });
  const note = async (text) => (await b.post("/notes", { note: text, nodes: [CARD] })).body.id;
  const claim = (id) => b.post(`/notes/${id}/claim`, { receiver: "gone" });
  const status = async (id) => (await b.get(`/notes/${id}`)).status;

  const pictured = await note("pictured");
  const written = await note("written to");
  const stepped = await note("stepped");
  for (const id of [pictured, written, stepped]) await claim(id);
  await b.post(`/notes/${written}/messages`, { from: "user", text: "and also this" });
  await b.post(`/notes/${stepped}/progress`, { text: "on it" });
  const before = await until(async () => (await b.get(`/notes/${pictured}`)).hasBefore, 2000);
  const back = await until(async () => (await status(pictured)) === "pending", 5000);
  check("orphan: a note whose before picture arrived still returns to Pending", before && back, `picture ${Boolean(before)}, ${await status(pictured)}`);
  check("orphan: a note the designer wrote to meanwhile returns to Pending", await until(async () => (await status(written)) === "pending", 1500), await status(written));
  check("orphan: a note its session worked on is never handed back", (await status(stepped)) === "working", await status(stepped));
}

// ── a note deleted while its claim or its undo waits for Figma
async function deleted() {
  const b = await bridge(3086);
  await panel(b.ws, {
    instance: "A",
    answer: async (frame) => {
      if (frame.method === "read" || frame.method === "patch") await wait(500);
      if (frame.method === "apply") return { sid: 1, applied: 1, angelo: "", revert: { set: [{ id: "1:2", props: { opacity: 1 } }] } };
      return figma(frame);
    },
  });
  const file = (id) => join(b.data, "notes", `${id}.json`);
  const make = async () => (await b.post("/notes", { note: "x", nodes: [CARD] })).body.id;

  const a = await make();
  const existed = existsSync(file(a));
  const claiming = b.post(`/notes/${a}/claim`, { receiver: "r" });
  await wait(150);
  await fetch(`http://127.0.0.1:3086/notes/${a}`, { method: "DELETE" });
  const claimed = await claiming;
  check("deleted during its claim: 404, the note stays deleted", existed && claimed.status === 404 && !existsSync(file(a)), `${claimed.status}, file ${existsSync(file(a))}`);

  const c = await make();
  await b.post("/rpc", { method: "apply", params: { note: c, ops: [{ id: "1:2" }] } });
  const undoing = b.post(`/notes/${c}/undo`, {});
  await wait(150);
  await fetch(`http://127.0.0.1:3086/notes/${c}`, { method: "DELETE" });
  const undone = await undoing;
  check("deleted during its Undo: the change is reverted, the note stays deleted", undone.status === 200 && !existsSync(file(c)), `${undone.status}, file ${existsSync(file(c))}`);

  // a card whose asker died must not stay on the designer's screen
  const ask = async (body) => {
    const card = (await b.post("/permissions", body)).body;
    const stop = new AbortController();
    const held = b.get(`/permissions/${card.id}?wait=5000`, { signal: stop.signal }).catch(() => null);
    await wait(150);
    stop.abort();
    await held;
    return card.id;
  };
  const permission = await ask({ kind: "permission", title: "Bash" });
  const question = await ask({ kind: "question", noteId: "1", questions: [{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }] });
  await wait(200);
  const open = (await b.get("/permissions?status=pending")).map((p) => p.id);
  check("a permission card goes away with its asker, a note's question stays", !open.includes(permission) && open.includes(question), `open: ${open.join() || "none"}`);

  // note_get {wait}: the designer's message is new once, Claude's own steps never are
  const t = new StdioClientTransport({ command: process.execPath, args: [join(ROOT, "bridge/src/mcp.mjs")], env: b.env, stderr: "ignore" });
  const mcp = new Client({ name: "bridge-check", version: "1" }, { capabilities: {} });
  await mcp.connect(t);
  const d = await make();
  await b.post(`/notes/${d}/claim`, {});
  await b.post(`/notes/${d}/messages`, { from: "user", text: "one more thing" });
  await b.post(`/notes/${d}/progress`, { text: "step" });
  const next = async () => (await mcp.callTool({ name: "note_get", arguments: { wait: 1 } })).content[0].text;
  const first = await next();
  const second = await next();
  check("note_get wait: a message already given is not given again after a step", first.includes("one more thing") && second.startsWith("nothing yet"), second.split("\n")[0]);
  await mcp.close();
}

// ── the feed and the agent picker, in this process
async function feedAndAgents() {
  const data = mkdtempSync(join(tmpdir(), "angelo-feed-"));
  folders.push(data);
  process.env.ANGELO_DATA = data;
  const { startFeed } = await import("../bridge/src/feed.mjs");
  const { createNotes } = await import("../bridge/src/notes.mjs");
  const given = [];
  let waits = 0;
  const client = {
    hello: async () => {},
    ensure: async () => {},
    call: async (path) => {
      if (path === "/notes/wait") return waits++ ? new Promise((r) => setTimeout(r, 300, [])) : [{ id: "7", status: "pending", thread: [], nodes: [], note: "x" }];
      if (path.endsWith("/claim")) throw Object.assign(new Error("not found"), { status: 404 });
      return {};
    },
  };
  const feed = startFeed({ client, onNote: (n) => given.push(n), receiver: "t" });
  await until(() => waits > 1, 2000);
  feed.stop();
  const seen = existsSync(join(data, "watch-seen.json")) ? JSON.parse(readFileSync(join(data, "watch-seen.json"), "utf8")) : {};
  check("feed: a note deleted before its claim is not given to Claude", given.length === 0 && !seen["7"], `${given.length} given`);

  const own = createNotes({ send: () => {}, call: async () => ({ data: PNG }), panelOpen: () => false });
  own.job({ title: "Correction", node: CARD });
  const route = (path, body) => {
    let out;
    const request = { method: "POST", headers: {}, on() {}, off() {} };
    return own.http(request, new URL(`http://x${path}`), (status, b) => (out = { status, body: b }), async () => body, (rid, run) => run(null)).then(() => out);
  };
  const lone = (await route("/notes", { note: "lone" })).body;
  const got = (await route(`/notes/${lone.id}/claim`, {})).body;
  check("a lone note goes to main while a bridge job runs", got.agent === "main", got.agent);
}

// ── calls and the plugin's socket
async function calls() {
  const b = await bridge(3087, { ANGELO_EXEC_TIMEOUT: "400", ANGELO_LATE_HOLD: "400" });
  const early = b.exec("early");
  await wait(200);
  const first = await panel(b.ws, { instance: "A", answer: (f) => (f.params.code === "early" ? wait(150).then(() => figma(f)) : figma(f)) });
  const e = await early;
  check("a call waiting for the plugin gets its answer from the panel that just connected", e.status === 200 && first.execs("early") === 1, `${e.status} ${e.body.error ?? ""}`);

  first.ws.close();
  await until(async () => !(await b.get("/health")).plugin, 1000);
  const between = b.exec("between");
  await wait(100);
  let release;
  const second = await panel(b.ws, {
    instance: "B",
    answer: (f) => (f.params.code === "hang" ? new Promise((r) => (release = () => r(figma(f)))) : wait(f.params.code === "between" ? 150 : 0).then(() => figma(f))),
  });
  const w = await between;
  check("same after a reload (new panel)", w.status === 200 && second.execs("between") === 1, `${w.status} ${w.body.error ?? ""}`);

  const hung = await b.exec("hang");
  const t0 = Date.now();
  const after = await b.exec("after-hang");
  check("a plugin that never answered gets no further call", hung.status === 502 && after.status === 503 && /nothing ran/.test(after.body.error) && second.execs("after-hang") === 0, `${after.status} ${after.body.error ?? "ran"} after ${Date.now() - t0} ms`);
  release();
  await wait(100);
  check("its late answer opens the line again", (await b.exec("again")).status === 200);
  await b.exec("hang");
  await b.exec("blocked");
  second.ws.close();
  const third = await panel(b.ws, { instance: "C", answer: figma });
  check("so does a reloaded panel", (await b.exec("fresh")).status === 200 && third.execs("fresh") === 1);

  for (const body of ["null", "0", "false", '""', "[]"]) {
    const r = await b.post("/rpc", body, { signal: AbortSignal.timeout(1000) }).catch((error) => ({ status: error.name }));
    check(`JSON body ${body} refused 400`, r.status === 400, String(r.status));
  }
}

// ── two Figma windows, one slot
async function windows() {
  const b = await bridge(3088);
  const fresh = await panel(`${b.ws}?waiting=1`, { instance: "B" });
  await wait(100);
  check("a waiting window leaves a restarted bridge to the one that held it", fresh.closed === 1013 && !fresh.held, `close ${fresh.closed}`);

  const holder = await panel(b.ws, { instance: "A" });
  for (let i = 0; i < 4; i++) {
    const knock = await panel(`${b.ws}?waiting=1`, { instance: "B" });
    await until(() => knock.closed, 1000);
  }
  const lines = b.logged().split("\n").filter((l) => /plugin already connected/.test(l)).length;
  check("repeated refusals are logged once", lines === 1, `${lines} lines for 4 refusals`);
  check("the holder is told someone waits", holder.frames.some((f) => f.type === "waiting"));

  holder.ws.terminate();
  await until(async () => !(await b.get("/health")).plugin, 1000);
  const during = await panel(`${b.ws}?waiting=1`, { instance: "B" });
  await wait(100);
  const back = await panel(b.ws, { instance: "A" });
  await wait(100);
  check("a socket blip does not give the slot to the waiting window", during.closed === 1013 && back.held && back.closed === null, `waiting ${during.closed}, holder ${back.closed}`);

  back.ws.close(4000, "released");
  await until(async () => !(await b.get("/health")).plugin, 1000);
  const given = await panel(`${b.ws}?waiting=1`, { instance: "B" });
  await wait(100);
  check("a released slot goes to the waiting window at once", given.held && given.closed === null, `close ${given.closed}`);
  given.ws.close();
  await until(async () => !(await b.get("/health")).plugin, 1000);
  const taken = await until(async () => {
    const p = await panel(`${b.ws}?waiting=1`, { instance: "C" });
    await wait(300);
    return p.held && p.closed === null;
  }, 10000);
  check("a holder gone for good frees the slot for the waiting window", taken === true);
}

const groups = { orphans, deleted, feedAndAgents, calls, windows };
await Promise.all(
  Object.entries(groups).map(([name, run]) => run().catch((error) => check(`${name} ran to its end`, false, error.stack)))
);
console.log(`\n${results.filter(Boolean).length}/${results.length} OK`);
process.exit(results.every(Boolean) ? 0 : 1);
