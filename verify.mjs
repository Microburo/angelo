// Checks the three socket barriers and the response shapes against the real
// bridge + MCP, with a fake plugin standing in for Figma. Needs no Figma.
//
//   node verify.mjs
//
// Ported from figma-local-mcp/verify.mjs and extended to the angelo_* tools.
// The bridge is started here as a controlled child so nothing is left behind;
// the MCP finds it already listening and does not spawn its own.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { WebSocket } from "ws";
import { spawn } from "node:child_process";
import { execSync } from "node:child_process";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = "3077";
const wsUrl = `ws://127.0.0.1:${PORT}/plugin`;
const DATA = mkdtempSync(join(tmpdir(), "angelo-notes-"));
// its own log, a short heartbeat (a mute plugin is let go within the run), and one extra watched
// file: changing it stands for a change of the bridge's source
const LOG = join(DATA, "bridge.log");
const EXTRA = join(DATA, "version-extra.txt");
writeFileSync(EXTRA, "1");
const env = { ...process.env, ANGELO_PORT: PORT, ANGELO_DATA: DATA, ANGELO_LOG: LOG, ANGELO_VERSION_EXTRA: EXTRA, ANGELO_HEARTBEAT: "400", ANGELO_EXEC_TIMEOUT: "1500", ANGELO_SESSION: "verify-mcp" };

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── bridge under our control
const bridge = spawn(process.execPath, [join(here, "bridge/src/server.mjs")], {
  env,
  stdio: ["ignore", "ignore", "pipe"],
});
bridge.stderr.on("data", (d) => process.stdout.write("  [bridge] " + d));

// this very child must be the one listening: a bridge left on the port (old code) would answer
// every check in its place while this one exits quietly
const listening = await new Promise((res) => {
  bridge.stderr.on("data", (d) => /bridge on /.test(d) && res(true));
  bridge.on("exit", () => res(false));
  setTimeout(() => res(false), 3000);
});
if (!listening) {
  console.log(`FAIL  bridge unreachable on 127.0.0.1:${PORT} — port already taken? (lsof -ti :${PORT})`);
  bridge.kill();
  process.exit(1);
}

// bridges started detached during the run (a successor, a replaced legacy bridge): ended by pid
const strays = new Set();
const stop = () => {
  try {
    bridge.kill();
  } catch {}
  for (const pid of strays) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
};
process.on("exit", stop);

// ── MCP in front of it
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(here, "bridge/src/mcp.mjs")],
  env,
  stderr: "pipe",
});
const client = new Client({ name: "verify", version: "1" }, { capabilities: {} });
await client.connect(transport);
transport.stderr?.on("data", (d) => process.stdout.write("  [mcp] " + d));
await wait(200);

// ── 1. bound to 127.0.0.1 only, not reachable from the LAN
const listen = execSync(`lsof -nP -iTCP:${PORT} -sTCP:LISTEN || true`).toString();
check(
  "1. bind 127.0.0.1 only",
  listen.includes("127.0.0.1:" + PORT) && !listen.includes(`*:${PORT}`),
  listen.trim().split("\n").pop()?.trim().slice(-30)
);

const lanIp = execSync("ipconfig getifaddr en0 2>/dev/null || true").toString().trim();
if (lanIp) {
  const lanRefused = await new Promise((res) => {
    const c = new WebSocket(`ws://${lanIp}:${PORT}/plugin`);
    c.on("open", () => res(false));
    c.on("error", () => res(true));
    setTimeout(() => res(true), 1500);
  });
  check("1b. LAN connection refused", lanRefused, `via ${lanIp}`);
}

// ── 2. a web Origin is a third party, never the sandboxed plugin iframe
const originRefused = await new Promise((res) => {
  const c = new WebSocket(wsUrl, { origin: "https://evil.example" });
  c.on("open", () => res(false));
  c.on("error", (e) => res(e.message.includes("403")));
  setTimeout(() => res(false), 1500);
});
check("2. web Origin (evil.example) refused 403", originRefused);

// ── HTTP: a web page may POST to 127.0.0.1 (no preflight for text/plain): /rpc refuses any
// Origin, /capture answers the extension's pinned Origin only
const httpStatus = (path, origin, body) =>
  fetch(`http://127.0.0.1:${PORT}${path}`, { method: "POST", headers: origin ? { origin, "content-type": "text/plain" } : {}, body })
    .then((r) => r.status)
    .catch(() => 0);
check("2b. /rpc with a web Origin refused 403", (await httpStatus("/rpc", "https://evil.example", '{"method":"exec"}')) === 403);
check("2c. /capture with a web Origin refused 403", (await httpStatus("/capture", "https://evil.example", "{}")) === 403);
const ext = await (async () => {
  const { createHash } = await import("node:crypto");
  const { readFileSync } = await import("node:fs");
  const { key } = JSON.parse(readFileSync(join(here, "extension/manifest.json"), "utf8"));
  const hex = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
  return "chrome-extension://" + [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
})();
check("2d. /capture from the extension Origin past the barrier (invalid capture → 409)", (await httpStatus("/capture", ext, '{"url":"https://a.b","capture":{}}')) === 409);

// ── fake plugin: no Origin, like the sandboxed iframe. Answers the Angelo frames.
const FILE = "Demo - site";
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==";

const execs = [];
const execAgents = [];
// section 17: when the late exec answered, when the call queued behind it reached the plugin,
// and the hook that plays a socket drop in the middle of a call
let lateAnsweredAt = 0;
let afterLateAt = 0;
let onDrop = null;
let inFlight = 0;
let maxInFlight = 0;
function attach(socket) {
  socket.on("message", (data) => {
    const frame = JSON.parse(data);
    if (frame.type !== "request") return;
    const reply = (result) =>
      socket.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result }));
    const ctx = { file: FILE, page: "Home" };
    const params = frame.params || {};

    if (frame.method === "exec") {
      const { code, file } = params;
      execs.push(code);
      execAgents.push(params.agent ?? null);
      if (code === "after-late") afterLateAt = Date.now();
      // "late": answers past the bridge's exec timeout (1.5 s here)
      if (code === "late") {
        return setTimeout(() => {
          lateAnsweredAt = Date.now();
          reply({ ...ctx, value: "late", images: [] });
        }, 2500);
      }
      if (code === "drop-answer" && onDrop) return onDrop(frame);
      // "slow": stays in the plugin 250 ms, to see whether two calls ever overlap
      if (code === "slow") {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return setTimeout(() => {
          inFlight--;
          reply({ ...ctx, value: params.agent ?? null, images: [] });
        }, 250);
      }
      if (file && file !== FILE) {
        return reply({
          ...ctx,
          images: [],
          error: `plugin connected to "${FILE}", expected "${file}"`,
        });
      }
      if (code === "boom") {
        return reply({
          ...ctx,
          images: [],
          error: "x is not defined",
          at: { line: 2, col: 5, src: "x.name = 1" },
        });
      }
      if (code === "shot") {
        return reply({
          ...ctx,
          value: "[image 1: Card]",
          images: [{ label: "Card", data: PNG_1PX }],
        });
      }
      return reply({ ...ctx, value: { ok: code, file: file ?? null }, images: [] });
    }

    if (frame.method === "apply") {
      const ops = params.ops || [];
      // Stands in for the plugin's first pass: an op on a node the read never
      // emitted is refused whole, so nothing is written.
      if (ops.some((op) => op.id === "9:99")) {
        return socket.send(
          JSON.stringify({
            type: "response",
            id: frame.id,
            ok: false,
            error:
              "no change applied — 1 problem(s):\n" +
              "  ops[0]: #9:99 never read in read 1 — run angelo_read or angelo_expand",
          })
        );
      }
      return reply({
        ...ctx,
        sid: 1,
        applied: ops.length,
        angelo: `# applied ${ops.length} ops · 1 nodes\nFRAME#1:2 "Card" at:0,0 wh:320x200 col gap:16`,
        ...(params.revert ? { revert: { set: [{ id: "1:2", props: { opacity: 1 } }], remove: [] } } : {}),
      });
    }

    if (frame.method === "read") {
      return reply({
        sid: 1,
        angelo: `angelo/1 units:px file:"${FILE}" page:"Home" scope:${
          params.target ?? "selection"
        } nodes:2 detail:full\n\n# tree\nFRAME#1:2 "Card" 320x200 col`,
        nodes: 2,
        chunks: [],
        full: true,
      });
    }

    if (frame.method === "export") return reply({ ...ctx, data: PNG_1PX });
    if (frame.method === "fonts") return reply({ ...ctx, fonts: [{ family: "Inter", styles: ["Regular", "Bold"] }] });

    reply({ ...ctx, method: frame.method });
  });
}

const plugin = new WebSocket(wsUrl);
await new Promise((r) => plugin.on("open", r));
attach(plugin);
await wait(100);
check("3. plugin without Origin accepted", plugin.readyState === 1);

// ── 4. local_figma_use: nominal, header, image, error location, file guard
const callExec = (args) => client.callTool({ name: "local_figma_use", arguments: args });

const ok = await callExec({ code: "return 42" });
check(
  "4. nominal exec",
  !ok.isError && ok.content[0].text.includes("return 42"),
  ok.content[0].text.slice(0, 40)
);
check(
  "4b. [file › page] header",
  ok.content[0].text.startsWith(`[${FILE} › Home]\n`),
  ok.content[0].text.split("\n")[0]
);

const shot = await callExec({ code: "shot" });
const img = shot.content.find((c) => c.type === "image");
check(
  "4c. image returned as MCP content",
  !shot.isError && img?.mimeType === "image/png" && img.data === PNG_1PX
);

const boom = await callExec({ code: "boom" });
const bt = boom.content[0].text;
check(
  "4d. error carries line + source + context",
  boom.isError && bt.includes("line 2:5 → x.name = 1") && bt.includes(`[${FILE} › Home]`),
  bt.split("\n")[1]
);

const good = await callExec({ code: "lock", file: FILE });
check("4e. `file` forwarded to the plugin", !good.isError && good.content[0].text.includes(`"file":"${FILE}"`));
const wrong = await callExec({ code: "lock", file: "Other - file" });
check(
  "4f. wrong file → isError",
  wrong.isError && wrong.content[0].text.includes('expected "Other - file"')
);
const badType = await callExec({ code: "x", file: 3 });
check("4g. non-string `file` → isError", badType.isError === true);
const long = (await callExec({ code: `return "${"x".repeat(30_000)}"` })).content[0].text;
const kept = /in full: (\S+)/.exec(long)?.[1];
check(
  "4h. an oversized reply is a short start plus the path of the whole",
  long.length < 6000 && existsSync(kept || "") && JSON.parse(readFileSync(kept, "utf8")).ok.length > 30_000,
  `${long.length} chars`
);

// ── 5. the plugin slot cannot be stolen
const hijack = await new Promise((res) => {
  const a = new WebSocket(wsUrl);
  a.on("open", () => a.on("close", (code) => res(code === 1013)));
  a.on("error", () => res(true));
  setTimeout(() => res(false), 1500);
});
check("5. second connection (slot theft) refused 1013", hijack);
const stillOk = await callExec({ code: "after hijack" });
check(
  "5b. legitimate plugin still served",
  !stillOk.isError && stillOk.content[0].text.includes("after hijack")
);

// ── 6. a malformed frame must not take the bridge down
plugin.send("not-json{{{");
await wait(400);
const alive = await callExec({ code: "still alive" });
check("6. malformed JSON: process survives", !alive.isError && alive.content[0].text.includes("still alive"));

// a bad request ends in an answer, never in the bridge's death (an unhandled rejection kills it)
const rawHttp = (text, abortAfter) =>
  new Promise((res) => {
    const s = connect(Number(PORT), "127.0.0.1", () => {
      s.write(text);
      if (abortAfter) setTimeout(() => s.destroy(), abortAfter);
    });
    s.on("close", res);
    s.on("error", res);
    setTimeout(() => s.destroy(), 800);
  });
const bridgeUp = async () => {
  await wait(150);
  return fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok).catch(() => false);
};
await httpStatus("/stage", ext, '{"url":"https://x.example/100%","width":1440}');
check("6b. URL with a lone % at /stage: process survives", await bridgeUp());
const staged = execs.find((c) => c.includes("c.hold();"));
check("6b'. /stage leaves an existing frame as it is", !!staged && !staged.includes("k.remove()") && !staged.includes("prev.resize"));
await rawHttp("GET // HTTP/1.1\r\nHost: x\r\n\r\n");
check("6c. unparsable request path: process survives", await bridgeUp());
await rawHttp("GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
check("6d. unparsable upgrade path: process survives", await bridgeUp());
await rawHttp(`POST /capture HTTP/1.1\r\nHost: x\r\nOrigin: ${ext}\r\nContent-Length: 100000\r\n\r\n{"url":`, 100);
check("6e. upload aborted by the client: process survives", await bridgeUp());

// ── 7. input validation (loose schema on purpose → readable isError)
const noArg = await callExec({});
check("7. missing `code` → isError", noArg.isError === true, noArg.content[0].text.slice(0, 50));
const blank = await callExec({ code: "   " });
check("7b. blank `code` → isError", blank.isError === true);

// ── 8. annotations say the tool is destructive
const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
check(
  "8. five angelo tools + 2 note tools exposed",
  names.join(",") === "angelo_apply,angelo_expand,angelo_read,angelo_status,local_figma_use,note_apply,note_get",
  names.join(",")
);
const noteSize = JSON.stringify(tools.filter((t) => t.name.startsWith("note_"))).length;
check("8a. the note tools stay within 3,860 chars of tools/list", noteSize <= 3860, `${noteSize} chars`);
check(
  "8c. focus is gone from the change tools, finish stays",
  ["angelo_apply", "local_figma_use"].every((n) => {
    const props = tools.find((t) => t.name === n)?.inputSchema?.properties || {};
    return !("focus" in props) && "finish" in props && "note" in props;
  })
);
const a = tools.find((t) => t.name === "local_figma_use")?.annotations;
check(
  "8b. annotations exposed",
  a && a.destructiveHint === true && a.readOnlyHint === false && a.openWorldHint === true,
  JSON.stringify(a)
);

// ── 9. the angelo_* family shares the same channel
const read = await client.callTool({ name: "angelo_read", arguments: {} });
check(
  "9. angelo_read over the same plugin",
  !read.isError && read.content[0].text.startsWith("angelo/1 "),
  read.content[0].text.split("\n")[0]?.slice(0, 48)
);
const status = await client.callTool({ name: "angelo_status", arguments: {} });
check(
  "9b. angelo_status reports the plugin connected",
  !status.isError && status.content[0].text.includes("plugin: connected"),
  status.content[0].text.split("\n")[1]
);

const callApply = (args) => client.callTool({ name: "angelo_apply", arguments: args });

const applied = await callApply({ ops: [{ op: "set", id: "1:2", props: { gap: "16" } }] });
check(
  "9c. angelo_apply returns the real diff",
  !applied.isError && applied.content[0].text.includes("# applied 1 ops"),
  applied.content[0].text.split("\n")[1]?.slice(0, 48)
);
check(
  "9d. apply diff carries the [file › page] header",
  applied.content[0].text.startsWith(`[${FILE} › Home]\n`),
  applied.content[0].text.split("\n")[0]
);
const noOps = await callApply({});
check("9e. missing `ops` → isError", noOps.isError === true, noOps.content[0].text.slice(0, 48));
const emptyOps = await callApply({ ops: [] });
check("9f. empty `ops` → isError", emptyOps.isError === true);
const unread = await callApply({ ops: [{ op: "set", id: "9:99", props: { gap: "16" } }] });
check(
  "9g. op on an unread node → readable refusal, nothing written",
  unread.isError === true && /never read in read/.test(unread.content[0].text),
  unread.content[0].text.split("\n")[0]?.slice(0, 48)
);

// ── 10. a stale close must not kill the live client, and errors stay isError
plugin.close();
await wait(300);
let shape = "throw McpError";
const disc = await callExec({ code: "x" }).catch((e) => {
  shape = "McpError: " + e.message;
  return null;
});
if (disc) shape = disc.isError ? "isError" : "neither error nor isError";
check("10. plugin disconnected → isError (not a protocol error)", shape === "isError", shape);
check("10b. actionable message", disc?.content[0].text.includes("Figma Desktop"), disc?.content[0].text);

// ── 11. the plugin can come back after a clean disconnect
let plugin2 = new WebSocket(wsUrl);
const reconnected = await new Promise((res) => {
  plugin2.on("open", () => res(true));
  plugin2.on("error", () => res(false));
  setTimeout(() => res(false), 1500);
});
check("11. plugin reconnection accepted", reconnected);
if (reconnected) {
  attach(plugin2);
  const back = await callExec({ code: "back" });
  check("11b. served again after reconnection", !back.isError && back.content[0].text.includes("back"));
}

// ── 15. notes: HTTP refuses any Origin, the panel follows over the plugin socket
if (reconnected) {
  const B = `http://127.0.0.1:${PORT}`;
  const post = (path, body) =>
    fetch(B + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const frames = [];
  plugin2.on("message", (d) => {
    const f = JSON.parse(d);
    if (f.type !== "request") frames.push(f);
  });
  const lastNotes = () => frames.filter((f) => f.type === "notes").at(-1);
  check("15a. /notes with a web Origin refused 403", (await httpStatus("/notes", "https://evil.example", '{"note":"x"}')) === 403);
  check("15a'. /permissions with a web Origin refused 403", (await httpStatus("/permissions", "https://evil.example", "{}")) === 403);
  const created = await post("/notes", { note: "Make it blue", nodes: [{ id: "1:2", name: "Card", type: "FRAME" }], fileKey: "k1" });
  await wait(150);
  check("15b. created note pushed to the panel", lastNotes()?.items.some((i) => i.id === created.id && i.note === "Make it blue"));
  const waited = await client.callTool({ name: "note_get", arguments: { wait: 2 } });
  check("15c. note_get wait returns the waiting note", waited.content[0].text.includes(`#${created.id}`), waited.content[0].text.split("\n")[0]);
  plugin2.send(JSON.stringify({ type: "note-reply", id: created.id, text: "and bigger" }));
  await wait(150);
  const replied = lastNotes()?.items.find((i) => i.id === created.id);
  check("15d. panel reply stored as unread user message", replied?.unread === true && replied.thread.at(-1)?.text === "and bigger");
  const applied = await client.callTool({ name: "angelo_apply", arguments: { ops: [{ op: "set", id: "1:2", props: "op:0.5" }], note: created.id } });
  await wait(150);
  check(
    "15e. apply with a note keeps its revert on the note, not in the reply",
    !applied.isError && applied.content[0].text.includes("undo") && !applied.content[0].text.includes("revert") &&
      lastNotes()?.items.find((i) => i.id === created.id)?.hasPatch === true,
    applied.content[0].text.split("\n")[0]
  );
  // a note that is not there: the change is in the file, and the reply must say its Undo was not kept
  const rpc = (method, params) =>
    fetch(`http://127.0.0.1:${PORT}/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method, params }) })
      .then((r) => r.json())
      .catch(() => ({}));
  const orphan = await rpc("apply", { ops: [{ op: "set", id: "1:2", props: "op:0.5" }], note: 987654 });
  check(
    "15e2. apply on a missing note says the Undo was not kept",
    /not kept: note #987654 not found/.test(orphan.result?.undo || "") && orphan.result?.revert === undefined,
    JSON.stringify(orphan.result?.undo)
  );
  const own = await rpc("apply", { ops: [{ op: "set", id: "1:2", props: "op:0.5" }], revert: true });
  check(
    "15e3. revert:true without a note hands the patch back to the caller",
    Array.isArray(own.result?.revert?.set) && own.result.undo === undefined,
    JSON.stringify(own.result?.revert)
  );
  const plain = await rpc("apply", { ops: [{ op: "set", id: "1:2", props: "op:0.5" }] });
  check("15e4. no note, no revert asked: neither field in the reply", Boolean(plain.result) && plain.result.revert === undefined && plain.result.undo === undefined);
  // an oversized body is refused and the kept-alive connection still serves the next calls
  const big = await fetch(`${B}/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "exec", params: { code: "x".repeat(1_100_000) } }) });
  const bigBody = await big.json().catch(() => ({}));
  const afterBig = [];
  for (let i = 0; i < 3; i++) {
    afterBig.push(await fetch(`${B}/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json", signal: AbortSignal.timeout(3000) }).then((r) => r.status, (e) => String(e.cause?.code || e.message)));
  }
  check("15e5. body over 1 MB: 413 with the way out, next calls on the connection answer", big.status === 413 && /split/.test(bigBody.error || "") && afterBig.every((x) => x === 400), `${big.status} ${bigBody.error} · ${afterBig.join()}`);
  const perm = await post("/permissions", { kind: "plan", plan: "1. Blue", noteId: created.id });
  await wait(100);
  check("15f. pending plan pushed to the panel", lastNotes()?.perms.some((p) => p.id === perm.id));
  setTimeout(() => plugin2.send(JSON.stringify({ type: "perm-answer", id: perm.id, decision: "approve" })), 200);
  const answered = await fetch(`${B}/permissions/${perm.id}?wait=3000`).then((r) => r.json());
  check("15g. panel answer releases the held wait", answered.status === "answered" && answered.decision === "approve");

  // Claude Code hooks: prompts go to the panel only for the session that claimed the note in Working, else the terminal asks
  const runHook = (file, input, port = PORT, session = "s1") =>
    new Promise((res) => {
      const t0 = Date.now();
      const h = spawn(process.execPath, [join(here, "bridge/hooks", file)], { env: { ...process.env, ANGELO_PORT: port, ANGELO_SESSION: session } });
      let out = "";
      h.stdout.on("data", (c) => (out += c));
      h.on("close", () => res({ out: out ? JSON.parse(out) : null, ms: Date.now() - t0 }));
      h.stdin.end(JSON.stringify(input));
    });
  const answerNext = (kind, answer, seen = {}) => {
    const timer = setInterval(() => {
      const p = lastNotes()?.perms.find((x) => x.kind === kind && x.status === "pending");
      if (!p) return;
      clearInterval(timer);
      seen.noteId = p.noteId;
      plugin2.send(JSON.stringify({ type: "perm-answer", id: p.id, ...answer }));
    }, 50);
    return seen;
  };
  const bash = { tool_name: "Bash", tool_input: { command: "ls", description: "List files" } };
  const idle = await runHook("permission-hook.mjs", bash);
  check("15i. hook leaves the terminal asking while no note is in Working", idle.out === null, `${idle.ms} ms`);
  await post(`/notes/${created.id}/claim`, { session: "s1" });
  const safe = await Promise.all(["note_get", "note_apply", "angelo_read"].map((n) => runHook("permission-hook.mjs", { tool_name: `mcp__angelo__${n}`, tool_input: {} })));
  check("15j. note_get, note_apply and the read tools allowed without asking", safe.every((r) => r.out?.hookSpecificOutput?.decision?.behavior === "allow"));
  // another session asks at the terminal, whatever its transcript says (notes tool calls, a channel message)
  const transcripts = mkdtempSync(join(tmpdir(), "angelo-transcript-"));
  const lookalike = join(transcripts, "lookalike.jsonl");
  writeFileSync(
    lookalike,
    [
      { type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: "mcp__angelo__note_apply", input: {} }] } },
      { type: "user", message: { role: "user", content: `<channel source="angelo" note_id="${created.id}" agent="main">\nAngelo note` } },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n"
  );
  const other = await runHook("permission-hook.mjs", { ...bash, transcript_path: lookalike }, PORT, "s2");
  check("15i2. a session that did not claim the note keeps asking at the terminal, at once", other.out === null && other.ms < 3000, `${other.ms} ms`);
  // a later note claimed by another session: each session's prompts are tied to its own note
  const later = await post("/notes", { note: "Later note", nodes: [{ id: "1:2", name: "Card", type: "FRAME" }], fileKey: "k1" });
  await post(`/notes/${later.id}/claim`, { session: "s2" });
  const seen1 = answerNext("permission", { decision: "once" });
  const mine = await runHook("permission-hook.mjs", bash);
  const seen2 = answerNext("permission", { decision: "once" });
  const theirs = await runHook("permission-hook.mjs", bash, PORT, "s2");
  await fetch(`${B}/notes/${later.id}`, { method: "DELETE" });
  check(
    "15i3. two sessions on two notes: each prompt goes to the panel on its own session's note",
    mine.out?.hookSpecificOutput?.decision?.behavior === "allow" && seen1.noteId === created.id && theirs.out?.hookSpecificOutput?.decision?.behavior === "allow" && seen2.noteId === later.id,
    `${seen1.noteId} ${seen2.noteId}`
  );
  answerNext("permission", { decision: "once" });
  const once = await runHook("permission-hook.mjs", bash);
  check("15k. permission answered in the panel allows the tool", once.out?.hookSpecificOutput?.decision?.behavior === "allow", `${once.ms} ms`);
  answerNext("question", { decision: "answer", answers: { "Which color?": "Blue" } });
  const asked = await runHook("ask-hook.mjs", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which color?", options: [{ label: "Blue" }] }] } });
  check("15l. panel answers go back as AskUserQuestion input", asked.out?.hookSpecificOutput?.updatedInput?.answers?.["Which color?"] === "Blue");
  // Stop hook: only a session that called an angelo tool releases main's cursor, not one that merely lists the tools
  const releases = [];
  const onRelease = (d) => {
    const f = JSON.parse(d);
    if (f.type === "request" && /releaseIdle/.test(JSON.stringify(f))) releases.push(f);
  };
  plugin2.on("message", onRelease);
  const listsTools = join(transcripts, "lists-tools.jsonl");
  writeFileSync(listsTools, JSON.stringify({ type: "attachment", tools: [{ name: "mcp__angelo__angelo_apply", defer_loading: true }] }) + "\n");
  await runHook("stop-hook.mjs", { transcript_path: listsTools });
  const quiet = releases.length;
  await runHook("stop-hook.mjs", { transcript_path: lookalike });
  plugin2.off("message", onRelease);
  check("15l2. Stop hook: tool definitions in the transcript release nothing, a tool call does", quiet === 0 && releases.length === 1, `${quiet} ${releases.length}`);
  const down = await runHook("permission-hook.mjs", bash, "3078");
  check("15m. bridge down: hook stays silent and fast", down.out === null && down.ms < 3000, `${down.ms} ms`);
  plugin2.send(JSON.stringify({ type: "note-undo", id: created.id }));
  await wait(300);
  const undone = lastNotes()?.items.find((i) => i.id === created.id);
  check("15h. panel Undo runs the patch and marks the note reverted", undone?.reverted === true && undone.thread.at(-1)?.from === "system");

  // ── 17. multi-agent: one Figma call at a time, notes spread over main and four helpers
  const rpcCall = (params) =>
    fetch(B + "/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "exec", params }) }).then((r) => r.json());
  // status changes go through the routes the tools use: claim (Working), a Claude message (done)
  const patch = (id, { status }) =>
    status === "working"
      ? fetch(`${B}/notes/${id}/claim`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
      : fetch(`${B}/notes/${id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "claude", text: "ok", status }) });
  maxInFlight = 0;
  const t0 = Date.now();
  const runs = await Promise.all(["Berta", "Rosa", "Nora"].map((agent) => rpcCall({ code: "slow", agent })));
  check("17a. three agents' calls never overlap in Figma", maxInFlight === 1 && Date.now() - t0 >= 700, `max ${maxInFlight} at once, ${Date.now() - t0} ms`);
  check("17b. each call answered to its own agent", runs.map((r) => r.result?.value).join() === "Berta,Rosa,Nora");
  check("17c. the panel is told who waits for Figma", frames.some((f) => f.type === "figmaQueue" && f.waiting.length > 0));
  execAgents.length = 0;
  await callExec({ code: "return 1" });
  await callExec({ code: "return 1", agent: "Maximus" });
  check("17d. MCP passes the agent to the plugin, main by default", execAgents.join() === "main,Maximus", execAgents.join());

  for (const it of lastNotes().items) await patch(it.id, { status: "done" });
  const six = [];
  for (let k = 0; k < 6; k++) six.push(await post("/notes", { note: `part ${k}`, nodes: [{ id: "1:2", name: "Card", type: "FRAME" }], fileKey: "k1" }));
  const claims = [];
  for (const n of six) claims.push(await patch(n.id, { status: "working" }).then(async (r) => ({ status: r.status, ...(await r.json()) })));
  check("17e. a lone note goes to main", claims[0].agent === "main", claims[0].agent);
  check("17f. five notes at once → five distinct agents", new Set(claims.slice(0, 5).map((c) => c.agent)).size === 5, claims.slice(0, 5).map((c) => c.agent).join());
  await wait(150);
  check("17g. a sixth note waits (409, stays pending)", claims[5].status === 409 && lastNotes().items.find((i) => i.id === six[5].id)?.status === "pending", `${claims[5].status} ${claims[5].error || ""}`);
  const held = await post("/notes/wait", { timeout: 1000, seen: {} });
  check("17h. the watcher is not handed a note no agent can take", !held.some((i) => i.id === six[5].id));
  await patch(six[1].id, { status: "done" });
  const sixth = await patch(six[5].id, { status: "working" }).then((r) => r.json());
  check("17i. a freed agent takes the waiting note", sixth.agent === claims[1].agent, sixth.agent);
  await patch(six[2].id, { status: "done" });
  await patch(six[3].id, { status: "done" });
  const split = await client.callTool({ name: "note_apply", arguments: { id: six[0].id, ops: [{ split: 3 }] } });
  check("17j. a split note gets the free helpers only", /\+ \w+, \w+$/.test(split.content[0].text) && !split.content[0].text.includes(claims[4].agent + ","), split.content[0].text);
  for (const n of six) await patch(n.id, { status: "done" });
  const b1 = await post("/notes", { note: "batch a", batchId: "b9", nodes: [], fileKey: "k1" });
  const b2 = await post("/notes", { note: "batch b", batchId: "b9", nodes: [], fileKey: "k1" });
  const a1 = await patch(b1.id, { status: "working" }).then((r) => r.json());
  const a2 = await patch(b2.id, { status: "working" }).then((r) => r.json());
  check("17k. a batch in order stays with one agent", a1.agent && a1.agent === a2.agent, `${a1.agent} / ${a2.agent}`);
  await patch(b1.id, { status: "done" });
  await patch(b2.id, { status: "done" });
  // a simple note in one call: the change call carries the reply
  const quick = await post("/notes", { note: "quick", nodes: [], fileKey: "k1" });
  await patch(quick.id, { status: "working" });
  const one = await callExec({ code: "return 1", note: quick.id, finish: "Done in one call." });
  await wait(150);
  const q = lastNotes().items.find((i) => i.id === quick.id);
  check("17l. finish on a change call marks the note done", q?.status === "done" && /done/.test(one.content[0].text), `${q?.status} · ${one.content[0].text.split("\n")[0]}`);

  // a bridge job (auto-correction) is claimed and finished by the bridge itself: it still gets the
  // two pictures the panel's thumbnail needs
  {
    const { createNotes } = await import("./bridge/src/notes.mjs");
    const jobData = mkdtempSync(join(tmpdir(), "angelo-job-"));
    const exported = [];
    process.env.ANGELO_DATA = jobData;
    const own = createNotes({ send: () => {}, call: async (method, params) => (exported.push(`${method} ${params.id} ${params.agent ?? "-"}`), { data: PNG_1PX }), panelOpen: () => false });
    delete process.env.ANGELO_DATA;
    const line = own.job({ title: "Correction automatique · Card", node: { id: "1:2", name: "Card", type: "FRAME" } });
    await wait(20);
    const during = existsSync(join(jobData, "images", "1-before.png")) && !existsSync(join(jobData, "images", "1-after.png"));
    line.finish("Identique à la capture.");
    await wait(20);
    check(
      "17m. a bridge job gets its before and after pictures",
      during && existsSync(join(jobData, "images", "1-after.png")) && exported.join() === "export 1:2 -,export 1:2 -",
      exported.join()
    );
  }

  // the model pass of an auto-correction: each headless agent's cursor leaves when the agent ends
  {
    const fake = join(DATA, "fake-claude.mjs");
    writeFileSync(fake, `#!/usr/bin/env node\nconsole.log(JSON.stringify({ type: "result", result: "rien à corriger" }));\n`, { mode: 0o755 });
    const caseDir = mkdtempSync(join(tmpdir(), "angelo-case-"));
    const issues = ['"A" #1:2 off by x 0 y 9 px (capture x 0 y 100 50×20)', '"B" #1:3 off by x 0 y 9 px (capture x 0 y 900 50×20)'];
    execs.length = 0;
    const run = spawn(process.execPath, [join(here, "tools/autofix.mjs"), "--file", FILE, "--root", "1:1", "--case", caseDir, "--issues", JSON.stringify(issues)], { env: { ...env, CLAUDE_BIN: fake }, stdio: "ignore" });
    const exit = await new Promise((r) => run.on("close", r));
    const released = execs.filter((c) => /^H\.releaseIdle\(/.test(c)).sort().join(" ");
    check(
      "17n. autofix helpers release their cursor when they end",
      exit === 0 && released === 'H.releaseIdle("Berta"); return 1; H.releaseIdle("Maximus"); return 1;',
      `exit ${exit} · ${released}`
    );
  }

  // ── 15n–15q. one wait for notes and permissions, notes writes deduplicated by rid, claim in one call, storage migration
  const get = (path) => fetch(B + path).then((r) => r.json());
  const card = [{ id: "1:2", name: "Card", type: "FRAME" }];
  const perm2 = await post("/permissions", { kind: "plan", plan: "2. Green", noteId: quick.id });
  const heldNotes = post("/notes/wait", { timeout: 4000, seen: {} });
  const heldPerm = fetch(`${B}/permissions/${perm2.id}?wait=4000`).then((r) => r.json());
  await wait(250);
  const listening = (await get("/notes/health")).claude;
  const t1 = Date.now();
  const woke = await post("/notes", { note: "wakes the wait", nodes: card, fileKey: "k1" });
  plugin2.send(JSON.stringify({ type: "perm-answer", id: perm2.id, decision: "approve" }));
  const [gotNotes, gotPerm] = await Promise.all([heldNotes, heldPerm]);
  check(
    "15n. one held wait serves notes and permissions, and counts as Claude listening",
    listening === true && gotNotes.some((i) => i.id === woke.id) && gotPerm.status === "answered" && Date.now() - t1 < 3000,
    `listening ${listening}, ${gotNotes.length} note(s), perm ${gotPerm.status}, ${Date.now() - t1} ms`
  );

  const rid = "verify-rid-" + Date.now();
  const sendRid = (path, body) =>
    fetch(B + path, { method: "POST", headers: { "content-type": "application/json", "x-angelo-rid": rid }, body: JSON.stringify(body) }).then((r) => r.json());
  const dupBody = { note: "created once", nodes: card, fileKey: "k1" };
  const [d1, d2] = await Promise.all([sendRid("/notes", dupBody), sendRid("/notes", dupBody)]);
  const d3 = await sendRid("/notes", dupBody);
  const copies = (await get("/notes?status=pending")).filter((i) => i.note === "created once");
  check(
    "15o. notes write replayed with the same rid runs once (concurrent and later duplicates get replay:true)",
    copies.length === 1 && d1.id === d2.id && d2.id === d3.id && [d1, d2].filter((d) => d.replay).length === 1 && d3.replay === true,
    `${copies.length} note(s), replay ${[d1, d2, d3].map((d) => Boolean(d.replay)).join()}`
  );

  const fresh = await post("/notes", { note: "claim me", nodes: card, fileKey: "k1" });
  const claimed = await post(`/notes/${fresh.id}/claim`, {});
  for (const end = Date.now() + 4000; Date.now() < end && !(await get(`/notes/${fresh.id}`)).hasBefore; ) await wait(100);
  const after = await get(`/notes/${fresh.id}`);
  check(
    "15p. claim returns the agent and the Angelo read in one call, and stores the before snapshot (after the reply)",
    Boolean(claimed.agent) && /^angelo\/1 /.test(claimed.read || "") && after.status === "working" && after.agent === claimed.agent && after.hasBefore === true,
    `${claimed.agent} · ${String(claimed.read).slice(0, 24)} · hasBefore ${after.hasBefore}`
  );
  const again = await post(`/notes/${fresh.id}/claim`, {});
  check("15p'. a note already Working is not read again", Boolean(again.agent) && again.read === null, JSON.stringify(again).slice(0, 80));

  // storage: a notes.json from before one file per note is split on first boot, dropped fields go with it
  const OLD_DATA = mkdtempSync(join(tmpdir(), "angelo-migrate-"));
  const stamp = new Date().toISOString();
  writeFileSync(
    join(OLD_DATA, "notes.json"),
    JSON.stringify({
      seq: 9,
      skills: [{ name: "figma-use", description: "x" }],
      models: [],
      items: [
        {
          id: "7", note: "old note", status: "pending", scope: "selection", fileKey: "k1", createdAt: stamp, updatedAt: stamp,
          thread: [], attachments: [], mentions: [],
          nodes: [{ id: "1:2", name: "Card", type: "FRAME", hasImage: true, image: "x" }],
          references: { count: 2 }, intent: "restyle", imageFile: "7-sel.png",
        },
      ],
    })
  );
  const mig = spawn(process.execPath, [join(here, "bridge/src/server.mjs")], { env: { ...env, ANGELO_PORT: "3079", ANGELO_DATA: OLD_DATA, ANGELO_LOG: join(OLD_DATA, "bridge.log") }, stdio: "ignore" });
  const migUp = async () => {
    for (let i = 0; i < 40; i++) {
      const r = await fetch("http://127.0.0.1:3079/notes/7").then((x) => x.json()).catch(() => null);
      if (r) return r;
      await wait(100);
    }
    return null;
  };
  const migrated = await migUp();
  const stored = (() => {
    try {
      return JSON.parse(readFileSync(join(OLD_DATA, "notes", "7.json"), "utf8"));
    } catch {
      return null;
    }
  })();
  const metaFile = (() => {
    try {
      return JSON.parse(readFileSync(join(OLD_DATA, "meta.json"), "utf8"));
    } catch {
      return null;
    }
  })();
  mig.kill();
  check(
    "15q. notes.json migrated to one file per note + meta.json, kept as notes.json.bak, dropped fields gone",
    migrated?.note === "old note" && stored?.id === "7" && !("references" in stored) && !("intent" in stored) && !("imageFile" in stored) &&
      !stored.nodes.some((n) => "image" in n || "hasImage" in n) && metaFile?.seq === 9 && metaFile.skills.length === 1 &&
      existsSync(join(OLD_DATA, "notes.json.bak")) && !existsSync(join(OLD_DATA, "notes.json")),
    `note ${migrated?.note} · seq ${metaFile?.seq}`
  );

  // the watcher, on the same routes: one JSON line per pending note, its read in a file, offers published
  const watched = await post("/notes", { note: "watch me", nodes: card, fileKey: "k1" });
  const watcher = spawn(process.execPath, [join(here, "bridge/src/watch.mjs")], { env, stdio: ["ignore", "pipe", "ignore"] });
  const wlines = [];
  watcher.stdout.on("data", (c) => String(c).split("\n").filter((l) => l.startsWith("{")).forEach((l) => wlines.push(JSON.parse(l))));
  for (let i = 0; i < 50 && !wlines.some((l) => l.note?.startsWith(`#${watched.id} `)); i++) await wait(100);
  watcher.kill();
  const line = wlines.find((l) => l.note?.startsWith(`#${watched.id} `));
  check(
    "15r. watcher claims through the bridge: one line with the agent and the read file",
    /→ \w+: watch me/.test(line?.note || "") && existsSync(line?.read || "") && /^angelo\/1 /.test(readFileSync(line.read, "utf8")) && (await get(`/notes/${watched.id}`)).hasBefore === true && (await get("/models")).length > 0,
    line?.note?.slice(0, 50)
  );
  check("15r2. the watcher's claim is tied to its Claude session", (await get("/notes/health?session=verify-mcp")).working === watched.id && (await get("/notes/health?session=nobody")).working === null);

  // ── 15s–15z. the two note tools: note_get and note_apply
  for (const w of await get("/notes?status=working")) await patch(w.id, { status: "done" });
  const tool = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
  const toolErr = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: r.content[0].text };
  };
  const nn = await post("/notes", { note: "Round the corners", nodes: [{ id: "9:9", name: "Hero", type: "FRAME" }], fileKey: "k1" });
  const listed = await tool("note_get", {});
  const one1 = await tool("note_get", { id: nn.id });
  check(
    "15s. note_get: list = header + one line per open note, id = the note in full",
    /^angelo-notes\/1 notes:\d+\n/.test(listed) && listed.includes(`#${nn.id} [pending]`) && one1.includes("note: Round the corners") && one1.includes("Hero (9:9)"),
    listed.split("\n")[0]
  );
  const cl = await tool("note_apply", { id: nn.id, ops: [{ claim: true }, { step: "Reading the hero" }] });
  const afterClaim = await get(`/notes/${nn.id}`);
  check(
    "15t. note_apply claim: agent name and the Angelo read of the target in one reply, before snapshot taken",
    /working → \w+/.test(cl) && cl.includes("angelo/1 ") && cl.includes("scope:9:9") && afterClaim.hasBefore === true && afterClaim.progress?.at(-1)?.text === "Reading the hero" &&
      (await get("/notes/health?session=verify-mcp")).working === nn.id && (await get("/notes/health?session=nobody")).working === null,
    cl.split("\n")[0]
  );
  const stop = await toolErr("note_apply", { id: nn.id, ops: [{ say: "first" }, { nonsense: 1 }, { say: "never" }] });
  const thread = (await get(`/notes/${nn.id}`)).thread.map((t) => t.text);
  check(
    "15u. a failing op stops the batch and names the op",
    stop.isError && /op 2 failed/.test(stop.text) && thread.includes("first") && !thread.includes("never"),
    stop.text.split("\n").at(-1)
  );
  await tool("note_apply", { id: nn.id, ops: [{ plan: "1. Round" }] });
  const planned = await get(`/notes/${nn.id}`);
  await tool("note_apply", { id: nn.id, ops: [{ ask: "Which radius?" }] });
  check(
    "15v. plan and ask put the note in question, the plan is marked",
    planned.status === "question" && planned.thread.at(-1).kind === "plan" && (await get(`/notes/${nn.id}`)).status === "question"
  );
  answerNext("question", { decision: "answer", answers: { "Which radius?": "8" } });
  const cardOp = { ask: { wait: 5, questions: [{ question: "Which radius?", options: [{ label: "8" }, { label: "16" }] }] } };
  const inTime = await tool("note_apply", { id: nn.id, ops: [cardOp] });
  check("15w. a card answered within wait puts the answers in the reply", /answers: .*"8"/.test(inTime), inTime);
  const lateText = await tool("note_apply", { id: nn.id, ops: [{ ask: { ...cardOp.ask, wait: 1 } }] });
  const pending = lastNotes().perms.find((x) => x.kind === "question" && x.status === "pending");
  plugin2.send(JSON.stringify({ type: "perm-answer", id: pending?.id, decision: "answer", answers: { "Which radius?": "16" } }));
  await wait(300);
  const lateThread = (await get(`/notes/${nn.id}`)).thread.at(-1);
  check(
    "15x. a card not answered in time says so, the late answer is appended to the thread",
    /no answer yet/.test(lateText) && lateThread.from === "user" && /Answer to your questions/.test(lateThread.text) && lateThread.text.includes("16"),
    lateText
  );
  await tool("angelo_apply", { ops: [{ op: "set", id: "1:2", props: "op:0.5" }], note: nn.id });
  const fin = await tool("note_apply", { id: nn.id, ops: [{ finish: "Corners rounded." }] });
  await wait(300);
  const finished = await get(`/notes/${nn.id}`);
  check(
    "15y. finish: done, focus = the layers in the revert patch, after snapshot taken",
    /finish: #\d+ done/.test(fin) && finished.status === "done" && finished.focus?.join() === "1:2" && finished.hasAfter === true,
    `${finished.status} focus ${finished.focus}`
  );
  const bare = await post("/notes", { note: "no writes", nodes: [{ id: "9:9", name: "Hero", type: "FRAME" }], fileKey: "k1" });
  await tool("note_apply", { id: bare.id, ops: [{ claim: true }, { finish: "Nothing to change." }] });
  check("15y'. finish without a revert patch falls back to the note's targets", (await get(`/notes/${bare.id}`)).focus?.join() === "9:9");
  const fonts = await tool("angelo_status", { fonts: "Int" });
  check("15z. angelo_status fonts lists installed families and styles", fonts === "Inter: Regular, Bold", fonts);
}

// ── 12. grammar: the pure core (lex / parse / emit / validate)
//
// Imported from the very bundle the plugin ships, so what is checked here is
// the code that really reads and writes Angelo — no second copy of the grammar.
// The negative cases carry the weight: a parser that guesses a token boundary
// would make a patch write to the wrong node.
let grammar = null;
try {
  grammar = await import(join(here, "plugin/dist/angelo.mjs"));
} catch {}

if (!grammar) {
  check("12. grammar loaded", false, "plugin/dist/angelo.mjs missing — `npm run build`");
} else {
  const { emit, nodesOf, parse, validate } = grammar;

  const MIN = [
    'angelo/1 units:px file:"F" page:"P" scope:selection(1) nodes:2 detail:full',
    "",
    "# tree",
    'FRAME#1:2 "a" at:0,0 wh:10x10 col gap:8 pad:4',
    '  TEXT#1:3 "t" at:4,4 wh:2x2 font:TWK Everett Regular 12 fill:#FFF',
    '    + seg:0-1 font:TWK Everett Regular 12 text:"a"',
  ].join("\n");

  const doc = parse(MIN);
  const again = emit(doc);
  check("12. document minimal: round trip identical", again === MIN, again === MIN ? "" : again);
  const clean = validate(doc);
  check("12b. validator silent on a valid document", clean.length === 0, clean.map((p) => p.message).join(" | "));
  check("12c. nodes read", nodesOf(doc).length === 2, String(nodesOf(doc).length));
  const auto = validate(parse(MIN.replace("fill:#FFF", "lh:auto ls:2% fill:#FFF")));
  const badLs = validate(parse(MIN.replace("fill:#FFF", "ls:auto fill:#FFF")));
  check("12c'. lh:auto is valid (auto line height), ls:auto is not", auto.length === 0 && badLs.length > 0, `${auto.map((p) => p.message).join("|")} / ${badLs.length}`);

  const font = nodesOf(doc)[1].tokens.filter((t) => t.key === "font")[0];
  check("12d. greedy value kept whole", font?.value === "TWK Everett Regular 12", font?.value);

  const trap = parse('RECT#1:9 "wh:12 hidden" at:0,0 wh:8x8');
  const trapped = nodesOf(trap)[0];
  check(
    "12e. trap name not re-read as a token",
    trapped.name === "wh:12 hidden" && trapped.tokens.length === 2,
    `${trapped.name} / ${trapped.tokens.length} tokens`
  );

  const over = parse('INST#1:4 "c" ref(cmp.card){size:l,tone:dark} ov{title="A, b: c", icon=swap}');
  const ov = nodesOf(over)[0].tokens.filter((t) => t.key === "ov")[0];
  check(
    "12f. comma inside quotes not split",
    ov?.value === '{title="A, b: c", icon=swap}',
    ov?.value
  );

  // Anything the serializer cannot have written is an error with a line and a
  // column, never a silent guess.
  const refuses = (label, text, needle) => {
    let message = "accepted (no error)";
    try {
      parse(text);
    } catch (error) {
      message = error.message;
    }
    check(label, /^line \d+:\d+ — /.test(message) && message.includes(needle), message);
  };

  refuses("12g. unknown token refused", 'FRAME#1:2 "a" zzz:1', "unknown token");
  refuses("12h. odd indentation refused", 'FRAME#1:2 "a"\n RECT#1:3 "b"', "odd indentation");
  refuses("12i. depth jump refused", 'FRAME#1:2 "a"\n    RECT#1:3 "b"', "indentation jump");
  refuses("12j. unterminated string refused", 'FRAME#1:2 "a', "unterminated string");
  refuses(
    "12k. unbalanced parentheses refused",
    'FRAME#1:2 "a" fill:grad.linear(#FFF',
    "unbalanced parentheses"
  );
  refuses("12l. unknown section refused", "angelo/1 units:px\n\n# zzz\nx = 1", "unknown section");
  refuses("12m. unknown header key refused", "angelo/1 zzz:1", "unknown header key");
  refuses(
    "12n. second banner refused",
    "# chunk 1 of read 7 · in #1:10 · 5 nodes\n\n# chunk 2 of read 7 · in #1:10 · 5 nodes",
    "second banner"
  );
  refuses("12o. \"+\" line without parent refused", '+ seg:0-1 text:"a"', "without a parent node");
  refuses(
    "12p. word after a keyword with no value refused",
    'FRAME#1:2 "a" hidden Regular',
    "takes no value"
  );
  refuses("12q. malformed hole refused", 'FRAME#1:2 "a"\n  <chunk 1 · nodes>', "malformed chunk hole");

  // What the parser can read but the serializer would never write.
  const rejects = (label, text, needle) => {
    const problems = validate(parse(text));
    const joined = problems.map((p) => `${p.where}: ${p.message}`).join(" | ");
    check(label, problems.some((p) => p.message.includes(needle)), joined || "no problem");
  };

  rejects("12r. non-Figma id flagged", 'FRAME#1:2:3 "a" at:0,0', "Figma node id");
  rejects("12s. unknown type flagged", 'ZORG#1:2 "a" at:0,0', "unknown type");
  rejects("12t. duplicate node flagged", 'FRAME#1:2 "a"\nFRAME#1:2 "b"', "present twice");
  rejects("12u. instance with children flagged", 'INST#1:2 "c"\n  TEXT#1:3 "t"', "no children");
  rejects("12v. \"+\" line without seg: flagged", 'TEXT#1:2 "t"\n  + fill:#FFF', "without seg:");
  rejects("12w. repeated key flagged", 'FRAME#1:2 "a" op:0.5 op:0.5', "repeated");
  rejects("12x. at: with a single value flagged", 'FRAME#1:2 "a" at:1', "two numbers");
  rejects("12y. align: outside vocabulary flagged", 'FRAME#1:2 "a" align:top,bottom', "primary,counter");
  rejects("12z. incomplete stroke: flagged", 'FRAME#1:2 "a" stroke:1 inside', "alignment and paint expected");

  // ── 13. write props go through the same validator as a read line, so the two
  // sides of the vocabulary cannot drift apart.
  const { checkProps } = grammar;
  const WRITABLE = new Set(["at", "gap", "fill", "align", "op", "pad", "r", "ref", "ov", "stroke", "strokew"]);
  const props = (values) => checkProps(values, "1:2", WRITABLE);

  check("13. valid props accepted", props({ at: "10,20", gap: "16", fill: "#FFF" }).length === 0);
  check(
    "13a2. strokew takes one weight or four",
    props({ strokew: "2" }).length === 0 && props({ strokew: "0,0,1,0" }).length === 0 && props({ strokew: "1,2" }).length === 1,
    props({ strokew: "2" }).concat(props({ strokew: "1,2" })).map((problem) => problem.message).join(" | ")
  );
  const notWritable = props({ vec: "3paths" });
  check(
    "13b. out-of-scope prop refused by name",
    notWritable.length === 1 && /read-only property "vec"/.test(notWritable[0].message),
    notWritable[0]?.message
  );
  const notText = props({ gap: 16 });
  check(
    "13c. non-text value refused",
    notText.length === 1 && /text value expected/.test(notText[0].message),
    notText[0]?.message
  );
  const badShape = props({ at: "10", align: "top,bottom", op: "2" });
  check(
    "13d. invalid shapes flagged one by one",
    badShape.length === 3,
    badShape.map((problem) => problem.message).join(" | ")
  );

  // Spacing and radius carry either a number or the variable the read showed in
  // its place: writing the resolved number back is what unbinds a token, and it
  // has to stay sayable on the same key.
  check(
    "13e. pad / r / gap accept variable labels",
    props({ pad: "s.gap-16,16", r: "n.radius-s", gap: "s.gap-16/8" }).length === 0,
    props({ pad: "s.gap-16,16", r: "n.radius-s", gap: "s.gap-16/8" })
      .map((problem) => problem.message)
      .join(" | ")
  );
  check(
    "13f. pad with three values still refused",
    props({ pad: "1,2,3" }).length === 1
  );
  check(
    "13g. pad with a part outside the vocabulary refused",
    props({ pad: "16,Large" }).length === 1
  );
  check(
    "13h. instance ref / ov accepted",
    props({ ref: "(cmp.button){size:l,state:hover}", ov: '{label="Send", icon=on}' }).length === 0,
    props({ ref: "(cmp.button){size:l}", ov: "{icon=on}" })
      .map((problem) => problem.message)
      .join(" | ")
  );
  check(
    "13i. ref without parentheses refused",
    props({ ref: "cmp.button" }).length === 1
  );
  check(
    "13j. ov without braces refused",
    props({ ov: "label=x" }).length === 1
  );
  // Per-side weights ride on stroke: itself (top,right,bottom,left), the old
  // strokew: key stays accepted for reads captured before.
  check(
    "13k. stroke with one weight or four weights accepted",
    props({ stroke: "1 inside #EBEBEB" }).length === 0 &&
      props({ stroke: "0,0,1,0 inside c.border" }).length === 0 &&
      props({ strokew: "0,0,1,0" }).length === 0
  );
  check(
    "13l. stroke with three weights refused",
    props({ stroke: "0,0,1 inside #EBEBEB" }).length === 1
  );

  // ── 14. `*` line: what every child repeats, said once under the parent. A
  // child line restates a key to differ; tokensOf() is what a line means.
  const { tokensOf } = grammar;
  const STAR = [
    'CMP#3:1045 "Icon / plus" at:0,0 wh:24x24 clip',
    "  * constr:scale,scale stroke:2 center c.text.primary vec:1paths",
    '  VEC#3:1043 "Vector" at:5,12 wh:14x0',
    '  VEC#3:1044 "Vector" at:12,5 wh:0x14 stroke:1 inside #000',
  ].join("\n");
  const star = parse(STAR);
  check("14. \"*\" line: round trip identical", emit(star) === STAR, emit(star));
  const starProblems = validate(star);
  check(
    "14b. validator silent on a valid \"*\" line",
    starProblems.length === 0,
    starProblems.map((p) => p.message).join(" | ")
  );
  const [icon, a, b] = nodesOf(star);
  const say = (tokens) => tokens.map((t) => (t.value === null ? t.key : `${t.key}:${t.value}`)).join(" ");
  check(
    "14c. tokensOf inherits the parent defaults",
    say(tokensOf(a, icon)) ===
      "at:5,12 wh:14x0 constr:scale,scale stroke:2 center c.text.primary vec:1paths",
    say(tokensOf(a, icon))
  );
  check(
    "14d. the child line wins over the default",
    say(tokensOf(b, icon)) ===
      "at:12,5 wh:0x14 stroke:1 inside #000 constr:scale,scale vec:1paths" &&
      a.tokens.length === 2,
    say(tokensOf(b, icon))
  );
  refuses("14e. \"*\" line without parent refused", "* fill:#FFF", "without a parent node");
  refuses(
    "14f. \"*\" line after a child refused",
    'FRAME#1:2 "a"\n  RECT#1:3 "b"\n  * fill:#FFF',
    "after a child"
  );
  refuses(
    "14g. second \"*\" line refused",
    'FRAME#1:2 "a"\n  * fill:#FFF\n  * op:0.5',
    "second \"*\" line"
  );
  rejects("14h. \"*\" line without a child flagged", 'FRAME#1:2 "a"\n  * fill:#FFF', "without a child");
  rejects(
    "14i. invalid value on a \"*\" line flagged",
    'FRAME#1:2 "a"\n  * op:3\n  RECT#1:3 "b"',
    "opacity"
  );
}

// ── 18. a call never runs twice, never on top of another, and survives a socket blip
if (reconnected) {
  const B = `http://127.0.0.1:${PORT}`;
  const rpc = (body, signal) =>
    fetch(`${B}/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal })
      .then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const count = (code) => execs.filter((c) => c === code).length;

  const [r1, r2] = await Promise.all([
    rpc({ method: "exec", rid: "verify-rid-1", params: { code: "rid-once" } }),
    rpc({ method: "exec", rid: "verify-rid-1", params: { code: "rid-once" } }),
  ]);
  check("18a. a call sent twice with its rid runs once, both callers answered", count("rid-once") === 1 && r1.status === 200 && r2.status === 200 && JSON.stringify(r1.result) === JSON.stringify(r2.result), `runs ${count("rid-once")}`);
  const r3 = await rpc({ method: "exec", rid: "verify-rid-1", params: { code: "rid-once" } });
  check("18b. a later resend gets the stored outcome, no new run", r3.replay === true && count("rid-once") === 1);

  const holder = rpc({ method: "exec", params: { code: "slow" } });
  const hangUp = new AbortController();
  const goneCall = rpc({ method: "exec", params: { code: "gone-call" } }, hangUp.signal).catch(() => null);
  await wait(60);
  hangUp.abort();
  await holder;
  await goneCall;
  await wait(400);
  check("18c. a caller that hangs up while queued never has its call run", count("gone-call") === 0);

  const t0 = Date.now();
  let lateAt = 0;
  const late = rpc({ method: "exec", params: { code: "late" } }).then((r) => ((lateAt = Date.now()), r));
  await wait(100);
  const [lr, nr] = await Promise.all([late, rpc({ method: "exec", params: { code: "after-late" } })]);
  check("18d. a call past its timeout is reported at once as maybe still running", lr.status === 502 && /may still be running/.test(lr.error) && lateAt - t0 < 2300, `${lr.status} ${lr.error} after ${lateAt - t0} ms`);
  check("18e. the next call waits until Figma answered the late one", nr.status === 200 && afterLateAt >= lateAnsweredAt && lateAnsweredAt > 0, `next at +${afterLateAt - lateAnsweredAt} ms`);

  // the socket drops mid-call: the same panel back answers what it held; a reloaded one cannot
  const dropAndReturn = (instance, answer) => async (frame) => {
    onDrop = null;
    plugin2.close();
    await wait(300);
    const back = new WebSocket(wsUrl);
    await new Promise((r) => back.on("open", r));
    attach(back);
    back.send(JSON.stringify({ type: "hello", role: "plugin", version: "dev", instance }));
    if (answer) back.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result: { file: FILE, page: "Home", value: "held", images: [] } }));
    plugin2 = back;
  };
  plugin2.send(JSON.stringify({ type: "hello", role: "plugin", version: "dev", instance: "verify-A" }));
  await wait(100);
  onDrop = dropAndReturn("verify-A", true);
  const held = await rpc({ method: "exec", params: { code: "drop-answer" } });
  check("18f. an answer held across a socket drop reaches the caller", held.status === 200 && held.result?.value === "held", JSON.stringify(held).slice(0, 120));
  onDrop = dropAndReturn("verify-B", false);
  const t1 = Date.now();
  const lost = await rpc({ method: "exec", params: { code: "drop-answer" } });
  check("18g. a reloaded panel fails the old calls at once, not at their timeout", lost.status === 502 && /reloaded/.test(lost.error) && Date.now() - t1 < 1400, `${lost.status} ${lost.error} after ${Date.now() - t1} ms`);

  const { request: httpRequest } = await import("node:http");
  const hostStatus = await new Promise((res) => {
    const q = httpRequest({ host: "127.0.0.1", port: PORT, path: "/health", headers: { host: `evil.example:${PORT}` } }, (r) => {
      r.resume();
      res(r.statusCode);
    });
    q.on("error", () => res(0));
    q.end();
  });
  check("18h. a request naming another host (DNS rebinding) refused 403", hostStatus === 403, String(hostStatus));
}

// ── 16. hub: hello handshake, link state, heartbeat, log, stale bridge replaced
{
  const B = `http://127.0.0.1:${PORT}`;
  const getHealth = (port = PORT) => fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.json()).catch(() => null);
  const hello = (body, origin) =>
    fetch(`${B}/hello`, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, ...(await r.json()) }))
      .catch(() => ({ status: 0 }));
  // a plugin whose frames are kept from the first one on
  const openPlugin = (options) =>
    new Promise((res) => {
      const ws = new WebSocket(wsUrl, options);
      const frames = [];
      let closed = null;
      ws.on("message", (d) => {
        try {
          frames.push(JSON.parse(d));
        } catch {}
      });
      ws.on("close", (code) => (closed = code));
      ws.on("open", () => res({ ws, frames, code: () => closed }));
      ws.on("error", () => res(null));
    });
  const until = async (test, ms = 3000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await wait(50)) {
      const v = await test();
      if (v) return v;
    }
    return null;
  };

  const h0 = await getHealth();
  check("16a. /health names the code version, pid and boot", /^[0-9a-f]{12}$/.test(h0?.version) && h0.pid === bridge.pid && typeof h0.boot === "string" && h0.stale === false, `${h0?.version} pid ${h0?.pid}`);
  check("16b. the MCP said hello by itself: Claude link on", h0?.links?.claude === true && h0.links.bridge === true);
  const local = await hello({ role: "tool", version: "t1" });
  check("16c. hello from a local client answers with the bridge and every link", local.status === 200 && local.bridge?.version === h0?.version && typeof local.links?.plugin === "boolean" && local.extension === undefined);
  check("16d. hello with a web Origin refused 403", (await hello({ role: "mcp" }, "https://evil.example")).status === 403);
  check("16e. hello as the extension without its pinned Origin refused", (await hello({ role: "extension" })).status === 400);

  // the plugin: told the links on connect, then on each change
  plugin2.close();
  await wait(200);
  const p3 = await openPlugin();
  await wait(150);
  const first = p3?.frames.find((f) => f.type === "hello");
  check("16f. plugin greeted on connect with the bridge version and the links", first?.bridge?.version === h0?.version && first.links?.extension === false && first.links.claude === true, JSON.stringify(first?.links));
  const asExt = await hello({ role: "extension", version: "0.1.0" }, ext);
  check("16g. hello from the extension Origin: links + the extension code on disk", asExt.status === 200 && /^[0-9a-f]{12}$/.test(asExt.extension) && asExt.links?.extension === true && asExt.links.plugin === true);
  const pushed = await until(() => p3.frames.find((f) => f.type === "links" && f.links.extension === true), 1500);
  check("16h. a link that changes is pushed to the plugin", Boolean(pushed));
  p3.ws.send(JSON.stringify({ type: "hello", role: "plugin", version: "not-the-build-on-disk" }));
  await wait(200);
  const built = existsSync(join(here, "plugin/dist/build.txt"));
  check("16i. a plugin running another build than the one on disk is flagged", (await getHealth())?.links?.pluginStale === built, built ? "build.txt present" : "no build.txt: not flagged");

  // heartbeat: a socket that stops answering frees the slot, a live one keeps it
  check("16j. a live plugin outlasts the heartbeat", (await wait(1500), p3.ws.readyState === 1 && (await getHealth())?.plugin === true));
  p3.ws.close();
  await wait(200);
  const mute = await openPlugin({ autoPong: false });
  const freed = await until(async () => mute.ws.readyState === 3 && (await getHealth())?.plugin === false, 4000);
  check("16k. a mute plugin (no pong) is let go and the slot freed", Boolean(freed));

  const logText = existsSync(LOG) ? readFileSync(LOG, "utf8") : "";
  check("16l. the bridge log is kept in a file", /bridge on /.test(logText) && /hello mcp/.test(logText) && /plugin silent/.test(logText), LOG);

  // stale bridge: the source changes under it → a successor takes the port, nobody restarts anything
  const p4 = await openPlugin();
  attach(p4.ws);
  const exited = new Promise((res) => bridge.on("exit", () => res(true)));
  writeFileSync(EXTRA, "2");
  const h1 = await until(async () => {
    const h = await getHealth();
    return h && h.version && h.version !== h0.version ? h : null;
  }, 8000);
  if (h1?.pid) strays.add(h1.pid);
  check("16m. source changed: a new bridge answers with the new version", Boolean(h1) && h1.pid !== h0.pid && h1.stale === false, h1 ? `${h0.version} → ${h1.version}` : "no successor");
  check("16n. the old bridge left by itself", (await Promise.race([exited, wait(2000).then(() => false)])) === true);
  check("16o. the plugin was told why its socket closed (1012)", (await until(() => p4.code() === 1012, 1500)) === true, `close code ${p4.code()}`);
  // the panel reconnects on its own timer: here, right away
  const p5 = await until(() => openPlugin(), 3000);
  if (p5) attach(p5.ws);
  const after = p5 ? await callExec({ code: "after-restart" }).catch((e) => ({ isError: true, content: [{ text: String(e.message) }] })) : null;
  check("16p. plugin and MCP served by the successor, nothing restarted by hand", Boolean(after) && !after.isError && after.content[0].text.includes("after-restart"), after?.content?.[0]?.text?.slice(0, 60));
  check("16q. the successor greets the plugin with its own version", p5?.frames.find((f) => f.type === "hello")?.bridge?.version === h1?.version);
  p5?.ws.close();

  // a bridge from before the handshake (no version in /health) cannot replace itself: the MCP does
  const OLD = "3079";
  const legacySrc = `require("http").createServer((q, r) => { const u = q.url.split("?")[0]; const b = u === "/health" ? { ok: true, plugin: false, pending: 0 } : u === "/job" ? { job: null } : null; r.writeHead(b ? 200 : 404, { "content-type": "application/json" }); r.end(JSON.stringify(b || { error: "inconnu" })); }).listen(${OLD}, "127.0.0.1");`;
  // (named like the real one: the MCP only ends a process that is an Angelo bridge)
  const legacy = spawn(process.execPath, ["-e", legacySrc, "bridge/src/server.mjs"], { stdio: "ignore" });
  const legacyGone = new Promise((res) => legacy.on("exit", () => res(true)));
  await until(() => getHealth(OLD), 2000);
  const t2 = new StdioClientTransport({ command: process.execPath, args: [join(here, "bridge/src/mcp.mjs")], env: { ...env, ANGELO_PORT: OLD, ANGELO_LOG: join(DATA, "bridge-old.log") }, stderr: "pipe" });
  const c2 = new Client({ name: "verify-legacy", version: "1" }, { capabilities: {} });
  await c2.connect(t2);
  const st = await c2.callTool({ name: "angelo_status", arguments: {} }).catch(() => null);
  const h2 = await until(async () => {
    const h = await getHealth(OLD);
    return h?.version ? h : null;
  }, 5000);
  if (h2?.pid) strays.add(h2.pid);
  check("16r. a bridge without a version is replaced by the MCP", Boolean(h2) && (await Promise.race([legacyGone, wait(1000).then(() => false)])) === true, st?.content?.[0]?.text?.split("\n")[0]);
  await c2.close();
  try {
    legacy.kill();
  } catch {}
}

// ── 19. one receiver on the notes wait (newest wins), claims of a receiver gone handed back
{
  const RP = "3080";
  const RDATA = mkdtempSync(join(tmpdir(), "angelo-lease-"));
  const renv = { ...env, ANGELO_PORT: RP, ANGELO_DATA: RDATA, ANGELO_LOG: join(RDATA, "bridge.log"), ANGELO_ORPHAN_MS: "6000" } // above the 4 s presence beat;
  const rb = spawn(process.execPath, [join(here, "bridge/src/server.mjs")], { env: renv, stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => {
    rb.stderr.on("data", (d) => /bridge on /.test(d) && res(true));
    setTimeout(res, 3000, false);
  });
  const R = `http://127.0.0.1:${RP}`;
  const rpost = (path, body) =>
    fetch(R + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const rget = (path) => fetch(R + path).then((r) => r.json());
  const poll = async (fn, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
      const v = await fn();
      if (v) return v;
    }
    return null;
  };

  const heldA = rpost("/notes/wait", { timeout: 5000, seen: {}, receiver: "a" });
  await wait(150);
  const heldB = rpost("/notes/wait", { timeout: 1200, seen: {}, receiver: "b" });
  const a1 = await Promise.race([heldA, wait(1000).then(() => null)]);
  const a2 = await rpost("/notes/wait", { timeout: 1000, seen: {}, receiver: "a" });
  check("19a. a newer receiver takes the wait: the older held wait answers 409 replaced", a1?.status === 409 && a1.body.error === "replaced" && a2.status === 409, `${a1?.status ?? "still held"} · ${a2.status}`);
  await heldB;

  const orphan = (await rpost("/notes", { note: "orphan" })).body;
  const touched = (await rpost("/notes", { note: "touched" })).body;
  await rpost(`/notes/${orphan.id}/claim`, { receiver: "c" });
  await rpost(`/notes/${touched.id}/claim`, { receiver: "c" });
  await rpost(`/notes/${touched.id}/progress`, { text: "on it" });
  const back = await poll(async () => {
    const n = await rget(`/notes/${orphan.id}`);
    return n.status === "pending" ? n : null;
  }, 10000);
  check("19b. a claim from a receiver that went away returns to Pending", back?.status === "pending" && !back.agent, back ? "pending" : (await rget(`/notes/${orphan.id}`)).status);
  const kept = await rget(`/notes/${touched.id}`);
  check("19c. a claimed note with activity is never handed back", kept.status === "working", kept.status);

  const wproc = spawn(process.execPath, [join(here, "bridge/src/watch.mjs")], { env: renv, stdio: ["ignore", "pipe", "ignore"] });
  const wout = [];
  wproc.stdout.on("data", (c) => String(c).split("\n").filter((l) => l.startsWith("{")).forEach((l) => wout.push(JSON.parse(l))));
  const wexit = new Promise((res) => wproc.on("exit", () => res(true)));
  await wait(1000);
  rpost("/notes/wait", { timeout: 1500, seen: {}, receiver: "newer" });
  const wgone = await Promise.race([wexit, wait(2000).then(() => false)]);
  check("19d. a watcher replaced by a newer receiver exits on its own", wgone === true && wout.at(-1)?.status === "replaced by a newer Claude session", JSON.stringify(wout.at(-1) ?? null));
  if (!wgone) wproc.kill();

  // channel mode: the MCP itself feeds the notes into the session, nothing else goes through it
  const channelClient = async (extra) => {
    const t = new StdioClientTransport({ command: process.execPath, args: [join(here, "bridge/src/mcp.mjs")], env: { ...renv, ...extra }, stderr: "pipe" });
    const c = new Client({ name: "verify-channel", version: "1" }, { capabilities: {} });
    const pushed = [];
    c.fallbackNotificationHandler = async (n) => {
      pushed.push(n);
    };
    await c.connect(t);
    return { c, pushed };
  };
  // the launcher sets ANGELO_CHANNEL to the pid of the Claude Code it becomes: here, this process
  const ch = await channelClient({ ANGELO_CHANNEL: String(process.pid) });
  const viaCh = (await rpost("/notes", { note: "Channel me", nodes: [] })).body;
  const mine = (id) => ch.pushed.filter((n) => n.method === "notifications/claude/channel" && n.params?.meta?.note_id === String(id));
  await poll(() => mine(viaCh.id).length, 4000);
  await wait(500);
  const got = mine(viaCh.id);
  check(
    "19e. channel mode: the MCP declares claude/channel and pushes a created note once",
    Boolean(ch.c.getServerCapabilities()?.experimental?.["claude/channel"]) && got.length === 1 && got[0].params.content.includes(`#${viaCh.id} `) && got[0].params.content.includes("Channel me"),
    `${got.length} push(es)`
  );
  check("19h. a page-level note carries no fast hint (nothing inlined to act on)", !/\nfast:/.test(got[0]?.params?.content || ""), got[0]?.params?.content?.split("\n").at(-1)?.slice(0, 40));

  const oldPid = (await rget("/health")).pid;
  rb.kill();
  const newBridge = (ms) =>
    poll(async () => {
      const h = await rget("/health").catch(() => null);
      return h?.pid && h.pid !== oldPid ? h : null;
    }, ms);
  // the feed relaunches the bridge only while Figma runs (a CI runner has none): then start it here,
  // what is checked is the channel picking up the new bridge
  let restarted = await newBridge(4000);
  if (!restarted) {
    const rb2 = spawn(process.execPath, [join(here, "bridge/src/server.mjs")], { env: renv, stdio: "ignore", detached: true });
    rb2.unref();
    restarted = await newBridge(8000);
  }
  if (restarted?.pid) strays.add(restarted.pid);
  const afterRestart = restarted ? (await rpost("/notes", { note: "After restart", nodes: [] })).body : null;
  const pushedAfter = afterRestart ? await poll(() => mine(afterRestart.id).length, 8000) : 0;
  const foreign = ch.pushed.filter((n) => n.method !== "notifications/claude/channel" || !n.params?.meta?.note_id);
  check("19g. status never pushed, notes still pushed after a bridge restart", Boolean(pushedAfter) && foreign.length === 0, `${restarted ? "restarted" : "no restart"} · ${foreign.length} other`);

  // a plain session waiting with note_get stays outside the lease: the channel keeps the notes
  const side = await channelClient({});
  await side.c.callTool({ name: "note_get", arguments: { wait: 1 } });
  const afterSide = (await rpost("/notes", { note: "After a plain wait", nodes: [] })).body;
  const sideOk = await poll(() => mine(afterSide.id).length, 5000);
  check("19j. a plain session's note_get wait never takes the notes from the channel", Boolean(sideOk), sideOk ? "pushed" : "not pushed");
  await side.c.close();

  // a channel replaced by a newer receiver keeps beating: its notes, claimed but not yet touched, stay its own
  await rpost("/notes/wait", { timeout: 1500, seen: {}, receiver: "newest" });
  await wait(7000);
  const still = await rget(`/notes/${afterSide.id}`);
  check("19k. a replaced channel session still alive keeps its claimed notes", still.status === "working", still.status);
  await ch.c.close();

  const plain = await channelClient({});
  const quiet = (await rpost("/notes", { note: "No channel", nodes: [] })).body;
  await wait(1500);
  const stays = await rget(`/notes/${quiet.id}`);
  check("19f. plain mode: no capability, no feed", !plain.c.getServerCapabilities()?.experimental?.["claude/channel"] && stays.status === "pending" && plain.pushed.length === 0, stays.status);
  await plain.c.close();

  // a helper inherits the variable (claude -p from the bridge or from Bash): not its launcher, no channel
  const helper = await channelClient({ ANGELO_CHANNEL: "1" });
  check("19i. an inherited ANGELO_CHANNEL (not this MCP's own launcher) opens no channel", !helper.c.getServerCapabilities()?.experimental?.["claude/channel"]);
  await helper.c.close();
  if (restarted?.pid) {
    try {
      process.kill(restarted.pid, "SIGTERM");
    } catch {}
  }
  rb.kill();
}

await client.close();
stop();

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} OK`);
process.exit(failed.length ? 1 : 0);
