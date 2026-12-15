# Notes channel: Angelo pushes notes into the Claude session

Date: 2026-12-15 · Status: approved by Philippe, spike passed

## Intent

Today a designer who wants Claude to pick up panel notes must do two manual steps: start the bridge (`npm run bridge`, or open Claude Code while Figma is open), then type `/angelo-notes` so the session arms the notes watcher (`bridge/src/watch.mjs` under the Monitor tool). Monitor expires after 30 min at most, so the session fills with "watcher re-armed", "watcher for 30 minutes" lines. Philippe finds this heavy and inelegant.

Wanted: a watcher that carries Angelo's information into the session by itself. One action at most on his side, then notes just arrive in Claude, with nothing else showing up in the conversation.

## Goals

- One action: open Claude with a dedicated launcher. Nothing to type in Claude, nothing to click in Figma.
- Each new note, follow-up or message from the panel arrives in the session as one message, carrying what the watcher line carries today (note line, `read` path, inline `tree`, `fast`).
- Notes sent while Claude is busy wait and arrive at the end of its turn, in order.
- The panel shows "Claude ready" while the channel session is open, and no longer tells the designer to run `npm run bridge` or `/angelo-notes`.

## Non-goals

- Choosing between several Claude sessions from Figma (one channel session at a time).
- A reply tool over the channel: replies keep going through `note_apply` / `finish`, as today.
- Publishing Angelo as an allowlisted channel plugin.

## Anti-goals (failure even if it works)

- Any line in the session that is not a note: no status, re-arm, "bridge back" or "code changed" messages. Those go to the bridge log and the panel only.
- A second manual step creeping back (e.g. reconnecting `/mcp` because Figma was opened after Claude).
- Breaking ordinary sessions: a session opened without the launcher keeps the angelo tools exactly as today.

## Constraints (checked in the Claude Code docs, 15/12/2026)

- Mechanism: Claude Code "channels" (research preview). An MCP server declares `experimental: { "claude/channel": {} }` and sends `notifications/claude/channel` with `content` (string) and `meta` (identifier-like keys only, hyphenated keys are dropped). Claude receives it as a `<channel source="angelo" ...>` message. No acknowledgment; events queue while Claude is busy.
- A custom server is not on the allowlist: the session must be started with `claude --dangerously-load-development-channels server:angelo` and the user accepts a "development channels" prompt at each launch. Ignored with `-p` and the Agent SDK, so headless helpers (`tools/autofix.mjs`) are unaffected.
- Needs claude.ai or Console login; Team/Enterprise orgs must enable `channelsEnabled`.
- The docs show `server:<name>` with `.mcp.json`; angelo is declared at user scope (`~/.claude.json`, through `~/.claude/mcp/angelo-gate.sh`). Unverified: to check first (spike).
- The gate script exits when Figma is not running, so a session started before Figma has no angelo MCP. The channel session must not depend on that.
- `bridge/src/mcp.mjs` ships in the npm package `angelo-mcp`: a CP touching it means version bump, build, smoke, publish in the same pass.

## Approaches considered

- **A. Channel (chosen).** The angelo MCP, already loaded in the session, runs the watcher loop and pushes each note as a channel message. No Monitor, so no expiry and no re-arm. Cost: a special launch flag, a warning prompt each launch, research-preview risk.
- **B. Silent wake hook.** A command typed in Claude arms a background hook (`asyncRewake`) that wakes Claude on a note and re-arms itself at the end of each turn. No special launch, nothing experimental, but more moving parts, and it is unverified that the re-arm stays invisible or how long one wait may last. Fallback if the spike for A fails.
- **C. Today's Monitor watcher, auto-armed.** Rejected: Monitor caps at 30 min, so the re-arm noise Philippe wants gone stays.

## Design

1. **Launcher.** One command Philippe types in the terminal, e.g. `angelo` (zsh function or `bin/` script): opens Claude in the angelo repo with `ANGELO_CHANNEL=1` and `--dangerously-load-development-channels server:angelo`. Other arguments are passed through (`--resume`, a prompt).
2. **Gate.** `angelo-gate.sh` starts the MCP whatever Figma's state when `ANGELO_CHANNEL=1`; the MCP's hello loop already starts the bridge as soon as Figma runs. Without the variable, behavior is unchanged.
3. **Feed in the MCP.** The watcher loop (hold `/notes/wait`, claim pending notes, write the read to `reads/<id>.angelo`, inline tree, `fast`, persistent `seen`, publish skills and models, presence) moves into a shared module used by both `watch.mjs` and `mcp.mjs`. In channel mode the MCP declares the capability and runs the feed; each event becomes one channel notification: `content` = the note line (+ tree and `fast` text), `meta` = `note_id`, `agent`, `read`, `status`. Status events (bridge down/back, code changed) are logged, never pushed.
4. **One receiver.** Only a channel-mode MCP runs the feed. If two channel sessions are open, the most recent one takes over and the older one stops holding the wait. (Folder name in the panel dropped: the launcher always opens the angelo repo.)
5. **Panel.** States: bridge off or no channel session → "Open Claude with: `angelo`" (copy button); channel session connected → "Claude ready". The `npm run bridge` and `/angelo-notes` instructions go.
6. **Skill `angelo-notes`.** A `<channel source="angelo">` message is handled exactly like a watcher line. When `angelo_status` reports the channel on, never arm Monitor. `/angelo-notes` and `watch.mjs` stay as the fallback for a session opened without the launcher.
7. **Checks.** `npm run verify` gains checks on the feed (claim, read file, `fast`, one notification per note, status never pushed) with the fake plugin.
8. **Docs.** `docs/files.md`, project `CLAUDE.md` (commands). README unchanged: the channel stays Philippe-only, quiet patch release of `angelo-mcp` (his default, 15/12).

## Calls made by the designer of this doc (Claude), open to correction

- **Working folder.** The launcher always opens Claude in the angelo repo. (First call was the caller's folder; the spike showed a project's own session-opening rule firing on the first note, see below.) Every path the feed and the skill use is still absolute, resolved from the MCP's own location.
- **Undelivered notes.** Claiming stays at push time (the panel shows Working at once). The bridge hands a note back to Pending when the receiving session goes away (its wait is not re-held and its hello stops) before any `note_apply` / change call on that note.
- **One receiver, all mechanisms.** The bridge keeps a single-receiver lease on `/notes/wait`: the newest consumer wins, whether channel MCP, `watch.mjs` or `note_get wait`; the previous one gets an explicit "replaced" answer and stops without retrying.
- **Channel liveness.** The MCP cannot see whether the session accepted the channel (spike: client capabilities carry nothing about it). The launcher's `ANGELO_CHANNEL=1` is the only signal; the panel says "Claude ready" while the channel MCP holds the wait.
- **MCP declaration.** The spike ran with `--mcp-config` (a command-line MCP config): it works, though Claude prints "no MCP server configured with that name" at startup (harmless, the channel delivered). First thing to try in the build: `server:angelo` with the user-scope declaration; if refused, the launcher passes `--mcp-config` (no project `.mcp.json`, project rule).
- **Figma closed.** The channel session starts anyway; tools answer "plugin disconnected" until Figma and the plugin are open; no `/mcp` reconnect is ever needed.

## Spike first (go/no-go for A)

Before any of the above, a throwaway test on one note. Success criteria:

1. `server:angelo` is accepted with the user-scope declaration (`/mcp` shows angelo, the channel prompt appears).
2. A note sent from the panel shows up in the idle session in under 3 s.
3. A note sent while Claude is busy arrives at the end of the turn.
4. Nothing else appears in the conversation.
5. Run from a folder other than the angelo repo.
6. Whether the MCP can tell that the session accepted the channel.

Any criterion failing → report to Philippe, then approach B.

## Left to the builder

- Name and location of the launcher, module split inside `bridge/src/`, exact wording of the channel `content`, how the older channel session is told to stop holding the wait.

## Spike results (15/12/2026, Claude Code 2.1.347)

Throwaway channel server (scratchpad, not in the repo) declared through `--mcp-config`, session started from the soloviere folder with `ANGELO_CHANNEL=1`.

1. Channel accepted after the "development channels" prompt; startup line "no MCP server configured with that name" is harmless. User-scope `server:angelo` not tested yet.
2. Idle session: note #182 pushed 11 ms after creation, shown as `← angelo-spike: Note #182 …`, Claude woke and answered by itself.
3. Busy session (47 s answer): note #183 arrived right after the answer ended, in its own turn.
4. Nothing else in the conversation from the channel.
5. Other folder: works, env var and cwd reach the MCP. But the first note was the session's first turn, so the soloviere project's session-opening rule ran on it (audit report). Hence the angelo-repo working folder.
6. Liveness: not detectable from the MCP side.

Note text came through empty: spike bug (read `text` instead of the note's `note` field), not a channel limit.
