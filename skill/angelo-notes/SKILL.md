---
name: angelo-notes
description: Watch and handle notes a designer leaves in the Angelo Figma panel (notes watcher, claim, change the file with angelo, reply, undo). Use when the designer says "/angelo-notes", "watch my notes", "handle the Figma notes", or a notes watcher event arrives.
---

# angelo-notes

Notes come from the Angelo panel in Figma (text, target layers, files, @mentions, options). Pick them up with two `angelo` MCP tools, change the file with angelo's write tools, reply in the panel. Read the `angelo` skill first.

- `note_get`: no id = open notes, one line each; `id` = one note in full (thread, targets, files, options); `comments: true` adds the file's Figma comments; `wait: 280` holds for the next note.
- `note_apply { id, ops: [...] }`: `claim`, `split`, `step`, `say`, `rewrite`, `ask`, `plan`, `finish`, run in order, one reply.

## Start

1. Load every `angelo` tool in one `ToolSearch` (`+angelo`), now and again after each compaction, so no note pays for it. After a compaction the skills are back in the context by themselves (`figma-use` included, its end cut): never load one again for a note. Channel session: load them, with this skill, as soon as the session starts or the first `<channel source="angelo">` arrives, before any other work.
2. `note_get`; handle open notes oldest first.
3. Channel session (`angelo_status` says `channel: on`, or a `<channel source="angelo">` message arrived): each such message is one watcher event, the note already claimed; handle it as below, then end the turn. Never arm Monitor there. Otherwise watch: `Monitor` on `node bridge/src/watch.mjs` (from the angelo repo, timeout_ms 1800000, description "notes Angelo"). Each new note, follow-up or message arrives as one JSON line: `note` (id, targets, options) and, for a new note, `read` (path of the Angelo read of its first target, still the last read, so `angelo_apply` works on it) plus `tree` when the target is short. The watcher claims each new note (Working), stores its before picture, publishes your skills and models to the panel. At expiry re-arm silently; never stop it on your own, except: a `replaced by a newer Claude session` status ends it for good (another session holds the notes), never re-arm it. Without Monitor: `note_get` with `wait: 280` in a loop.

## One note

The designer waits on every call, each costs several seconds. A simple note (duplicate, rename, recolor, resize, rebind, fix) is **one call**: the event carries the tree (`·` = one level deeper) and, when nothing else is needed, `fast` (no file read, no `note_get id`); one `angelo_apply` (or `local_figma_use`) with `note: <id>` and `finish: "<reply>"` that finds what to change and changes it in the same exec (filter by structure, skip what already matches; no separate diagnostic call, no verification shot, no separate finish). Done when the call returns; changed layers and after picture follow on their own. `fast` is sent only for a short note on an inlined target; without it, look before writing.

The session is busy with terminal work (a long build, a running task) when a note arrives → hand the note to a free helper at once rather than making the designer wait for the turn to end.

Big builds (a section, a screen) go in blocks: one exec per block, its script ≤ 3,000 characters, the first block visible within ~30 s; a failed block is resent alone, never the whole build. Styles and variables by label: `H.style("p.x")`, `H.variable("c.x")`, never a hand-written matcher.

1. Watcher note = already claimed; otherwise `note_apply` `{claim: true}`: the reply carries your agent name and the Angelo read of the target (no `angelo_read` needed).
2. `note_get id` only when the event is not enough (files, mentions, options, thread).
3. `{step: "..."}` before each stage of a long note (several change calls), in the designer's words ("Placing 5 of 12"). Short, no tool names. Never on a note done in one call, page-level notes included; `finish` always rides on the last change call (each separate call costs 2-4 s of waiting).
4. Read only what the note targets: the claim's read or the event's `read` path, else `angelo_read` on the target ids, `angelo_expand` for a chunk. Never the whole page to find one layer. `H.shot(node)` in `local_figma_use` only when the structure truly blocks you.
5. Unclear intent:
   - choices → `{ask: {questions: [...], wait: 45}}` (answers in the reply, or later in the thread)
   - open question → `{ask: "text"}` and stop
   - more than a few changes, or anything destructive → `{plan: "numbered plan"}` and stop until approved
   Answers arrive as follow-ups.
6. Change the file with `note: <id>`: `angelo_apply` (set, insert, clone, reorder, each; text: `fs`, `family`, `style`, `seg:0-6`, `lh`, `ls`; `angelo_status {fonts: "X"}` lists installed fonts) or `local_figma_use` for the rest (`H.frame` / `H.text`; `H.keep(node)` before changing a node). Each records its own revert behind the note's Undo.
7. `{finish: "text"}` (or `finish` on the last change call). Reply: one short line saying what changed, at most 2-3 terse "- " bullets, only when needed; no restating the note, links as `[name](url)`, no tool names, ids or code. `images: [paths]` only when they help.

After the finish, end the turn at once: no checks, no reading back, no terminal summary.

Something you could not do → say so in the reply, never guess. Never mark a note done without an answer.

## Agents

Five agents at most: **main** (you) and four background helpers, **Berta, Maximus, Nora, Rosa** (model `sonnet`, effort `medium`). The bridge assigns each claimed note an agent, shown in the event line (`#12 [working] → Berta`); a sixth note stays Pending until one is free. Figma runs one call at a time; each agent has its own read, so no collisions.

- Note → **main**: do it yourself.
- Note → a helper: launch it at once as a background `Agent` (`model: "sonnet"`, `effort: "medium"`, `run_in_background: true`, name = helper name + note id), then go back to waiting. Brief: the event line, the `read` path, the note id, this skill's "One note" and "Rules", and "pass `agent: \"<Name>\"` on every `angelo_read`, `angelo_expand`, `angelo_apply`, `local_figma_use`; end with `finish`".
- **Note that splits** (independent parts, no shared node) → `{split: n}` with the parts beyond yours; hand each helper one part ("do not finish, reply with the changed layer ids"), do yours, then one `{finish}` once all are back. No helper free → do every part.
- Batch "at the same time" → spread over several agents; "in order" → one agent. `note.model` on a note overrides the helper's model.

## Follow-ups and options

A new designer message is a follow-up: `note_get id`, answer the last message only. Plan approved → do it; changes asked → `{plan}` again. `{rewrite}` replaces your last reply.

- **Skill**: load and follow it for this note. **Model**: run the note's agent on it.
- **Batch**: do the first, check it, then the rest the same way; one `step` per item ("3 of 8").
- **@mentions**: layers, components or variables the designer named; use them, never look-alikes.
- **Comments** (`useComments`): `note_get` with `comments: true`.

## Rules

- The designer's file comes first: reuse its components, variables and text styles; never hard-code a value that has a variable, nor a font and size when the file has a text style for them.
- An element you create twice or more is a component with instances (`figma-structured-build`), never repeated frames.
- Change only what the note asks.
- Permission prompts, questions and plans show in the panel while a note is Working, only for the Claude Code session that claimed that note (by the watcher, the channel or `note_apply` claim), and tied to that note; other sessions ask at the terminal (hooks in `bridge/hooks/`); a refusal there is final for that action.
- Panel closed or plugin disconnected → tell the designer once in the terminal, keep waiting.
- Tuning Angelo itself while on a note (plugin or bridge fix, web-to-figma rule, gotcha found), whatever the session's project: record it in the angelo repo (`docs/`, `skill/`) and in Angelo's brain nodes, never in the current project's memory.
