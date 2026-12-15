// Notes watcher: pushes each new note from the Angelo panel to stdout, one JSON
// line per note, with the path of the Angelo read of its target (Monitor
// truncates long events, so the read itself goes to a file). Meant to run under Claude
// Code's Monitor tool, so the session is woken by notes instead of holding a
// blocking note_get wait call. Keeps the panel's "Claude ready" on while it runs.
// The loop itself is the shared notes feed (feed.mjs); a newer receiver (a channel
// session, another watcher) replaces this one, which then exits.
//
//   node bridge/src/watch.mjs        (npm run notes-watch)

import { fileURLToPath } from "node:url";
import { makeClient } from "./client.mjs";
import { startFeed } from "./feed.mjs";

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");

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
  onNote: ({ id, agent, ...line }) => emit(line),
  onStatus: (status) => emit({ status }),
});
await feed.done;
process.exit(0);
