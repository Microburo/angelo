// @mentions: variables, styles, components and libraries a note can point Claude to.

interface Mention {
  kind: string;
  id?: string;
  key: string;
  name: string;
  sub: string;
  library?: string;
}

let cache: Mention[] | null = null;
let cachedAt = 0;

const collections = () => figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync().catch(() => []); // no team library access

/** Library components can't be listed through the plugin API; the ones this page already uses can. */
async function usedLibraryComponents(out: Mention[]): Promise<void> {
  const seen = new Set<string>();
  for (const inst of figma.currentPage.findAllWithCriteria({ types: ["INSTANCE"] }).slice(0, 400)) {
    const main = await inst.getMainComponentAsync().catch(() => null);
    if (!main || !main.remote) continue;
    const top = main.parent && main.parent.type === "COMPONENT_SET" ? main.parent : main;
    if (seen.has(top.key)) continue;
    seen.add(top.key);
    out.push({
      kind: "component", key: top.key, name: top.name,
      sub: "library " + (top.type === "COMPONENT_SET" ? "component set" : "component"),
      library: "used on this page",
    });
  }
}

async function index(): Promise<Mention[]> {
  if (cache && Date.now() - cachedAt < 60000) return cache;
  const out: Mention[] = [];
  const libs = new Set<string>();
  const part = async (fn: () => Promise<void> | void) => {
    try {
      await fn();
    } catch {} // one source failing must not empty the others
  };
  await part(async () => {
    for (const v of await figma.variables.getLocalVariablesAsync()) {
      out.push({ kind: "variable", id: v.id, key: v.key, name: v.name, sub: v.resolvedType.toLowerCase() });
    }
  });
  const styleKinds: Array<[() => Promise<BaseStyle[]>, string]> = [
    [() => figma.getLocalPaintStylesAsync(), "color style"],
    [() => figma.getLocalTextStylesAsync(), "text style"],
    [() => figma.getLocalEffectStylesAsync(), "effect style"],
  ];
  for (const [list, sub] of styleKinds) {
    await part(async () => {
      for (const st of await list()) out.push({ kind: "style", id: st.id, key: st.key, name: st.name, sub });
    });
  }
  await part(() => {
    for (const c of figma.currentPage.findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] })) {
      if (c.type === "COMPONENT" && c.parent && c.parent.type === "COMPONENT_SET") continue; // the set stands for its variants
      out.push({ kind: "component", id: c.id, key: c.key, name: c.name, sub: c.type === "COMPONENT_SET" ? "component set" : "component" });
    }
  });
  await part(() => usedLibraryComponents(out));
  await part(async () => {
    for (const col of await collections()) {
      libs.add(col.libraryName);
      for (const v of await figma.teamLibrary.getVariablesInLibraryCollectionAsync(col.key)) {
        out.push({ kind: "variable", key: v.key, name: v.name, sub: v.resolvedType.toLowerCase(), library: col.libraryName });
      }
    }
  });
  libs.forEach((name) => out.push({ kind: "library", key: name, name, sub: "library" }));
  cache = out;
  cachedAt = Date.now();
  return out;
}

export async function searchMentions(q: string): Promise<Mention[]> {
  const lq = String(q || "").toLowerCase();
  const score = (m: Mention) => {
    const n = m.name.toLowerCase();
    if (n.startsWith(lq)) return 0;
    if (n.split(/[\/\s_-]/).some((p) => p.startsWith(lq))) return 1;
    return n.includes(lq) ? 2 : 9;
  };
  return (await index())
    .map((m) => [score(m), m] as [number, Mention])
    .filter(([s]) => s < 9)
    .sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length)
    .slice(0, 8)
    .map(([, m]) => m);
}

export async function libraryNames(): Promise<string[]> {
  return Array.from(new Set((await collections()).map((c) => c.libraryName))).sort();
}
