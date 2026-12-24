// Nearest token of a file's design system for a foreign value (a color, a text). Pure JS, no Figma API:
// read by the plugin (H.adapt) and by tools/adapt-check.mjs.
//
// Color token: { id?, kind: "variable"|"style"|"raw", name, r, g, b, opacity } (channels 0..1)
// Text token: { id?, name, family, style, size, lh?, caps? } (lh: line height in px, null = auto; caps: the style writes in capitals)

const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

// OKLab: distances read as a person sees them, unlike RGB (dark blues, greys).
export const oklab = ({ r, g, b }) => {
  const R = linear(r), G = linear(g), B = linear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};

export const colorDistance = (a, b) => {
  const x = oklab(a), y = oklab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};

export const chroma = (c) => {
  const [, a, b] = oklab(c);
  return Math.hypot(a, b);
};

// WCAG contrast ratio, 1 to 21.
export const contrast = (a, b) => {
  const lum = ({ r, g, b: bl }) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(bl);
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const RANK = { variable: 0, style: 1, raw: 2 };
const NEUTRAL_MAX = 0.03; // OKLab chroma a person still reads as grey
const LEGIBLE = 3; // WCAG ratio for large text and graphics

// The closest color; on a tie a variable wins over a style, a style over a value merely in use.
// `ctx` = { was, on }: the background it stood on, and what that background became. What could be read on its
// background stays readable, even when a closer token would melt into it. A grey stays a neutral while one is left:
// close in lightness to an accent, it would still not be that accent.
export const nearestColor = (c, palette, ctx) => {
  const guard = ctx && contrast(c, ctx.was) >= LEGIBLE;
  const legible = guard ? palette.filter((t) => contrast(t, ctx.on) >= LEGIBLE) : palette;
  let pool = legible.length ? legible : palette;
  if (chroma(c) <= NEUTRAL_MAX) {
    const neutrals = pool.filter((t) => chroma(t) <= NEUTRAL_MAX);
    if (neutrals.length) pool = neutrals;
  }
  let best = null, dist = Infinity;
  for (const t of pool) {
    const d = colorDistance(c, t);
    if (d < dist - 1e-6 || (Math.abs(d - dist) <= 1e-6 && RANK[t.kind] < RANK[best.kind])) { best = t; dist = d; }
  }
  return best && { token: best, dist };
};

const WEIGHTS = [[/thin|hairline/i, 100], [/extra\s*-?light|ultra\s*-?light/i, 200], [/light/i, 300], [/medium/i, 500], [/semi\s*-?bold|demi/i, 600], [/extra\s*-?bold|ultra\s*-?bold/i, 800], [/bold/i, 700], [/black|heavy/i, 900]];

export const weightOf = (style) => {
  for (const [re, w] of WEIGHTS) if (re.test(style)) return w;
  return 400;
};
export const isItalic = (style) => /italic|oblique/i.test(style);

// Size leads, as a ratio: 14 → 16 is as far as 28 → 32. A weight apart costs less than a step of the scale.
const SIZE_COST = 4, WEIGHT_COST = 1 / 900, SLANT_COST = 0.3, FAMILY_COST = 0.05;

export const textDistance = (a, b) =>
  Math.abs(Math.log(a.size / b.size)) * SIZE_COST
  + Math.abs(weightOf(a.style) - weightOf(b.style)) * WEIGHT_COST
  + (isItalic(a.style) !== isItalic(b.style) ? SLANT_COST : 0)
  + (a.family !== b.family ? FAMILY_COST : 0);

// Beyond this a style is another text, not a step of the same scale (56 px bold headline vs a 40 px largest style):
// the run keeps its own font and size, reported for the eye to judge.
export const FAR_TEXT = 1;

// A faithful build (a site page drawn from its capture) binds a run only to a style it already is: same family,
// style, size and line height. Anything nearer than that still changes the glyphs or the lines, and the self-
// correction then puts the site's metrics back, one text at a time.
export const sameText = (t, s) =>
  t.family === s.family && t.style === s.style && Math.abs(t.size - s.size) <= 0.5
  // a value merely in use (no style) carries no line height: setting it leaves the run's own
  && (s.lh === undefined || ((t.lh ?? null) === null || s.lh === null ? (t.lh ?? null) === s.lh : Math.abs(t.lh - s.lh) <= 0.5));

// How a run reads: true = capitals, false = lowercase in it, null = neither (a figure, a lone capital: "43", "M").
export const capsOf = (chars, textCase) => {
  if (textCase === "UPPER") return /\p{L}/u.test(chars) ? true : null;
  if (/\p{Ll}/u.test(chars)) return false;
  return (chars.match(/\p{Lu}/gu) || []).length > 1 ? true : null;
};
// A sign drawn with a font ("+", an arrow) is no wording: no text style is meant for it.
export const isWording = (chars) => /[\p{L}\p{N}\p{Sc}]/u.test(chars);

// A style in capitals would rewrite a text in lowercase, and a style without them undoes a run's own capitals
// (`forced`: they come from the run's case setting, not from its characters).
const CASE_COST = 0.3;
const fitsCase = (t, s) => !(t.caps === false && s.caps) && !(t.forced && s.id && !s.caps);
const caseCost = (t, s) => ((t.caps === true && !s.caps) || (t.caps === null && s.caps) ? CASE_COST : 0);

// `near`: a text joins a style of the file only as the same voice at a neighbouring size: same family, same slant,
// a weight step at most (a bold word stays bold), 20 % in size. A site in another font keeps its texts.
const NEAR_SIZE = 0.2, NEAR_WEIGHT = 200, LEADING_COST = 0.2;
const isNear = (t, s) =>
  !!s.id && t.family === s.family && isItalic(t.style) === isItalic(s.style)
  && Math.abs(Math.log(t.size / s.size)) <= NEAR_SIZE && Math.abs(weightOf(t.style) - weightOf(s.style)) <= NEAR_WEIGHT;
// between two styles of one size, the line height decides
const leadingCost = (t, s) => (t.lh && s.lh ? Math.abs(Math.log((t.lh / t.size) / (s.lh / s.size))) * LEADING_COST : 0);

export const nearestText = (t, all, { exact = false, near = false } = {}) => {
  const list = all.filter((s) => fitsCase(t, s) && (!near || isNear(t, s)));
  if (exact) {
    const s = list.find((x) => sameText(t, x));
    return list.length ? (s ? { token: s, dist: 0, far: false } : { token: list[0], dist: Infinity, far: true }) : null;
  }
  let best = null, dist = Infinity;
  for (const s of list) {
    const d = textDistance(t, s) + caseCost(t, s) + (near ? leadingCost(t, s) : 0);
    if (d < dist) { best = s; dist = d; }
  }
  return best && { token: best, dist, far: dist > FAR_TEXT };
};

// The grid whose frame is closest in width to the frame receiving it.
export const nearestGrid = (width, grids) => {
  let best = null, dist = Infinity;
  for (const g of grids) {
    const d = Math.abs((g.width ?? width) - width);
    if (d < dist) { best = g; dist = d; }
  }
  return best;
};
