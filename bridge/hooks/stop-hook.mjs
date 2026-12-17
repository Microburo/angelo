#!/usr/bin/env node
// Claude Code Stop hook: the turn is over, so the agent cursor held between calls leaves the canvas,
// unless main is still on a note in Working (the note's end removes it then). Bridge down or plugin
// closed: nothing happens. Never blocks the stop.
import { readStdin, call, transcriptTail } from "./hook-lib.mjs";

// The hook runs for every Claude Code session of the machine: only one that called angelo lately
// (a tool call in the end of its transcript) owns main's cursor. Unreadable transcript: release.
// An angelo MCP tool call (not the tool's definition, listed in any session that loads the MCP),
// or a command reaching the bridge over HTTP when the MCP is down (notes API, /rpc)
const usedAngelo = (path) =>
  transcriptTail(path, /"type":"tool_use","id":"[^"]*","name":"mcp__angelo__|"command":"(?:[^"\\]|\\.)*(127\.0\.0\.1|localhost):8787/, true);

let input = {};
try {
  input = JSON.parse(await readStdin());
} catch {}
if (!usedAngelo(input.transcript_path)) process.exit(0);
try {
  await call("/rpc", { method: "POST", body: { method: "exec", params: { code: 'H.releaseIdle("main"); return 1;', quiet: true } }, timeout: 2500 });
} catch {}
process.exit(0);
