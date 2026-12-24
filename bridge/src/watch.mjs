// Notes watcher: pushes each new note from the Angelo panel to stdout: a JSON line
// with the path of the Angelo read of its target, then the tree of a short target
// (watchLines keeps each event under what Monitor truncates). Meant to run under Claude
// Code's Monitor tool, so the session is woken by notes instead of holding a
// blocking note_get wait call. Keeps the panel's "Claude ready" on while it runs.
// The loop itself is the shared notes feed (feed.mjs); a newer receiver (a channel
// session, another watcher) replaces this one, which then exits.
//
//   node bridge/src/watch.mjs        (npm run notes-watch)

import { fileURLToPath } from "node:url";
import { makeClient } from "./client.mjs";
import { startFeed } from "./feed.mjs";
import { watchLines } from "./note-line.mjs";

// Monitor joins lines printed close together into one event, cut as a whole: two notes in a row
// are printed apart.
const GAP = 500;
let free = 0;
const print = (lines) => {
  const now = Date.now();
  const at = Math.max(now, free);
  free = at + GAP;
  const write = () => process.stdout.write(lines.join("\n") + "\n");
  if (at === now) write();
  else setTimeout(write, at - now);
};
const emit = (obj) => print([JSON.stringify(obj)]);

const client = makeClient({ role: "watch", entry: fileURLToPath(import.meta.url) });

// a watcher cannot swap its code while it runs: said once when its source changes on disk
const outdated = setInterval(() => {
  if (!client.outdated()) return;
  clearInterval(outdated);
  emit({ status: "watch.mjs changed on disk: this watcher runs old code, re-arm it" });
}, 4000);

const feed = startFeed({
  client,
  receiver: `watch-${process.pid}`,
  onNote: (event) => print(watchLines(event)),
  onStatus: (status) => emit({ status }),
});
await feed.done;
await new Promise((r) => setTimeout(r, Math.max(0, free - GAP - Date.now()) + 20)); // the last event may still wait its turn
process.exit(0);
