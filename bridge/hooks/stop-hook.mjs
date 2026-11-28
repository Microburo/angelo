#!/usr/bin/env node
// Claude Code Stop hook: the turn is over, so the agent cursor held between calls leaves the canvas,
// unless main is still on a note in Working (the note's end removes it then). Bridge down or plugin
// closed: nothing happens. Never blocks the stop.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { readStdin, call } from "./hook-lib.mjs";

// The hook runs for every Claude Code session of the machine: only one that called angelo lately
// (a tool use in the end of its transcript) owns main's cursor. Unreadable transcript: release.
const TAIL = 512 * 1024;
const usedAngelo = (path) => {
  if (!path) return true;
  let fd;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(TAIL, size));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    return /"name":\s*"mcp__angelo__/.test(buf.toString("utf8"));
  } catch {
    return true;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};

let input = {};
try {
  input = JSON.parse(await readStdin());
} catch {}
if (!usedAngelo(input.transcript_path)) process.exit(0);
try {
  await call("/rpc", { method: "POST", body: { method: "exec", params: { code: 'H.releaseIdle("main"); return 1;', quiet: true } }, timeout: 2500 });
} catch {}
process.exit(0);
