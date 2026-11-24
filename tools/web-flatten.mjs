// Fewest nesting levels for a frame already in Figma (rule: a page is resolved with as few nested
// auto-layout frames / wrappers as possible), in place, never rebuilt. Bottom-up, one candidate at a time:
//   margins — a margin every flow child carries (a wrap's padding, a plain frame's own padding) moves up to
//             the parent: counter-axis sides → parent padding; leading of the first / trailing of the last
//             → parent padding; trailing shared by all but the last → the gap
//   unwrap  — a plain single-child wrap left with padding: the padding goes onto its child (a plain frame
//             grows by it, a text box grows on that side with its glyphs held at the other), then the
//             wrap is removed
//   merge   — a plain frame that is its parent's only flow child: its layout (direction, gap, alignment)
//             goes to the parent, its offset and padding become the parent's padding, its children move up;
//             a narrower child centred in the parent is kept (a centred column is a hugging wrap centred by
//             its parent's alignment, never side paddings computed to centre it)
//   center  — side paddings equal on both sides of a frame whose children are all centred and none fills
//             that axis: the padding only centres → removed, the parent's alignment centres
//   hug     — a plain frame fixed to exactly the size of its content → hugs it
// Every candidate is checked on the boxes it could move (its parent, and every drawn layer below it):
// one moved by more than half a pixel → the candidate is undone. Instances and their insides are left
// alone (an override is keyed by its layer path: moving layers in a main drops them).
// Usage: node tools/web-flatten.mjs --file <Figma file> --root <node id> [--dry]

import { makeRpc } from "./web-lib.mjs";

const args = process.argv.slice(2);
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const file = opt("--file");
const root = opt("--root");
const dry = args.includes("--dry");
if (!file || !root) throw new Error("usage: web-flatten.mjs --file <Figma file> --root <id> [--dry]");
const rpc = makeRpc(file, { quiet: true });
const t0 = Date.now();

// plugin side: flatten the subtree of `id` (deep) or only `id`'s own level (shallow)
const FLATTEN = (id, deep, dry) => `
const dry=${dry}, deep=${deep};
const top=await figma.getNodeByIdAsync(${JSON.stringify(id)});
if(!top) return {error:"no node ${id}"};
const AX={HORIZONTAL:{main:["paddingLeft","paddingRight"],cross:["paddingTop","paddingBottom"]},VERTICAL:{main:["paddingTop","paddingBottom"],cross:["paddingLeft","paddingRight"]}};
const PADS=["paddingTop","paddingRight","paddingBottom","paddingLeft"];
const vis=(ps)=>Array.isArray(ps)&&ps.some(p=>p.visible!==false&&(p.opacity??1)>0);
const inInst=(n)=>n.id.includes(";");
const auto=(n)=>n.type==="FRAME"&&!inInst(n)&&n.layoutMode&&n.layoutMode!=="NONE"&&n.layoutMode!=="GRID";
// draws nothing of its own: removing it changes no pixel
const plain=(n)=>auto(n)&&!vis(n.fills)&&!vis(n.strokes)&&!(n.effects||[]).some(e=>e.visible!==false)&&!n.clipsContent&&n.opacity===1&&n.blendMode!=="MULTIPLY"&&!n.isMask&&n.visible;
const flow=(n)=>n.children.filter(k=>k.visible&&k.layoutPositioning!=="ABSOLUTE");
const box=(n)=>{const b=n.absoluteBoundingBox;return b?[b.x,b.y,b.width,b.height]:null;};
// the boxes a change under P can move: P and every drawn layer below it (instances whole)
const snap=(P)=>{const m=new Map();const walk=(n)=>{if(!n.visible)return;const b=box(n);if(b&&(n===P||!("children" in n)||n.type==="INSTANCE"||vis(n.fills)||vis(n.strokes)))m.set(n.id,[n,b]);if("children" in n&&n.type!=="INSTANCE")for(const k of n.children)walk(k);};walk(P);return m;};
const same=(m)=>{for(const [,[n,b]] of m){if(n.removed)return false;const c=box(n);if(!c||c.some((v,i)=>Math.abs(v-b[i])>0.5))return false;}return true;};
const props=(n)=>{const o={};for(const k of [...PADS,"itemSpacing","layoutMode","primaryAxisAlignItems","counterAxisAlignItems","primaryAxisSizingMode","counterAxisSizingMode","layoutWrap","counterAxisSpacing","layoutSizingHorizontal","layoutSizingVertical","textAutoResize","textAlignVertical"])if(k in n)o[k]=n[k];o.w=n.width;o.h=n.height;return o;};
const restore=(n,o)=>{for(const k of ["layoutMode","layoutWrap"])if(k in o&&n[k]!==o[k])n[k]=o[k];for(const [k,v] of Object.entries(o)){if(k==="w"||k==="h"||k==="layoutMode"||k==="layoutWrap"||v==null)continue;try{if(n[k]!==v)n[k]=v;}catch{}}if(n.type==="TEXT"&&o.textAutoResize==="NONE"||n.layoutSizingHorizontal==="FIXED"||n.layoutSizingVertical==="FIXED"){try{if(Math.abs(n.width-o.w)>0.01||Math.abs(n.height-o.h)>0.01)n.resize(o.w,o.h);}catch{}}};
const stats={margins:0,unwrap:0,merge:0,center:0,hug:0,undone:0,removed:0};
const fonts=new Set();
const font=async(t)=>{const f=t.fontName;if(f===figma.mixed){for(const s of t.getStyledTextSegments(["fontName"]))await figma.loadFontAsync(s.fontName);}else{const k=f.family+"|"+f.style;if(!fonts.has(k)){fonts.add(k);await figma.loadFontAsync(f);}}};
// try a change: kept only if no box under P moved
const attempt=async(P,touched,fn,kind)=>{
  const m=snap(P);const saved=touched.map(n=>[n,props(n)]);const undo=[];
  try{await fn(undo);}catch(e){undo.push(()=>{});stats.err=(stats.err||0)+1;stats.lastErr=String(e).slice(0,120);}
  if(!dry&&same(m)&&!stats.failNow){stats[kind]++;return true;}
  for(const u of undo.reverse())u();for(const [n,o] of saved.reverse())if(!n.removed)restore(n,o);
  if(!dry)stats.undone++;return false;
};
// a wrap removed: kept hidden until the check, so an undo puts the child back
const lift=(W,undo)=>{const P=W.parent,i=P.children.indexOf(W),c=W.children[0];const sh=c.layoutSizingHorizontal,sv=c.layoutSizingVertical;P.insertChild(i,c);try{if(W.layoutSizingHorizontal==="FILL")c.layoutSizingHorizontal="FILL";if(W.layoutSizingVertical==="FILL")c.layoutSizingVertical="FILL";}catch{}W.visible=false;undo.push(()=>{W.insertChild(0,c);try{c.layoutSizingHorizontal=sh;c.layoutSizingVertical=sv;}catch{}W.visible=true;});return c;};
const doomed=[];
// 1. margins every flow child carries → the parent
const margins=async(P)=>{
  if(!auto(P))return;const ks=flow(P);if(!ks.length)return;const ax=AX[P.layoutMode];
  const give=(k,side)=>plain(k)?k[side]:0;
  const moves=[];
  for(const side of ax.cross){const m=Math.min(...ks.map(k=>give(k,side)));if(m>0.01)moves.push([side,m,ks,side]);}
  const lead=give(ks[0],ax.main[0]);if(lead>0.01)moves.push([ax.main[0],lead,[ks[0]],ax.main[0]]);
  const trail=give(ks[ks.length-1],ax.main[1]);if(trail>0.01)moves.push([ax.main[1],trail,[ks[ks.length-1]],ax.main[1]]);
  if(ks.length>1&&P.primaryAxisAlignItems!=="SPACE_BETWEEN"){const g=Math.min(...ks.slice(0,-1).map(k=>give(k,ax.main[1])));if(g>0.01)moves.push(["itemSpacing",g,ks.slice(0,-1),ax.main[1]]);}
  for(const [to,m,from,side] of moves){
    if(dry){stats.margins++;continue;}
    await attempt(P,[P,...from],async()=>{
      P[to]+=m;
      for(const k of from){k[side]-=m;const fx=side==="paddingLeft"||side==="paddingRight";const sz=fx?k.layoutSizingHorizontal:k.layoutSizingVertical;if(sz==="FIXED")k.resize(fx?k.width-m:k.width,fx?k.height:k.height-m);}
    },"margins");
  }
};
// 2. a single-child wrap: its padding onto the child, then gone
const unwrap=async(W)=>{
  const P=W.parent;if(!plain(W)||!auto(P)||W.layoutPositioning==="ABSOLUTE"||W.children.length!==1)return;
  const c=W.children[0];if(!c.visible||c.layoutPositioning==="ABSOLUTE")return;
  const pad=PADS.map(s=>W[s]);const any=pad.some(v=>v>0.01);
  if(dry){stats.unwrap++;doomed.push(W.name);return;}
  // a child that can't hold padding (a text, an instance): a margin along the parent's axis goes to the
  // plain neighbour on that side (its padding), never into the child's own box (a taller text box reads
  // as more lines); a cross-axis margin keeps the wrap
  let nb=null;
  if(any&&!plain(c)){
    const ax=AX[P.layoutMode],ks=flow(P),i=ks.indexOf(W);
    if(ax.cross.some(s=>W[s]>0.01))return;
    const lead=W[ax.main[0]],trail=W[ax.main[1]],prev=ks[i-1],next=ks[i+1];
    if((lead>0.01&&!(prev&&plain(prev)))||(trail>0.01&&!(next&&plain(next))))return;
    nb={lead,trail,prev,next,ax};
  }
  await attempt(P,[c,...(nb?[nb.prev,nb.next].filter(Boolean):[])],async(undo)=>{
    if(nb){
      const grow=(k,side,v)=>{const fx=side==="paddingLeft"||side==="paddingRight";const fixed=(fx?k.layoutSizingHorizontal:k.layoutSizingVertical)==="FIXED";k[side]+=v;if(fixed)k.resize(fx?k.width+v:k.width,fx?k.height:k.height+v);};
      if(nb.lead>0.01)grow(nb.prev,nb.ax.main[1],nb.lead);
      if(nb.trail>0.01)grow(nb.next,nb.ax.main[0],nb.trail);
    }
    else if(any){const fixH=c.layoutSizingHorizontal==="FIXED",fixV=c.layoutSizingVertical==="FIXED";PADS.forEach((s,i)=>c[s]+=pad[i]);if(fixH||fixV)c.resize(c.width+(fixH?pad[1]+pad[3]:0),c.height+(fixV?pad[0]+pad[2]:0));}
    lift(W,undo);
  },"unwrap")&&doomed.push(W);
};
// 3. a plain only flow child: its layout and padding go to the parent, its children move up
const merge=async(P)=>{
  if(!auto(P)||P.children.length!==1)return;const F=P.children[0];
  if(!plain(F)||F.layoutPositioning==="ABSOLUTE"||F.children.some(k=>k.layoutPositioning==="ABSOLUTE")||F.layoutWrap==="WRAP")return;
  // centred and narrower on the cross axis: keep it as the centred wrap (center + hug below)
  const crossH=P.layoutMode==="VERTICAL",lo=crossH?F.x:F.y,hi=crossH?P.width-(F.x+F.width):P.height-(F.y+F.height);
  const fillX=crossH?F.layoutSizingHorizontal==="FILL":F.layoutSizingVertical==="FILL";
  if(!fillX&&lo>0.5&&hi>0.5&&Math.abs(lo-hi)<=1)return;
  if(dry){stats.merge++;doomed.push(F.name);return;}
  const kids=[...F.children];
  await attempt(P,[P,...kids],async(undo)=>{
    const x=F.x,y=F.y,pw=P.width,ph=P.height;
    const pad=[y+F.paddingTop,pw-(x+F.width)+F.paddingRight,ph-(y+F.height)+F.paddingBottom,x+F.paddingLeft];
    const hugW=P.layoutSizingHorizontal==="HUG",hugH=P.layoutSizingVertical==="HUG";
    P.layoutMode=F.layoutMode;P.itemSpacing=F.itemSpacing;P.primaryAxisAlignItems=F.primaryAxisAlignItems;P.counterAxisAlignItems=F.counterAxisAlignItems;
    PADS.forEach((s,i)=>P[s]=pad[i]);
    // a fixed child of a hugging parent: the parent keeps that size
    if(hugW&&F.layoutSizingHorizontal==="FIXED")P.layoutSizingHorizontal="FIXED";
    if(hugH&&F.layoutSizingVertical==="FIXED")P.layoutSizingVertical="FIXED";
    for(const k of kids){const sh=k.layoutSizingHorizontal,sv=k.layoutSizingVertical;P.appendChild(k);try{k.layoutSizingHorizontal=sh;k.layoutSizingVertical=sv;}catch{}}
    F.visible=false;
    undo.push(()=>{for(const k of kids)F.appendChild(k);F.visible=true;});
  },"merge")&&doomed.push(F);
};
// 4. side paddings that only centre: the parent's alignment centres instead
const center=async(P)=>{
  if(!auto(P))return;const ks=flow(P);if(!ks.length)return;const [a,b]=AX[P.layoutMode].cross;
  if(!(P[a]>0.5&&P[b]>0.5&&Math.abs(P[a]-P[b])<=1))return;
  const fills=P.layoutMode==="VERTICAL"?ks.some(k=>k.layoutSizingHorizontal==="FILL"):ks.some(k=>k.layoutSizingVertical==="FILL");
  if(fills||(P.counterAxisAlignItems!=="CENTER"&&ks.length>1))return;
  if(dry){stats.center++;return;}
  await attempt(P,[P],async()=>{P.counterAxisAlignItems="CENTER";P[a]=0;P[b]=0;},"center");
};
// 5. fixed to exactly its content → hug
const hug=async(F)=>{
  if(!plain(F)||!F.parent||!flow(F).length)return;
  for(const [k,c] of [["layoutSizingHorizontal","primaryAxisSizingMode"],["layoutSizingVertical","counterAxisSizingMode"]]){
    if(F[k]!=="FIXED")continue;
    if(dry){stats.hug++;continue;}
    await attempt(F.parent.type==="PAGE"?F:F.parent,[F],async()=>{F[k]="HUG";},"hug");
  }
};
const depth=(n,d=0)=>("children" in n&&n.type!=="INSTANCE"&&n.children.length?Math.max(...n.children.map(k=>depth(k,d+1))):d);
const frames=(n)=>(n.type==="FRAME"&&!inInst(n)?1:0)+("children" in n&&n.type!=="INSTANCE"?n.children.reduce((s,k)=>s+frames(k),0):0);
const before={depth:depth(top),frames:frames(top)};
const visit=async(n)=>{
  if(!("children" in n)||n.type==="INSTANCE"||inInst(n))return;
  if(deep)for(const k of [...n.children])await visit(k);
  // own level, repeated while it simplifies (a merge can expose a new only child)
  for(let r=0;r<4;r++){const s=stats.margins+stats.unwrap+stats.merge;await margins(n);for(const k of [...n.children])if(!k.removed&&k.visible)await unwrap(k);await merge(n);if(stats.margins+stats.unwrap+stats.merge===s||dry)break;}
  await center(n);await hug(n);
};
await visit(top);
for(const W of doomed)if(!dry&&W.removed===false&&!W.visible&&W.children.length===0){W.remove();stats.removed++;}
return {...stats,before,after:dry?null:{depth:depth(top),frames:frames(top)},names:dry?doomed.slice(0,40):undefined};
`;

const kids = await rpc(`const r=await figma.getNodeByIdAsync(${JSON.stringify(root)});return r?r.children.map(k=>[k.id,k.name]):null;`, "flatten · list");
if (!kids) throw new Error(`no node ${root}`);
const total = { margins: 0, unwrap: 0, merge: 0, center: 0, hug: 0, undone: 0, removed: 0, frames: [0, 0], depth: [0, 0] };
for (const [id, name] of kids) {
  const t = Date.now();
  const r = await rpc(FLATTEN(id, true, dry), `flatten · ${name}`);
  if (r?.error) { console.log(`${name}: ${r.error}`); continue; }
  for (const k of ["margins", "unwrap", "merge", "center", "hug", "undone", "removed"]) total[k] += r[k] || 0;
  total.frames[0] += r.before.frames; total.frames[1] += r.after?.frames ?? r.before.frames;
  total.depth[0] = Math.max(total.depth[0], r.before.depth); total.depth[1] = Math.max(total.depth[1], r.after?.depth ?? r.before.depth);
  console.log(`${name}: ${r.before.frames} → ${r.after?.frames ?? "?"} frames, depth ${r.before.depth} → ${r.after?.depth ?? "?"} · margins ${r.margins} unwrap ${r.unwrap} merge ${r.merge} center ${r.center} hug ${r.hug} undone ${r.undone}${r.err ? ` · errors ${r.err} (${r.lastErr})` : ""} · ${Date.now() - t} ms${r.names ? "\n  " + r.names.join(", ") : ""}`);
}
// the root's own level last (its sections may now share a margin)
const r = await rpc(FLATTEN(root, false, dry), "flatten · root");
for (const k of ["margins", "unwrap", "merge", "center", "hug", "undone", "removed"]) total[k] += r?.[k] || 0;
console.log(`total: frames ${total.frames[0]} → ${total.frames[1]}, depth ${total.depth[0]} → ${total.depth[1]} · margins ${total.margins} unwrap ${total.unwrap} merge ${total.merge} center ${total.center} hug ${total.hug} undone ${total.undone} removed ${total.removed} · ${Date.now() - t0} ms${dry ? " (dry)" : ""}`);
