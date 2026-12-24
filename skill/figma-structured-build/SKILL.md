---
name: figma-structured-build
description: Build any design in Figma through the Angelo bridge as a structured file — full auto layout, repeated elements as few components, Lucide icons, page / section / sub-section vertical rhythm, bound color variables, live cursor. Use for every Figma creation by script (page rebuild, mockup, screen), before writing the exec code.
---

# Figma structured build

Applies to every Figma design built by script, web rebuilds included.

## Check and adapt helpers

- `await H.lint(node?, { rule, limit })` checks a build's components against the rules below (selection or page by default) → `{ ms, clean, errors, byRule, issues }`. `npm run web-lint` = same rules on frozen captures, no Figma
- `await H.brand()` reads the file's colors, text styles and grids; `await H.adapt(node, { dry: true })` reports what a frame from elsewhere would take from them; `H.adapt(node, { grid: false })` applies. `npm run adapt-check` tests the matching without Figma
- `await H.textStyles(node, { dry: true })` = texts only: puts each text on the nearest text style of the file, keeps those with none near (`far`), leaves colors alone. Run it on the components frame first, then on the pages
- `node tools/web-rename.mjs [case…]` reports the names today's pipeline gives components already in Figma; `--apply` renames them in place, nothing rebuilt

## Rules

- The file has text styles → every text uses them first; a raw font only when none fits, said in the report
- Everything in auto layout, 0 absolute child
- Fewest components and variants, but repeated ≥ 2 → component; met once → component only for a nav, header, footer, filter bar or search bar
- Media card = 1 component, 1 variant axis Width (size is a variant), 1 boolean per group (badge, text + price, "+"), badge a nested component
- Components as simple as possible (atom → molecule → organism, instances wherever possible): an atom = the box itself carrying its paint, padding and gap, text and icon as direct children (never variant > group > inner box > text); a molecule = instances of atoms; no component around a lone text; no unpainted wrapper when padding or gap does the job
- Fewest nesting levels: no frame that only carries a margin or centring — a margin every child shares is the parent's padding, a narrow centred column is one wrap hugging its content and centred by the parent's alignment (never a fixed column or side paddings computed to centre it; vertical rhythm on the section's padding), a single-side margin goes on the plain neighbour's padding; check that leaf boxes do not move
- Typical component (adapt per case): flat row of layers, each present only if the case has it, in this order `img` · `avatar` · `left-icon` · `text` (or stacked `text-1`, `text-2`…) · `right-icon`. One BOOLEAN per layer shows/hides it; `left-icon` and `right-icon` also take an INSTANCE_SWAP; only state and tone go to the variant axis
- Same structure = 1 component, on every project: rows differing only by what they show (image, icon or round check on the left; a duration, a key, one or two icon buttons on the right; an error border) = one component with booleans, swaps and a state variant, never one per look
- Naming `Category / Name` · variants for states / tones · TEXT / BOOLEAN / INSTANCE_SWAP props · page = instances only · masters in a `<name> / components` frame (300 px from the rest)
- Icons = Lucide, embedded in the plugin: `(await H.icon("plus")).createInstance()` returns the file's `Icon / <name>` component (found on the page named lucide, created there on first use, null if Lucide has no such name). A component = one 24 px frame holding one filled vector: size by `resize` on the instance, colour by `fills` on the vector
- Vertical rhythm (an aim, not a rule for every case): page and sections = padding-bottom, `itemSpacing` 0 · sub-sections = no padding-bottom, a gap · an element needing more takes its own padding-bottom (a title, for instance) · a filled box carries its pb on a `-wrap`
- Component library text: one line height in percent for every text, 130 % (rhythm holds at any size), never auto; font sizes always even, on the scale 12 14 16 18 20 24 28 32 36 ...; a control's height comes from its source, fixed, text centred, never from line height + padding (`tools/web-leading.mjs`)
- Colors = one variable collection per design, bound on every fill / stroke (`setBoundVariableForPaint`), never a hex

## Progressive display

Work starts visibly at once and grows block by block, never a blank canvas then everything at the end.
- ≤ 1 s: root frame(s) staged empty at final size and place (`stagePage(rpc, …)` of `tools/web-lib.mjs`, or `c.stage`), before icons, components, capture or writing the build code
- First content block ≤ 3 s after the frame, then one block at a time in reading order (header → hero → sections → footer), the cursor following each
- Components: one exec A only while it keeps the first block under 3 s; otherwise create each block's components just before its instances
- Images streamed slot by slot as soon as their block exists (`loadImages` places each as it lands, page order kept)
- Variants of a design: stage every variant frame empty next to the source first, then fill one by one
- Code still being written (new case, long script): one exec per block, appended to the root id, not one script at the end

## Build shape

- `makeRpc(file)` (`tools/web-lib.mjs`) → exec through `/rpc`, 30 s per exec, 1 MB body
- Exec 0 = `stagePage` (root id) · exec A = variables + icons + components · exec B = page of instances into the root id (loads A's ids) · then images (`figma-local-images`)
- Shared prelude string in both execs: `paint(var)`, `text()`, `box()` (auto-layout frame), `fix()` (root sizing: resize **before** sizing modes), `add()` (child sizing FIXED / FILL / hug), `ico()`, `swap()`
- `c = await H.cursor()`, `c.stage({name, width, height, x, y})` for each root not staged by exec 0, `c.ring.follow(n); await c.to(n)` per section, `c.done()`
- Exec B returns counts: nodes, instances, absolute
- Order of magnitude: ~40 icons + ~10 components ≈ 2 s; a 1440 page of ~600 nodes ≈ 4 s

## Gotchas

- An INSTANCE_SWAP renames the swapped layer → find it by parent + index before the swap, rename it back
- `componentPropertyReferences` only on layers of the component itself, not inside nested instances
- Geist weights: `SemiBold` without a space
- A run that fails halfway leaves its frame: remove only what this run created, then rerun (exec A refuses if the components frame exists)

## Success criteria (say them before the run)

- 0 absolute (exec B counts them) · every repeated element an instance · Lucide only · page and sections `itemSpacing` 0, sub-sections a gap · each exec < 30 s
- Progressive-display timings met: frame ≤ 1 s, first block ≤ 3 s after it (the build logs `frame : … ms`)
