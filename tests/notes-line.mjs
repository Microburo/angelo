// The notes feed on the session's side, without a bridge: a claim that fails on the way, then
// what the watcher prints for one note, against what Monitor lets through: each line is cut
// at 500 characters, a burst of lines at about 3000 (measured 23/12/2026). A cut event sends the
// agent looking for what it was already given.
//
//   node tests/notes-line.mjs

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFeed } from "../bridge/src/feed.mjs";
import { watchLines } from "../bridge/src/note-line.mjs";

const LINE = 500;
const EVENT = 3000;
let failed = 0;
let count = 0;
const check = (name, pass, detail = "") => {
  count++;
  if (!pass) failed++;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};
const head = (lines) => Object.assign({}, ...lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)));
const fits = (lines) => lines.every((l) => l.length <= LINE) && lines.join("\n").length <= EVENT;

const read = "/Users/someone/.angelo/notes/reads/12.angelo";
const fast = "event is complete: no note_get, no check; one change call with note + finish, then end the turn";
const row = (i) => `  T #12:${i} "Label ${i}" x:0 y:${i * 20} w:120 h:16 t.font.body p.text.primary`;
const tree = Array.from({ length: 18 }, (_, i) => row(i)).join("\n");

const small = watchLines({ note: "#12 [working] → main: rename — Card (1:2)", read });
check("1. a page-level note is one JSON line", small.length === 1 && head(small).note.startsWith("#12") && head(small).read === read);

const full = watchLines({ note: "#12 [working] → main: align these labels — Card (1:2)", read, tree, fast });
const trimmed = full.map((l) => l.trim()); // Monitor also strips the indentation, which is the tree's nesting
check("2. a 1,300-character tree arrives whole, no line over the limit", tree.length > 1200 && fits(full) && Array.from({ length: 18 }, (_, i) => row(i).trim()).every((r) => trimmed.some((l) => l.endsWith(r))), `${full.length} lines`);
const deep = watchLines({ note: "n", tree: "FRAME#1:1\n  FRAME#1:2\n    TEXT#1:3" }).map((l) => l.trim());
check("2b. nesting survives without the indentation", deep.slice(-3).join("|") === "FRAME#1:1|·FRAME#1:2|··TEXT#1:3", deep.slice(-3).join("|"));
check("3. fast and read come before the tree", head(full.slice(0, 2)).fast === fast && head(full.slice(0, 2)).read === read);

const wide = watchLines({ note: "#12 [working] → main: x — Card (1:2)", read, tree: "x".repeat(1400), fast });
check("4. a single long tree line is folded, nothing lost", fits(wide) && wide.join("").replace(/[^x]/g, "").length >= 1400);

const nodes = Array.from({ length: 60 }, (_, i) => `Some layer "${i}" (1:${i})`).join(", ");
const many = watchLines({ note: `#12 [working] → main: ${"é\"".repeat(150)} — ${nodes}`, read, fast });
check("5. a note on many layers keeps read and fast, its own line is cut with a mark", fits(many) && head(many).read === read && head(many).fast === fast && head(many).note.endsWith("…"));

const huge = watchLines({ note: "#12 [working] → main: x — Card (1:2)", read, tree: `${tree}\n${tree}\n${tree}`, fast });
check("6. a tree over the event limit is left to the read file, and fast goes with it", fits(huge) && !huge.join("\n").includes("Label 3") && head(huge).fast === undefined && head(huge).read === read);

// a claim whose answer never came back: `after` is the note as the bridge has it then
async function lostClaim(after) {
  process.env.ANGELO_DATA = mkdtempSync(join(tmpdir(), "angelo-feed-"));
  let claims = 0;
  const pending = { id: "7", status: "pending", note: "x", nodes: [{ id: "1:2", name: "Card" }], thread: [] };
  const call = async (path) => {
    if (path === "/notes/wait") {
      await new Promise((r) => setTimeout(r, 20));
      return claims < 2 ? [{ ...pending }] : new Promise(() => {});
    }
    if (path === "/notes/7") return after;
    if (path !== "/notes/7/claim") return {};
    if (++claims === 1) throw new Error("bridge connection lost during the call");
    return { agent: "Berta", read: "# tree\nFRAME#1:2" };
  };
  const events = [];
  const feed = startFeed({ client: { call, hello: async () => {}, ensure: async () => null }, onNote: (e) => events.push(e) });
  await new Promise((r) => setTimeout(r, 900));
  feed.stop();
  rmSync(process.env.ANGELO_DATA, { recursive: true, force: true });
  return events;
}
const again = await lostClaim({ id: "7", status: "pending" });
check("7. a claim that never reached the bridge is made again, not announced as done", again.length === 1 && again[0].agent === "Berta" && !!again[0].tree, JSON.stringify(again.map((e) => e.agent)));
const took = await lostClaim({ id: "7", status: "working", agent: "Nora" });
check("8. a claim that went through keeps the agent the bridge chose", took[0]?.agent === "Nora", JSON.stringify(took.map((e) => e.agent)));

console.log(`\n${count - failed}/${count} OK`);
process.exit(failed ? 1 : 0);
