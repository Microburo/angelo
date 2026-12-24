// Checks of the token matching behind H.adapt, on a small made-up design system, without Figma.
import { capsOf, isWording, nearestColor, nearestGrid, nearestText, weightOf } from "../plugin/src/adapt-rules.mjs";

const rgb = (hex) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 });
const token = (name, hex, kind = "style") => ({ name, kind, opacity: 1, ...rgb(hex) });
const palette = [token("ink", "#111111"), token("ivory", "#F4EFE6"), token("gold", "#B08D57"), token("white", "#FFFFFF")];
const type = [
  { name: "Display", family: "Baton", style: "Regular", size: 64 },
  { name: "Title", family: "Baton", style: "Regular", size: 32 },
  { name: "Body", family: "Söhne", style: "Regular", size: 16 },
  { name: "Body strong", family: "Söhne", style: "Medium", size: 16 },
  { name: "Caption", family: "Söhne", style: "Regular", size: 12 },
];

// a file whose styles mix sentence case and capitals
const F = (name, style, size, lh, caps = false) => ({ id: name, name, family: "Futura", style, size, lh, caps });
const shop = [F("Display", "Book", 58, 60), F("Title", "Book", 32, 41), F("Sub", "Book", 24, 30, true), F("Body", "Book", 16, 25.3), F("Body gray", "Book", 16, 25.3), F("Small", "Book", 14, 19.6), F("CAP small", "Medium", 13, 16, true)];
const near = (chars, style, size, lh, textCase) => nearestText({ family: "Futura", style, size, lh, caps: capsOf(chars, textCase), forced: textCase === "UPPER" }, shop, { near: true })?.token.name ?? null;

const cases = [
  ["near black goes to ink", nearestColor(rgb("#1A1A1A"), palette).token.name, "ink"],
  ["warm off-white goes to ivory", nearestColor(rgb("#F7F3EC"), palette).token.name, "ivory"],
  ["pure white stays white", nearestColor(rgb("#FFFFFF"), palette).token.name, "white"],
  ["ochre goes to gold", nearestColor(rgb("#C9A227"), palette).token.name, "gold"],
  ["mid grey stays neutral, not gold", nearestColor(rgb("#8A8F98"), palette).token.name, "ivory"],
  ["grey text on black stays readable", nearestColor(rgb("#62666D"), palette, { was: rgb("#08090A"), on: rgb("#111111") }).token.name, "ivory"],
  ["the same grey without context goes dark", nearestColor(rgb("#62666D"), palette).token.name, "ink"],
  ["a card barely off its background may merge", nearestColor(rgb("#23252A"), palette, { was: rgb("#08090A"), on: rgb("#111111") }).token.name, "ink"],
  ["same color: variable over style", nearestColor(rgb("#111111"), [token("s", "#111111"), token("v", "#111111", "variable")]).token.name, "v"],
  ["15 px regular reads as body", nearestText({ family: "Inter", style: "Regular", size: 15 }, type).token.name, "Body"],
  ["15 px semibold reads as body strong", nearestText({ family: "Inter", style: "SemiBold", size: 15 }, type).token.name, "Body strong"],
  ["56 px headline reads as display", nearestText({ family: "Inter", style: "Bold", size: 56 }, type).token.name, "Display"],
  ["36 px headline reads as title", nearestText({ family: "Inter", style: "Bold", size: 36 }, type).token.name, "Title"],
  ["56 px bold headline with 32 px at most keeps its own text", nearestText({ family: "Inter", style: "Bold", size: 56 }, type.slice(1)).far, true],
  ["28 px serif snaps to a 32 px title", nearestText({ family: "Empirica", style: "Regular", size: 28 }, type).far, false],
  ["11 px label reads as caption", nearestText({ family: "Inter", style: "Medium", size: 11 }, type).token.name, "Caption"],
  ["exact: 16 px keeps its own text beside a 17 px style", nearestText({ family: "Inter", style: "Regular", size: 16, lh: 20.8 }, [{ name: "B17", family: "Inter", style: "Regular", size: 17, lh: 22.1 }], { exact: true }).far, true],
  ["exact: same size, other line height stays apart", nearestText({ family: "Inter", style: "Regular", size: 24, lh: 33.6 }, [{ name: "H24", family: "Inter", style: "Regular", size: 24, lh: 31.2 }], { exact: true }).far, true],
  ["exact: the very same text binds", nearestText({ family: "Inter", style: "Regular", size: 24, lh: 31.2 }, [{ name: "H24", family: "Inter", style: "Regular", size: 24, lh: 31.2 }], { exact: true }).token.name, "H24"],
  ["near: same size, other line height joins the style", near("Votre pointure", "Book", 16, 24.8), "Body"],
  ["near: 12 px capitals go to the small capitals", near("AJOUTER", "Book", 12, 16), "CAP small"],
  ["near: 13 px lowercase never turns to capitals", near("un peu serré", "Medium", 13, 16), "Small"],
  ["near: capitals set by the case keep them", near("Ajouter", "Book", 14, 20, "UPPER"), "CAP small"],
  ["near: a price is not capitals", near("43 €", "Book", 13, 16), "Small"],
  ["near: 104 px figure keeps its own text", near("43", "Book", 104, 104), null],
  ["near: a bold word stays bold", near("important", "Bold", 16, 24), null],
  ["near: another family keeps its own text", nearestText({ family: "Inter", style: "Regular", size: 16, caps: false }, shop, { near: true }), null],
  ["lowercase refuses a capitals style in every mode", nearestText({ family: "Futura", style: "Medium", size: 13, caps: false }, shop).token.name, "Small"],
  ["a plus sign is no wording", isWording("+"), false],
  ["a currency sign is", isWording("€"), true],
  ["weight of Extra Bold", weightOf("Extra Bold"), 800],
  ["weight of Light Italic", weightOf("Light Italic"), 300],
  ["grid nearest in width", nearestGrid(1440, [{ name: "mobile", width: 390, grids: [] }, { name: "desktop", width: 1512, grids: [] }]).name, "desktop"],
];

let failed = 0;
for (const [label, got, want] of cases) {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : ` : ${got}, expected ${want}`}`);
}
console.log(`${cases.length - failed}/${cases.length}`);
process.exit(failed ? 1 : 0);
