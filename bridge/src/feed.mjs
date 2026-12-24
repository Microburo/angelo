// Notes feed: the loop shared by the notes watcher (stdout, under Monitor) and the MCP's channel
// mode (pushed into the Claude session). Holds the bridge's long poll on behalf of one receiver,
// claims each new note at once and hands one event per note to `onNote`. Bridge outages are
// retried quietly; only a lasting one, or being replaced by a newer receiver, goes to `onStatus`.
//
//   startFeed({ client, onNote, onStatus, receiver }) → { stop(), done }

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isSimple, noteLine } from "./note-line.mjs";
import { claudeSession, figmaRunning } from "./client.mjs";

const HOLD = 280000;
// A short target goes inline (its tree section only), so a simple note needs no file read.
const INLINE_TREE = 1500;
// Carried by a simple note's event: the designer waits on every extra call, and a long session
// may not have the skill in mind any more. Only when the event carries the whole target (its tree
// inlined): a page-level note or a large target needs a look first, whatever its text.
const FAST = "event is complete: no note_get, no check; one change call with note + finish, then end the turn";
// The bridge restarts by itself when its source changes (a second or so): that is retried
// quietly. Only a bridge still away after QUIET is reported, once, and started again here,
// unless Figma is closed (the bridge stops with it, on purpose).
const QUIET = 8000;
const LOST_RETRY = 500; // before asking what became of a claim whose answer was lost
export const REPLACED_STATUS = "replaced by a newer Claude session";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function inlineTree(path) {
  try {
    const tree = readFileSync(path, "utf8").split("# tree\n")[1];
    return tree && tree.length <= INLINE_TREE ? { tree: tree.trim() } : {};
  } catch {
    return {};
  }
}

/**
 * `onNote({ id, note, agent?, read?, tree?, fast? })` once per new note or new message;
 * `onStatus(text)` for lasting outages and the end by replacement.
 * `done` resolves "replaced" (a newer receiver took the wait) or "stopped" (stop()); the
 * presence beat goes on after "replaced" until stop().
 */
export function startFeed({ client, onNote, onStatus = () => {}, receiver = `feed-${process.pid}` }) {
  const DATA = process.env.ANGELO_DATA || join(homedir(), ".angelo", "notes");
  const SEEN = join(DATA, "watch-seen.json"); // survives a restart: a note is pushed once
  let seen = {};
  try {
    seen = JSON.parse(readFileSync(SEEN, "utf8"));
  } catch {}
  const saveSeen = () => {
    mkdirSync(DATA, { recursive: true });
    writeFileSync(SEEN, JSON.stringify(seen));
  };

  // never starts the bridge by itself: the loop below does, and only while Figma is open
  const call = (path, body, timeout = 15000) =>
    client.call(path, { method: body === undefined ? "GET" : "POST", body, timeout, start: false });

  // Every 4 s: "Claude ready" in the panel (and this receiver alive), hello to the bridge.
  const beat = setInterval(() => {
    call("/presence", { receiver }, 4000).catch(() => {});
    client.hello().catch(() => {});
  }, 4000);

  // A new note is claimed at once (the panel shows Working without waiting for Claude's first
  // turn): the bridge gives it an agent (main or a free helper), reads its first target in that
  // agent's own session and takes its before picture, in one call. The read goes to a file.
  // null = all agents busy or claim lost on the way (the note comes back), or the note was deleted.
  async function claim(it) {
    let got;
    try {
      got = await call(`/notes/${it.id}/claim`, { receiver, session: claudeSession() }, 150000);
    } catch (error) {
      if (/agents busy/.test(error.message) || error.status === 404) return null;
      // The answer was lost on the way (bridge restarting, long queue): the note itself says whether
      // the claim went through. Still Pending → null, the next wait gives it back.
      for (let i = 0; i < 10 && !stopped; i++) {
        await sleep(LOST_RETRY);
        try {
          const now = await call(`/notes/${it.id}`);
          return now.status === "working" ? { agent: now.agent || "main", read: null } : null;
        } catch (gone) {
          if (gone.status === 404) return null;
        }
      }
      return null;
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

  let stopped = false;
  async function loop() {
    let downSince = 0;
    let down = false;
    let offered = false;
    while (!stopped) {
      try {
        if (!offered) {
          await publishOffers();
          offered = true;
        }
        const items = await call("/notes/wait", { timeout: HOLD, seen, receiver }, HOLD + 10000);
        if (stopped) break;
        if (down) onStatus("bridge back");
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
          const tree = read ? inlineTree(read) : {};
          const fast = isSimple(it) && it.status === "working" && tree.tree ? { fast: FAST } : {};
          onNote({ id: String(it.id), agent: it.agent, note: noteLine(it), ...(read ? { read, ...tree } : {}), ...fast });
        }
        if (items.length) saveSeen();
      } catch (error) {
        if (error.message === "replaced") {
          onStatus(REPLACED_STATUS);
          return "replaced";
        }
        if (error.name === "TimeoutError") continue;
        if (!downSince) downSince = Date.now();
        const figma = await figmaRunning();
        if (figma) await client.ensure().catch(() => null);
        if (!down && Date.now() - downSince > QUIET) {
          down = true;
          onStatus(figma ? "bridge unreachable, retrying" : "Figma closed: bridge stopped, waiting");
        }
        await sleep(down ? 5000 : 1000);
      }
    }
    return "stopped";
  }

  // The beat outlives a replacement, until stop() or the process ends: a session replaced but
  // still alive may be working on notes it already claimed, which must not be handed back.
  const done = loop();
  return {
    stop() {
      stopped = true;
      clearInterval(beat);
    },
    done,
  };
}
