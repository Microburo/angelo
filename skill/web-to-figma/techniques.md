# Front-end techniques → Figma

Each miss found by `web-compare` becomes one line here, a generic fix in `tools/web-*` and an expectation in `tests/web/<case>/expect.json` (`npm run web-check`). One technique per line: what the page does → how it is read (capture) → how it is built (layout / build).

## Solved, by theme

- [stacking](techniques/stacking.md) — stacking, opacity, covers
- [text](techniques/text.md) — text and fonts
- [media](techniques/media.md) — images, svg, canvas, video, icons
- [capture](techniques/capture.md) — capture timing: animation, lazy loading, scroll, reference shot
- [layout](techniques/layout.md) — flow, sizing, clip, overflow
- [components](techniques/components.md) — components
- [check](techniques/check.md) — check blind spots

## Open (seen, not handled yet)

| Page technique | Symptom in Figma |
|---|---|
| Decorative gradients through `mask-image` / blend | gradient missing |
| Section shot mid-animation (stats band) | colour band differs from the page |
| Reveal missed by the settle (several blocks invisible when read) | section empty in capture and `page.jpg` (recheck with the page clock) |
| Marquee / feed position differs between capture and `page.jpg` | horizontal / vertical offset in the overlay |
| Cookie dialog left in `page.jpg` (not dismissed by `consent()`, even retried after the settle; absent from the build) | reference differs, not the build |
| Scroll scene: sticky layers one viewport high fading in turn | each layer captured at its own rest state at its unstuck position: states stacked; pick one state or unroll them |
| Looping carousel replaying its demo (~11 s cycle): any state is legitimate; a DOM-quiet wait does not help | `web-check` reports a text absent on a live capture when the shot lands on another state |
| Hero `<video>` still taken at another moment than the page shot | zoomed frame vs wide |
| The file already has the landmark component (a header in its components page) | the build makes its own header; before the build, look for header / footer components in the file and swap them in. Layout then judged with the height difference |
| Intro title with negative letter-spacing: Figma counts the trailing spacing | wraps earlier than the page: text needs a few px more width, gap trimmed |
| Symbol glyph fallback (◷ ✉ →) and its faux bold | other font or wrong width; range letter-spacing restores the width, bold and arrow length stay. Lucide icon wanted instead: take the glyph out and set `fontName` again, the remaining text inherits the glyph's fallback font (Apple Symbols, Zapf Dingbats) |
| Component reused across runs keeps the first run's style | a text style fixed on one step stays stale on another |
| Icon overlaid on an indented label (absolute text + `paragraphIndent`) | resizing the icon breaks the gap: put the text in the auto-layout flow and set the indent to 0 |
| `<br>` inside a paragraph: the text carries U+2028, not `\n` | a `/\s*\n\s*/` replace leaves the forced break, the paragraph wraps early: strip by char code (0x2028 / 0x2029) or never emit it for a `<br>` the page hides |
| Date field calendar icon, textarea resize grip | native chrome: a Lucide icon stands in, the grip is not drawn |
| Row of hugging text links spaced by the page gap (footer socials) | Figma rounds each hug text width up to a whole pixel (75.x → 76), the excess adds up along the row: every link drifts +0.5–1 px right; a FIXED instance cannot be narrower than its text. Not compensated by the build; patched in place (wrap padding / row gap); a generic fix needs a post-build pass reading Figma widths and trimming the gap |
| Description wraps one word earlier than the browser | Figma shaping slightly wider on the same font and width: line breaks differ, geometry and height identical; not fixable without touching the text |
| Textarea draft scrolled: hidden lines drawn, or soft wraps lost | only the painted lines are kept, each ending where the field broke it; blank lines rebuilt from the line pitch (`fieldLines`, `web-capture-page`) |
| Wrapped text in a reused component stays at the first run's width (342 for 662) | Figma ignores a FIXED width override on an instance text layer: the fixed text width goes into the variant signature; a wrapped left-aligned text measured at its block width for the FILL test (`web-layout`) |
| Text-only blocks turned into components (a lone label, a caption group, a nav's text links) | a bare text, or an unpainted frame holding only texts, is never picked: it stays plain layers with its text style; painted frames (badge, button, field, card, divider row) stay components (`textOnly` in `web-layout`) |
