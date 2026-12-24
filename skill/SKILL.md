---
name: angelo
description: Read and patch a Figma selection through the angelo MCP (angelo_read / angelo_expand / angelo_apply / local_figma_use). Use for any Figma read of a selection, page or node, and for any write that the Angelo vocabulary can express — layout, spacing, radius, fills, strokes, text, variants, instance overrides, mass edits.
---

# Angelo — read and patch Figma as compact text

Channel: Figma plugin "Angelo" (must stay open) → bridge :8787 → MCP `angelo`.

## Routing

| Need | Tool |
|---|---|
| Is the plugin there, what is selected | `angelo_status` |
| Read a design (selection, `page`, `1:234`, several ids at once) | `angelo_read` — never walk the tree by hand |
| Detail of a hole `<chunk n>` or one node | `angelo_expand` |
| Write anything the read vocabulary expresses | `angelo_apply` |
| Gradients, images, mixed text, vectors, plugin data, anything else | `local_figma_use` (JS, helpers `H`, 1 exec = 1 undo) |

Typed ops first: guarded (node hash), atomic, real diff back. `local_figma_use` has no guard.

## Fast path — default for every request

Target: a simple change in 2 Figma calls, no exploration.

1. `angelo_read` at once (selection, or the id the user gave). No `angelo_status` first: a closed plugin fails the read with a clear message.
2. Decide from that read alone: manifest of referenced tokens, tree, and `# warn` (render differs from declared props; each line ends `→ <fix op>`: apply as given). Do not probe with `local_figma_use` for what the read says.
3. One `angelo_apply` with every op. `# warn` nodes are writable without another read.
4. The returned diff is the verification. No re-read, screenshot or repo check unless the diff contradicts the intent.

Open more only when the read cannot answer: `angelo_expand` for a hole to touch or judge, `local_figma_use` beyond the vocabulary. A question the read could not answer is a serializer gap: say so, so it gets fixed in angelo.

Every `read` invalidates the previous `sid`: never write on a stale read. Pass `sid` and `file` from the read header when several reads are in flight.

## Reading rules

Absent = default:
- no `at:` on children of an auto-layout parent (`abs` children and free nodes keep it)
- no `autosize:` when `size:` implies it (`hug,*` → width_and_height, `*,hug` → height, none otherwise)
- no `lh` / `ls` / `case` / `deco` / `pspace` when equal to the bound `font:t.*` style (see `# styles`)

Notation:
- `stroke:0,0,1,0 inside #EBEBEB` = per-side weights top,right,bottom,left
- `# cmp` props: `name=off` boolean, `title="…"` text, `icon:swap` swap slot
- `* constr:scale,scale stroke:2 center c.text.primary` under a parent = tokens every child line below carries; a child restating a key keeps its own value. Writes take real values, never `*`

## Writing rules

- The file has text styles → use them first: `font:t.*` in `angelo_apply`; in `local_figma_use`, `H.text` takes the closest one by itself (`textStyle` to choose), `H.textStyles(node, {dry:true})` then without `dry` puts existing texts on them (texts only, colors untouched). A raw font only when no style fits, and say so.
- Reuse manifest labels: `fill:c.surface.default`, `font:t.display-l`, `pad:n.space-4`. The manifest lists only referenced tokens (`# +N … not listed`); any other local variable/style is writable by its slug; `angelo_read` with `manifest:"full"` lists them all. In `local_figma_use`: `await H.style(label)` / `await H.variable(label)` (label or Figma name → the local style / variable; null if none, an error naming the candidates if several match). A raw number on a bound field **unbinds** it: only on purpose.
- `gap` / `pad` / `align` need autolayout (`row` / `col`), else refused. `size:fill,…` needs an autolayout parent.
- Instances: `ref:(cmp.x){size:l}` switches variant (overrides survive); `ov:{label="…", icon=on}` sets instance props; INSTANCE_SWAP takes a `cmp.*` label.
- Mass edit: `{op:"each", match:{in|type|ref|name}, props}` — filters the last read only (closed chunks included, no expand), at least one filter, 500 targets max.
- One batch = one undo step. Any invalid op ⇒ nothing written: fix and resend the whole batch. An op Figma refuses mid-batch rolls back (`rolled back: nothing changed`).
- Reply `# applied N ops · M nodes` counts nodes really changed; `· K unchanged (already as asked)` / `no change` = props already there. Diff capped (≈ 60 lines, ≈ 1.3k tokens); the rest counted on `# N more node(s), not detailed`.
- Nodes a write moves (children, siblings, ancestors: gap, resize in auto-layout) stay writable with no new read; past 300 the reply says `angelo_read before writing on them`.
- Never fetch an id you did not read (`0:1` loads the whole file).
- In `local_figma_use`, instances: `await inst.getMainComponentAsync()`, never `inst.mainComponent` (refused in dynamic-page files, error toast in Figma).
- Any interface element present twice or more is a component: one main (states as variants, texts as TEXT props), every occurrence an instance, never copies of frames. Building anything → `figma-structured-build` rules first, notes included.
- The designer's selection is set aside while you work in it (it shakes on screen): during every write, and for as long as your cursor stays on or inside the selected layers, reads included; it comes back by itself when the cursor leaves. In `local_figma_use`, read it via `H.selection`, never `figma.currentPage.selection` (empty meanwhile), and never set the selection back yourself.

## Live cursor — automatic

Every write (`local_figma_use` or `angelo_apply`) shows the agent's cursor (labelled with the agent name, `main` by default) and gradient ring on touched nodes, no code needed. Read-only execs show nothing.
- Exec: up to 12 nodes the cursor stops on each; beyond, it hops with the ring following · `angelo_apply`: it glides to the first 3 targets, then the ring jumps (no glide at all when Figma is in the background)
- Changes reach the cursor when the script yields (any `await`); a fully synchronous script shows only the closing pass (~1 s)
- Background Figma throttles plugin timers: 500-target `each` = 1 s in front, up to 22 s behind. `quiet: true` (bridge, benches) skips the cursor: 0.6 s
- `H.cursor()` drives it finely (staged builds, reveals); the automatic cursor then steps aside for that exec

## Live builds

Stage the root frame(s) first (≤ 1 s, before any other work), then build block by block in reading order (first block ≤ 3 s), nodes hidden then revealed with the cursor. Variants: stage every variant frame empty first, then fill. Details → `figma-structured-build` § Progressive display.

```js
const c = await H.cursor();          // agent-name label + gradient ring
const root = await c.stage({ name: "Page", width: 1440, after: desktop });  // instant feedback
// ...build inside root, every node hidden...
for (const n of nodes) await c.reveal(n);  // ring + glide, show, linger (~0.8 s each)
c.done();                            // also removed automatically on end or error
```

One exec ≤ 30 s → ~25 reveals; split bigger builds into several execs.

- Many nodes (`c.reveal` sluggish): web-to-figma pace `c.put(n, 64, 38)`, nodes in ≤ 24 groups, rest of each group shown at once
- Frames in a row: set x at reveal time, not at creation (earlier frames still empty and narrow → overlap); keep any trailing frame pushed past the last revealed one

Mobile version of a desktop frame → `mobile-from-desktop` (`mobile-from-desktop/SKILL.md`). Web page from a URL → `web-to-figma` (`web-to-figma/SKILL.md`).

## Failure

- "plugin disconnected" → ask the user to open Plugins → Development → Angelo; never fall back to another Figma MCP silently.
- Batch refused "changed since read" → re-read the node, recompute, resend.
- Note's Undo after `local_figma_use`: fetched nodes and up to 400 layers below are covered; past that, `undo` in the reply names the roots left out → `H.keep(node)` the layers the script changes.
- Note stays Waiting/Pending (#207, #208, 21/12/2026) = no session listens: loading `angelo` / `angelo-notes` only loads instructions · notes arrive only through Monitor on `node bridge/src/watch.mjs` (cwd = angelo repo, `timeout_ms` 1800000, re-arm at each expiry) or a channel session (`angelo` in a terminal) · `angelo_status` "extension: no panel open, channel: off" with the plugin connected = nobody listening, the panel does not tell the two apart
- Intentionally blank cell (text hidden, divider kept): opacity 0 on the TEXT child only, instance at opacity 1 (instance at 0 hides its own stroke) · `# warn` "renders nothing → op:1" on such cells = do NOT apply, it would show the hidden text
- `clone()` inside a `local_figma_use` with `note:` → reply says "no revertible change": the copies are not behind Undo (observed 01/12/2026, 2 clones of a frame) → say so in the reply, the designer deletes them by hand.
