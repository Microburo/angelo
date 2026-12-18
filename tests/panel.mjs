// The panel's own code without a browser: cards that must survive a refresh, and what a
// window kept waiting says when it knocks again.
//
//   node tests/panel.mjs [path to plugin/src]

import * as esbuild from "esbuild";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), "../plugin/src"));
const results = [];
const check = (name, pass, detail = "") => {
  results.push(!!pass);
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${!pass && detail ? `  (${detail})` : ""}`);
};

async function cards() {
  const box = {
    hidden: true,
    kids: [],
    addEventListener() {},
    querySelectorAll: () => [...box.kids],
    append(card) {
      card.remove = () => box.kids.splice(box.kids.indexOf(card), 1);
      box.kids.push(card);
    },
    // a whole new markup: every card is a new one
    set innerHTML(html) {
      box.kids = [];
      for (const m of html.matchAll(/data-perm="([^"]*)"/g)) box.append({ dataset: { perm: m[1] } });
    },
  };
  const stubs = {
    "./dom": `export const $ = () => globalThis.__box; export const esc = String; export const notify = () => {};`,
    "./link": `export const tell = () => true;`,
    "./state": `export const S = globalThis.__S;`,
    "./markdown": `export const richText = String;`,
    "./shell": `export const open = () => {}; export const renderBadge = () => {};`,
  };
  const S = { perms: [] };
  Object.assign(globalThis, { __box: box, __S: S, notesOpen: true, document: { createElement: () => ({ dataset: {} }) } });
  const built = await esbuild.build({
    entryPoints: [join(SRC, "panel/perms.ts")],
    bundle: true,
    write: false,
    format: "esm",
    plugins: [
      {
        name: "stubs",
        setup(build) {
          build.onResolve({ filter: /^\.\// }, (a) => (stubs[a.path] ? { path: a.path, namespace: "stub" } : undefined));
          build.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: stubs[a.path], loader: "js" }));
        },
      },
    ],
  });
  const { renderPerms } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);
  const ids = () => box.kids.map((card) => card.dataset.perm).join();
  S.perms = [{ id: "a", kind: "question", questions: [] }];
  renderPerms();
  const first = box.kids[0];
  S.perms = [...S.perms, { id: "b", kind: "permission", title: "Run" }];
  renderPerms();
  check("cards: a question being answered is not redrawn when another one arrives", box.kids[0] === first && ids() === "a,b", ids());
  const second = box.kids[1];
  S.perms = [S.perms[1]];
  renderPerms();
  check("cards: an answered one goes, the other stays as it is", box.kids[0] === second && ids() === "b", ids());
  S.perms = [];
  renderPerms();
  check("cards: none left, the box is hidden", box.hidden && !box.kids.length, ids());
}

function waiting() {
  const html = readFileSync(join(SRC, "ui.html"), "utf8");
  const from = html.indexOf("let nextTry = 0;");
  const to = html.indexOf("const ticker = new Worker");
  const code = html.slice(from, html.lastIndexOf("try {", to));
  const opened = [];
  class Socket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      opened.push(this);
    }
    send() {}
  }
  const el = () => ({ className: "", title: "", textContent: "" });
  const { connect } = new Function(
    "WebSocket", "window", "dot", "state", "setTimeout",
    `const URLS = ["ws://localhost:1/plugin"], BUILD = "", INSTANCE = "", UNSENT_TTL = 0, unsent = [], rows = new Map();
     let socket = null, attempt = 0, inflight = 0, step = null, links = null, lastSelection = null, downWhy = "";
     const linkTitle = () => "", finish = () => {}, onLinks = () => {};
     ${code}
     return { connect };`
  )(Socket, {}, el(), el(), () => 0);
  const knock = () => {
    connect();
    return opened[opened.length - 1];
  };
  const drop = (ws, code) => {
    ws.readyState = 3;
    ws.onclose({ code, reason: "" });
  };
  const first = knock();
  check("slot: a first try does not say it is waiting", !first.url.includes("waiting"), first.url);
  drop(first, 1013);
  const second = knock();
  check("slot: refused, the next try says it is waiting", second.url.endsWith("?waiting=1"), second.url);
  drop(second, 1006);
  const third = knock();
  check("slot: a bridge that is down does not make it forget", third.url.endsWith("?waiting=1"), third.url);
  third.readyState = 1;
  third.onopen();
  third.onmessage({ data: JSON.stringify({ type: "hello" }) });
  drop(third, 1012);
  const fourth = knock();
  check("slot: once let in, it comes back as the holder", !fourth.url.includes("waiting"), fourth.url);
}

for (const group of [cards, waiting]) {
  try {
    await group();
  } catch (e) {
    check(`${group.name}: ran to the end`, false, e.stack);
  }
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length}`);
process.exit(passed === results.length ? 0 : 1);
