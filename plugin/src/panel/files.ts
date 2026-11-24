// Attachments: photos and anything else, by button, drag and drop, or paste.

import { $, ICON, esc, extOf, fmtSize, notify } from "./dom";
import { S } from "./state";
import { open } from "./shell";

const MAX_FILES = 8;
const MAX_FILE_MB = 12;
const MAX_TOTAL_MB = 40;
const MIME: Record<string, string> = { pdf: "application/pdf", md: "text/markdown", txt: "text/plain", json: "application/json", csv: "text/csv", svg: "image/svg+xml", zip: "application/zip", gif: "image/gif", mp4: "video/mp4", mov: "video/quicktime", fig: "application/octet-stream" };
const PREVIEWABLE = ["image/svg+xml", "image/gif"]; // other images are redrawn as photos

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH) as any);
  return btoa(s);
};

export function renderFiles() {
  const box = $("files");
  box.hidden = !S.files.length;
  box.innerHTML = S.files
    .map((p, i) =>
      p.isImage && p.preview
        ? `<span class="athumb" title="${esc(p.name)} · ${fmtSize(p.size)}" style="background-image:url(${p.preview})"><button class="x" type="button" data-rm-file="${i}" title="Remove">${ICON.x}</button></span>`
        : `<span class="fchip" title="${esc(p.name)} · ${fmtSize(p.size)}"><span class="ext">${esc((extOf(p.name) || "file").slice(0, 4).toUpperCase())}</span><span class="fn">${esc(p.name)}</span><span class="muted">${fmtSize(p.size)}</span><button class="x" type="button" data-rm-file="${i}" title="Remove">${ICON.x}</button></span>`
    )
    .join("");
  $("addFile").disabled = S.files.length >= MAX_FILES;
  $("fileHint").textContent = S.files.length > 1 ? `${S.files.length}/${MAX_FILES}` : "";
}

export function clearFiles() {
  S.files.forEach((p) => p.preview && URL.revokeObjectURL(p.preview));
  S.files = [];
  renderFiles();
}

// photos are scaled to 1600 px and saved as PNG or JPEG, which Claude and Figma both read
async function addPhoto(f: File): Promise<boolean> {
  try {
    const bmp = await createImageBitmap(f);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d")!;
    const png = f.type === "image/png";
    if (!png) {
      g.fillStyle = "#fff";
      g.fillRect(0, 0, w, h);
    }
    g.drawImage(bmp, 0, 0, w, h);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), png ? "image/png" : "image/jpeg", 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const base = (f.name || "photo").replace(/\.[^.]+$/, "");
    S.files.push({ name: `${base}.${png ? "png" : "jpg"}`, mime: blob.type, size: bytes.length, data: toBase64(bytes), preview: URL.createObjectURL(blob), isImage: true });
    renderFiles();
    return true;
  } catch {
    return false; // e.g. HEIC: fall back to attaching the original
  }
}

async function addRaw(f: File) {
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const mime = f.type || MIME[extOf(f.name)] || "application/octet-stream";
    const previewable = PREVIEWABLE.includes(mime);
    S.files.push({ name: f.name || "file", mime, size: bytes.length, data: toBase64(bytes), preview: previewable ? URL.createObjectURL(f) : null, isImage: previewable });
    renderFiles();
  } catch {
    notify("Could not read " + (f.name || "that file"));
  }
}

async function addFile(f: File) {
  if (!f) return;
  if (S.files.length >= MAX_FILES) return notify(`Up to ${MAX_FILES} files per note`);
  if (f.size > MAX_FILE_MB * 1048576) return notify(`${f.name || "File"} is over ${MAX_FILE_MB} MB`);
  if (S.files.reduce((a, x) => a + x.size, 0) + f.size > MAX_TOTAL_MB * 1048576) return notify(`Over ${MAX_TOTAL_MB} MB in total`);
  const photo = f.type.startsWith("image/") && !PREVIEWABLE.includes(f.type);
  if (photo && (await addPhoto(f))) return;
  await addRaw(f);
}

// files dropped on the bar or pasted while it is folded open the panel
export async function attach(list: File[]) {
  open(false);
  for (const f of list) await addFile(f);
}

$("addFile").onclick = () => $("fileInput").click();
$("fileInput").addEventListener("change", async (e: any) => {
  await attach([...e.target.files]);
  e.target.value = "";
});
$("files").addEventListener("click", (e: any) => {
  const rm = e.target.closest("[data-rm-file]");
  if (!rm) return;
  const [gone] = S.files.splice(Number(rm.dataset.rmFile), 1);
  if (gone && gone.preview) URL.revokeObjectURL(gone.preview);
  renderFiles();
});

// drag and drop anywhere on the panel (the drop itself is routed by the bar); paste from the clipboard
const hasFiles = (dt: DataTransfer | null) => !!dt && [...(dt.types || [])].includes("Files");
function filesFrom(dt: DataTransfer | null): File[] {
  const out: File[] = [];
  for (const it of dt?.items || []) {
    const f = it.kind === "file" ? it.getAsFile() : null;
    if (f) out.push(f);
  }
  if (!out.length && dt?.files) out.push(...dt.files);
  return out;
}
let dragDepth = 0;
document.addEventListener("dragenter", (e) => {
  if (!hasFiles(e.dataTransfer)) return;
  e.preventDefault();
  dragDepth++;
  document.body.classList.add("dragging");
});
document.addEventListener("dragover", (e) => {
  if (!hasFiles(e.dataTransfer)) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = "copy";
});
document.addEventListener("dragleave", (e) => {
  if (!hasFiles(e.dataTransfer)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove("dragging");
});
document.addEventListener("drop", () => {
  dragDepth = 0;
  document.body.classList.remove("dragging");
});
document.addEventListener("paste", async (e) => {
  const list = filesFrom(e.clipboardData);
  if (!list.length) return;
  e.preventDefault();
  await attach(list);
});
