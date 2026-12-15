# Notes channel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Panel notes reach the Claude session through a Claude Code channel pushed by the angelo MCP, so one terminal command (`angelo`) replaces "run the bridge" + "/angelo-notes" + Monitor re-arms.

**Architecture:** The watcher loop of `bridge/src/watch.mjs` moves into a shared `bridge/src/feed.mjs`. `watch.mjs` keeps printing JSON lines from it; `mcp.mjs`, when started with `ANGELO_CHANNEL=1`, declares the `claude/channel` capability and turns each feed event into a `notifications/claude/channel`. The bridge gives `/notes/wait` a single-receiver lease (newest wins) and hands a claimed-but-untouched note back to Pending when its receiver is gone.

**Tech Stack:** Node ≥ 20 ESM, `@modelcontextprotocol/sdk` 1.32.2, Claude Code 2.1.347 channels (research preview), zsh.

**Spec:** `docs/superpowers/specs/2026-12-15-notes-channel-design.md`

## Global Constraints

- Code, comments, skills in English; commit messages in French. **No commit, no push, no npm publish without Philippe's "CP".** The "Commit" steps below are replaced by: leave the change in the working tree.
- The working tree already holds another session's uncommitted changes (`watch.mjs`, `notes.mjs`, `verify.mjs`, skills…): build on them, never revert or reformat them.
- After any touch to the bridge or the MCP: `npm run verify` must stay green (159 checks today + the new ones).
- Nothing but notes may reach the session through the channel: status events (bridge down/back, code changed) are logged, never pushed.
- Without `ANGELO_CHANNEL=1`, `mcp.mjs` and the gate behave exactly as today (no capability, no feed).
- Launcher always opens Claude in the angelo repo: `/Users/superbien/Claude Projects/projects/angelo`.
- CP touching `mcp.mjs` ⇒ `angelo-mcp` patch bump + build + smoke + publish in the same pass (procedure in `docs/files.md`); README unchanged.

## Review Focus

1. Two consumers at once (channel MCP + an old `watch.mjs`, or two channel sessions): the older one must stop for good on "replaced", not retry in a loop and steal the lease back.
2. Session closed right after a note was pushed: the note must return to Pending within the grace delay, not stay Working forever.
3. A note Claude already started on (step, reply, patch) when its session dies: must NOT be handed back (it would run twice).
4. Bridge restart (code change takeover) while the channel feed holds a wait: the feed retries quietly and nothing appears in the session.
5. Page-level note (no target, no read): the channel message still carries the note line and the `fast` hint for a simple note.

---

### Task 1: Bridge lease on `/notes/wait` and hand-back of orphan claims

**Files:**
- Modify: `bridge/src/notes.mjs` (wait route ~l. 655, `hold` ~l. 514, `claim` ~l. 408, claim route ~l. 697)
- Test: `verify.mjs` (new checks 19a–19c, appended after 16r)

**Interfaces:**
- Produces: `POST /notes/wait` body `{ timeout, seen, receiver?: string }`; a wait or held wait whose receiver lost the lease answers **409 `{ error: "replaced" }`**. `POST /notes/:id/claim` body `{ receiver?: string }` stores `it.claimedBy = receiver` and `it.claimedAt = it.updatedAt`. Missing `receiver` = receiver `"anonymous"`.
- Constant: `ORPHAN_MS = Number(process.env.ANGELO_ORPHAN_MS ?? 30000)`.

- [ ] **Step 1: Write the failing checks** in `verify.mjs`:
  - `19a. a newer receiver takes the wait: the older held wait answers 409 replaced` — hold a wait with `receiver: "a"`, then one with `receiver: "b"`; expect the first to resolve 409 `replaced` and a new wait from `"a"` to get 409 too.
  - `19b. a claim from a receiver that went away returns to Pending` — start the bridge with `ANGELO_ORPHAN_MS: "800"`; create a note, claim it with `receiver: "a"`, let no wait be held for 1.5 s; expect status `pending`, no agent.
  - `19c. a claimed note with activity is never handed back` — same, but post a `progress` on it after the claim; expect still `working`.
- [ ] **Step 2: Run** `npm run verify` — the three new checks FAIL, all others pass.
- [ ] **Step 3: Implement** in `notes.mjs`: `let lease = null` (receiver id) and per-receiver `lastSeenAt`; a wait from another receiver sets the lease and resolves every held wait of the previous one with the `replaced` marker (extend `hold`'s test or keep a Set of their `done`); a 2 s interval hands back notes with `status === "working" && claimedBy && updatedAt === claimedAt` whose receiver holds no wait and was last seen more than `ORPHAN_MS` ago (`status = "pending"`, `agent = null`, `changed()`).
- [ ] **Step 4: Run** `npm run verify` — all PASS.

### Task 2: Shared feed, `watch.mjs` on top of it

**Files:**
- Create: `bridge/src/feed.mjs`
- Modify: `bridge/src/watch.mjs` (keeps only stdout emission and its own outdated-code notice)
- Test: `verify.mjs` 15r (unchanged, must stay green) + one new check

**Interfaces:**
- Consumes: Task 1 lease (`receiver`, 409 `replaced`).
- Produces: `startFeed({ client, onNote, onStatus, receiver }) -> { stop(): void, done: Promise<"replaced" | "stopped"> }` in `feed.mjs`.
  - `onNote(event)`: `event = { note: string, read?: string, tree?: string, fast?: string, agent?: string, id: string }` — same fields and texts (`FAST`, `FAST_PAGE`, `INLINE_TREE` 1500) as `watch.mjs` today.
  - `onStatus(text)`: "bridge back", "bridge unreachable, retrying", "Figma closed: bridge stopped, waiting".
  - Owns: `seen` persisted in `watch-seen.json`, claim with `receiver`, read file `reads/<id>.angelo`, `publishOffers`, `/presence` + `client.hello()` every 4 s. On 409 `replaced`: `onStatus("replaced by a newer Claude session")`, stop, resolve `done` with `"replaced"`.
  - `receiver` default: `` `${role}-${process.pid}` ``.

- [ ] **Step 1: Write the failing check** `19d. a watcher replaced by a newer receiver exits on its own` — start `watch.mjs`, then hold a wait with `receiver: "newer"`; expect the watcher process to exit within 2 s and its last stdout line to be `{"status":"replaced by a newer Claude session"}`.
- [ ] **Step 2: Run** `npm run verify` — 19d FAILS, 15r passes.
- [ ] **Step 3: Implement** `feed.mjs` by moving the loop, `claim`, `publishOffers`, `inlineTree` out of `watch.mjs` unchanged in behavior; `watch.mjs` = `startFeed({ client, onNote: emit, onStatus: (s) => emit({ status: s }) })`, then `process.exit(0)` when `done` resolves.
- [ ] **Step 4: Run** `npm run verify` — all PASS.

### Task 3: Channel mode in the MCP

**Files:**
- Modify: `bridge/src/mcp.mjs` (`new McpServer` l. 74, `server.connect` l. 468, `note_get wait` l. 370)
- Modify: `bridge/src/note-line.mjs` (add `channelContent`)
- Test: `verify.mjs` (new checks near 1193, second MCP client)

**Interfaces:**
- Consumes: `startFeed` (Task 2).
- Produces: `channelContent(event) -> string` in `note-line.mjs`: first line `Angelo note (already claimed, handle it with the angelo-notes skill):`, then `event.note`, then `read: <path>` / the tree / `fast: <text>` when present, one per line.
- Channel mode = `process.env.ANGELO_CHANNEL === "1"`: `new McpServer(info, { capabilities: { experimental: { "claude/channel": {} } }, instructions: "Angelo panel notes arrive as <channel source=\"angelo\"> messages: each is a note already claimed for you; handle it with the angelo-notes skill, then end the turn. Never arm the notes watcher (Monitor) in this session." })`; once initialized, `startFeed({ client, receiver: "channel-" + process.pid, onNote: (e) => server.server.notification({ method: "notifications/claude/channel", params: { content: channelContent(e), meta: { note_id: e.id, agent: e.agent ?? "main" } } }), onStatus: (s) => log(s) })`.
- `note_get wait` sends `receiver: "note_get-" + process.pid`.
- `angelo_status` gains `channel: true|false`.

- [ ] **Step 1: Write the failing checks:**
  - `19e. channel mode: the MCP declares claude/channel and pushes a created note once` — connect a `Client` to `mcp.mjs` with `ANGELO_CHANNEL: "1"`, register `client.fallbackNotificationHandler` collecting `notifications/claude/channel`; create a note; expect exactly one notification whose `content` contains `#<id>` and the note text, `meta.note_id === id`, and `client.getServerCapabilities().experimental["claude/channel"]` defined.
  - `19f. plain mode: no capability, no feed` — same without the env var: no capability, and the note stays `pending` after 1.5 s.
  - `19g. status never pushed` — in channel mode, stop the bridge 1 s and bring it back; zero notifications other than notes, and a note created after the restart is still pushed.
  - `19h. a page-level simple note carries the fast hint` — channel mode, note with no target and a short text; the `content` contains the note line and `fast:` with the `FAST_PAGE` text.
- [ ] **Step 2: Run** `npm run verify` — 19e–19h FAIL.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run** `npm run verify` — all PASS. Also `npx tsc --noEmit` unaffected (no TS touched).

### Task 4: Gate and launcher, live check with Philippe

**Files:**
- Modify: `~/.claude/mcp/angelo-gate.sh` (outside the repo): skip the `pgrep -x Figma` exit when `ANGELO_CHANNEL=1`.
- Create: `bin/angelo` (sh, executable): `cd` the angelo repo, `ANGELO_CHANNEL=1 exec claude --dangerously-load-development-channels server:angelo "$@"`.
- Create: symlink `~/.local/bin/angelo` → `bin/angelo` (on PATH, no `angelo` command exists today).

- [ ] **Step 1: Shell check** — `sh -n bin/angelo` and `ANGELO_CHANNEL=1 sh ~/.claude/mcp/angelo-gate.sh </dev/null` with Figma closed is not refused (exits only on stdin EOF).
- [ ] **Step 2: Live go/no-go with Philippe** (numbered steps for him: close any session running the notes watcher, type `angelo` in a new Rex pane, choose "1. I am using this for local development", send a note "test canal" from the panel). Pass = the note appears as `← angelo: Angelo note …` within 3 s, no "no MCP server configured" line for `server:angelo`, and the panel shows Claude ready.
- [ ] **Step 3: If `server:angelo` is refused** (user-scope not accepted): stop, report to Philippe with the exact message; do not add a project `.mcp.json`.

### Task 5: Panel, skill, docs

**Files:**
- Modify: `plugin/src/panel/shell.ts:56-60` (`HELP`)
- Modify: `skill/angelo-notes/SKILL.md` ("Start", step 3)
- Modify: `docs/files.md` (Notes bullet: feed, channel, lease, hand-back), `CLAUDE.md` (Commandes: `angelo` launcher; Gotchas: channel research preview, warning at each launch)

- [ ] **Step 1: Panel copy** — `off` and `idle` both: text `"To connect Claude, run in a terminal:"`, cmd `"angelo"`. `npm run build`, then Philippe reloads the plugin and judges the panel (steps: close and reopen Angelo in Figma, open Notes, read the help line with Claude closed).
- [ ] **Step 2: Skill** — Start step 3: "A `<channel source=\"angelo\">` message is a watcher event, already claimed: handle it as One note. When `angelo_status` says `channel: true`, never arm Monitor. Without the channel: Monitor on `watch.mjs` as before."
- [ ] **Step 3: Docs** as listed; `npm run verify` green one last time.
- [ ] **Step 4: Hand over to Philippe** for "CP" (then npm patch publish per `docs/files.md`).
