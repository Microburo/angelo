// Shared by the Claude Code hooks: talk to the local angelo bridge, find the note Claude is on,
// wait for the panel's answer. Any failure (bridge down, panel closed) returns null: the hook then
// prints nothing and the terminal asks. A hook never starts the bridge.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { bridgeCall, claudeSession } from "../src/client.mjs";

export const BASE = `http://127.0.0.1:${process.env.ANGELO_PORT || 8787}`;

export const readStdin = () =>
  new Promise((resolve) => {
    let s = "";
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => resolve(s));
  });

export const call = (path, { method = "GET", body, timeout = 2000 } = {}) => bridgeCall(BASE, path, { method, body, timeout });

// Does the end of this session's transcript match?
// Unreadable or missing transcript: `fallback`.
const TAIL = 512 * 1024;
export function transcriptTail(path, re, fallback) {
  if (!path) return fallback;
  let fd;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(TAIL, size));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    return re.test(buf.toString("utf8"));
  } catch {
    return fallback;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The panel takes over only while it is open and this session claimed a note still in Working (its own,
// not another session's): any other session asks at the terminal.
export async function noteInPanel() {
  const session = claudeSession();
  if (!session) return null;
  try {
    const h = await call(`/notes/health?session=${encodeURIComponent(session)}`, { timeout: 1500 });
    return h.panel && h.working ? { id: h.working } : null;
  } catch {
    return null;
  }
}

// Post a prompt to the panel and hold one long poll until it is answered; null when nobody answers in time.
export async function askPanel(body, waitMs) {
  let p;
  try {
    p = await call("/permissions", { method: "POST", body });
  } catch {
    return null;
  }
  try {
    const cur = await call(`/permissions/${p.id}?wait=${waitMs}`, { timeout: waitMs + 3000 });
    if (cur.status === "answered") return cur;
  } catch {}
  try {
    await call(`/permissions/${p.id}/expire`, { method: "POST", body: {} });
  } catch {}
  return null;
}
