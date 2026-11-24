// Fonts installed on this computer (the plugin runs inside the designer's Figma, so
// local fonts load here), and the style of a family closest to another family's.

export interface FontFamily {
  family: string;
  styles: string[];
}

export async function listFonts(query?: unknown): Promise<FontFamily[]> {
  const q = String(query || "").toLowerCase().trim();
  const families = new Map<string, string[]>();
  for (const f of await figma.listAvailableFontsAsync()) {
    const n = f.fontName;
    if (q && !n.family.toLowerCase().includes(q)) continue;
    if (!families.has(n.family)) families.set(n.family, []);
    families.get(n.family)!.push(n.style);
  }
  return Array.from(families)
    .slice(0, 60)
    .map(([family, styles]) => ({ family, styles }));
}

// "Bold Italic" → { weight: 700, italic: true }, so a style maps to the closest one in another family
const WEIGHTS: Array<[RegExp, number]> = [
  [/thin|hairline/, 100],
  [/extra ?light|ultra ?light/, 200],
  [/light/, 300],
  [/medium/, 500],
  [/semi ?bold|demi ?bold/, 600],
  [/extra ?bold|ultra ?bold/, 800],
  [/black|heavy/, 900],
  [/bold/, 700],
];

function styleInfo(style: string): { weight: number; italic: boolean } {
  const s = String(style).toLowerCase();
  const w = WEIGHTS.find(([re]) => re.test(s));
  return { weight: w ? w[1] : 400, italic: /italic|oblique/.test(s) };
}

export function closestStyle(fromStyle: string, styles: string[]): string | null {
  const want = styleInfo(fromStyle);
  let best: string | null = null;
  let bestScore = Infinity;
  for (const st of styles) {
    const got = styleInfo(st);
    const score = Math.abs(got.weight - want.weight) + (got.italic === want.italic ? 0 : 1000);
    if (score < bestScore) {
      best = st;
      bestScore = score;
    }
  }
  return best;
}

export async function stylesOf(family: string): Promise<string[]> {
  return ((await listFonts(family)).find((f) => f.family === family) || { styles: [] }).styles;
}
