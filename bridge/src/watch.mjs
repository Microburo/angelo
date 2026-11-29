// Notes watcher: pushes each new note from the Angelo panel to stdout, one JSON
// line per note, with the path of the Angelo read of its target (Monitor
// truncates long events, so the read itself goes to a file). Meant to run under Claude
// Code's Monitor tool, so the session is woken by notes instead of holding a
// blocking note_get wait call. Keeps the panel's "Claude ready" on while it runs.
//
//   node bridge/src/watch.mjs        (npm run notes-watch)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSimple, noteLine } from "./note-line.mjs";
import { figmaRunning, makeClient } from "./client.mjs";

const DATA = process.env.ANGELO_DATA || join(homedir(), ".angelo", "notes");
const SEEN = join(DATA, "watch-seen.json"); // survives a re-arm: a note is pushed once
const HOLD = 280000;

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let seen = {};
try {
  seen = JSON.parse(readFileSync(SEEN, "utf8"));
} catch {}
const saveSeen = () => {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(SEEN, JSON.stringify(seen));
};

const client = makeClient({ role: "watch", entry: fileURLToPath(import.meta.url) });
// never starts the bridge by itself: the loop below does, and only while Figma is open
const call = (path, body, timeout = 15000) =>
  client.call(path, { method: body === undefined ? "GET" : "POST", body, timeout, start: false });

// Every 4 s: "Claude ready" in the panel, hello to the bridge (role and version), and a look at
// this file's own source, since a watcher cannot swap its code while it runs.
let told = false;
setInterval(() => {
  call("/presence", {}, 4000).catch(() => {});
  client.hello().catch(() => {});
  if (!told && client.outdated()) {
    told = true;
    emit({ status: "watch.mjs changed on disk: this watcher runs old code, re-arm it" });
  }
}, 4000);

// A new note is claimed at once (the panel shows Working without waiting for Claude's first
// turn): the bridge gives it an agent (main or a free helper), reads its first target in that
// agent's own session and takes its before picture, in one call. The read goes to a file.
// null = all agents busy, the note comes back once one is free.
async function claim(it) {
  let got;
  try {
    got = await call(`/notes/${it.id}/claim`, {}, 150000);
  } catch (error) {
    if (/agents busy/.test(error.message)) return null;
    return { agent: "main", read: null };
  }
  if (!got.read) return { agent: got.agent, read: got.readError ? `read failed: ${got.readError}` : null };
  const read = join(DATA, "reads", `${it.id}.angelo`);
  mkdirSync(dirname(read), { recursive: true });
  writeFileSync(read, got.read);
  return { agent: got.agent, read };
}

// The panel lists skills and models per note: published once at start. Skills = every installed
// SKILL.md (frontmatter name and description), models = Claude Code's own aliases.
async function publishOffers() {
  const dir = join(homedir(), ".claude", "skills");
  const skills = [];
  try {
    for (const entry of readdirSync(dir)) {
      try {
        const head = readFileSync(join(dir, entry, "SKILL.md"), "utf8").split("---")[1] || "";
        const field = (key) => (new RegExp(`^${key}:\\s*(.+)$`, "m").exec(head)?.[1] || "").replace(/^["']|["']$/g, "");
        skills.push({ name: field("name") || entry, description: field("description").slice(0, 200) });
      } catch {}
    }
  } catch {}
  const models = [{ id: "haiku", name: "Haiku" }, { id: "sonnet", name: "Sonnet" }, { id: "opus", name: "Opus" }];
  return Promise.all([skills.length && call("/skills", { skills }), call("/models", { models })]);
}

// A short target goes inline (its tree section only), so a simple note needs no file read.
const INLINE_TREE = 1500;
// Carried by a simple note's event: the designer waits on every extra call, and a long session
// may not have the skill in mind any more.
const FAST = "event is complete: no note_get, no check; one change call with note + finish, then end the turn";
function inlineTree(path) {
  try {
    const tree = readFileSync(path, "utf8").split("# tree\n")[1];
    return tree && tree.length <= INLINE_TREE ? { tree: tree.trim() } : {};
  } catch {
    return {};
  }
}

// The bridge restarts by itself when its source changes (a second or so): that is retried
// quietly. Only a bridge still away after QUIET is reported, once, and started again here,
// unless Figma is closed (the bridge stops with it, on purpose).
const QUIET = 8000;
let downSince = 0;
let down = false;
let offered = false;
for (;;) {
  try {
    if (!offered) {
      await publishOffers();
      offered = true;
    }
    const items = await call("/notes/wait", { timeout: HOLD, seen }, HOLD + 10000);
    if (down) emit({ status: "bridge back" });
    down = false;
    downSince = 0;
    for (const it of items) {
      let read = null;
      if (it.status === "pending") {
        const got = await claim(it);
        if (!got) continue;
        Object.assign(it, { agent: got.agent, status: "working" });
        read = got.read;
        seen[it.id] = "claimed";
      } else seen[it.id] = it.userAt || it.updatedAt;
      const fast = read && isSimple(it) ? { fast: FAST } : {};
      emit(read ? { note: noteLine(it), read, ...inlineTree(read), ...fast } : { note: noteLine(it) });
    }
    if (items.length) saveSeen();
  } catch (error) {
    if (error.name === "TimeoutError") continue;
    if (!downSince) downSince = Date.now();
    const figma = await figmaRunning();
    if (figma) await client.ensure().catch(() => null);
    if (!down && Date.now() - downSince > QUIET) {
      down = true;
      emit({ status: figma ? "bridge unreachable, retrying" : "Figma closed: bridge stopped, waiting" });
    }
    await sleep(down ? 5000 : 1000);
  }
}
