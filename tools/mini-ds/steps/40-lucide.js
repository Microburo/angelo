// Every Lucide icon as a component on the icon page ("👻 lucide-icons"), at the V1 stroke, alphabetical,
// painted icon/default. Same structure as H.icon: 24 px frame "Icon / <name>" holding one filled "Vector".
// run.mjs runs it once per part of the set, injecting LUCIDE_NAMES (the part), LUCIDE_BAKED (their outlines
// baked by lucide-bake.mjs, or null) and LUCIDE_LAST.
// Baked: the part's missing icons are pasted as ONE svg of filled paths, then made components (~1 s per 600).
// Not baked: drawn by H.icon (stroke outlined one by one) in slices of LUCIDE_BUDGET ms, { more: true }
// until none is left (run.mjs reruns the step).
const t0 = Date.now();
const SHEET = "Lucide on demand";
let page = figma.root.children.find((p) => /lucide/i.test(p.name));
if (!page) {
  page = figma.createPage();
  page.name = "👻 lucide-icons";
}
await page.loadAsync();
const known = new Set();
for (const c of page.findAllWithCriteria({ types: ["COMPONENT"] })) if (c.name.startsWith("Icon / ")) known.add(c.name.slice(7));
const todo = LUCIDE_NAMES.filter((n) => !known.has(n));

// the sheet is a wrapping auto-layout: relaid out on every append, it slows the build down as it grows
// (880 icons in the first 20 s, 340 in the fourth); layout off while adding, one relayout at the end
const sheetNow = () => page.children.find((n) => n.type === "FRAME" && n.name === SHEET);
const layoutOff = (sheet) => {
  if (sheet && sheet.layoutMode !== "NONE") sheet.layoutMode = "NONE";
};
const layoutOn = (sheet) => {
  if (!sheet) return;
  sheet.layoutMode = "HORIZONTAL";
  sheet.layoutWrap = "WRAP";
  sheet.itemSpacing = 16;
  sheet.counterAxisSpacing = 16;
  sheet.primaryAxisSizingMode = "FIXED";
  sheet.counterAxisSizingMode = "AUTO";
};
const newSheet = () => {
  const f = figma.createFrame();
  f.name = SHEET;
  f.fills = [];
  f.resize(40 * 40 - 16, 24);
  page.appendChild(f);
  return f;
};
const paintIcon = (comp) => {
  if (V["icon/default"]) for (const v of comp.findAll((n) => n.type === "VECTOR")) if (!v.fills[0]?.boundVariables?.color) v.fills = [solid("icon/default")];
};

let drawn = 0;
let missing = 0;
let left = 0;
const baked = LUCIDE_BAKED;
if (baked) {
  const sheet = sheetNow() || newSheet();
  layoutOff(sheet);
  const rule = (w) => (w === "EVENODD" ? "evenodd" : "nonzero");
  const names = todo.filter((n) => baked[n]);
  missing = todo.length - names.length;
  if (names.length) {
    const cells = names.map((n, i) => {
      const [x, y, paths] = baked[n];
      const d = paths.map(([w, p]) => `<path d="${p}" fill="#000" fill-rule="${rule(w)}"/>`).join("");
      return `<svg x="${(i % 40) * 40}" y="${Math.floor(i / 40) * 40}" width="24" height="24" viewBox="0 0 24 24"><g transform="translate(${x} ${y})">${d}</g></svg>`;
    });
    const pasted = figma.createNodeFromSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="${Math.ceil(names.length / 40) * 40}">${cells.join("")}</svg>`);
    page.appendChild(pasted);
    const frames = [...pasted.children];
    for (let i = 0; i < frames.length; i++) {
      let frame = frames[i];
      if (frame.type !== "FRAME") {
        const wrap = figma.createFrame();
        wrap.resize(24, 24);
        pasted.appendChild(wrap);
        wrap.appendChild(frame);
        frame = wrap;
      }
      // one vector per icon, like H.icon (several paths only when winding rules differ)
      for (const g of frame.children) if (g.type === "GROUP") figma.ungroup(g);
      const vecs = frame.findAll((n) => n.type === "VECTOR");
      const vector = vecs.length > 1 ? figma.flatten(vecs, frame) : vecs[0];
      if (!vector) {
        missing++;
        continue;
      }
      vector.name = "Vector";
      vector.constraints = { horizontal: "SCALE", vertical: "SCALE" };
      frame.fills = [];
      frame.clipsContent = false;
      const comp = figma.createComponentFromNode(frame);
      comp.name = "Icon / " + names[i];
      paintIcon(comp);
      sheet.appendChild(comp);
      drawn++;
      if (drawn % 200 === 0) await H.pause(1); // lets Figma repaint and the cursor follow
    }
    pasted.remove();
  }
} else {
  layoutOff(sheetNow());
  for (const name of todo) {
    if (Date.now() - t0 > LUCIDE_BUDGET) {
      left++;
      continue;
    }
    const comp = await H.icon(name, ICON);
    if (!comp) {
      missing++;
      continue;
    }
    // a plugin not reloaded since a deletion (--wipe, by hand) hands back the deleted component, parentless
    if (!comp.parent) (sheetNow() || newSheet()).appendChild(comp);
    paintIcon(comp);
    drawn++;
    if (drawn === 1) layoutOff(sheetNow()); // sheet created by the first icon drawn
    if (drawn % 40 === 0) await H.pause(1);
  }
}
const total = known.size + drawn;
const sheet = sheetNow();
if (left) {
  layoutOn(sheet);
  return { drawn, total, left, more: true };
}

// last part: the sheet in alphabetical order, reordered with layout off
if (sheet && LUCIDE_LAST) {
  const kids = [...sheet.children].sort((a, b) => a.name.localeCompare(b.name));
  if (kids.some((k, i) => sheet.children[i] !== k)) kids.forEach((k, i) => sheet.insertChild(i, k));
}
layoutOn(sheet);
return { drawn, total, missing, baked: !!baked, ms: Date.now() - t0 };
