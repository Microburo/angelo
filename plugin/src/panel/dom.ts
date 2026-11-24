// DOM and plugin-message helpers shared by the panel modules. Panel data is loose JSON from the bridge, hence `any`.

export const $ = (id: string): any => document.getElementById(id);
export const q = (selector: string): any => document.querySelector(selector);

export const post = (m: Record<string, unknown>) => parent.postMessage({ pluginMessage: { kind: "notes", ...m } }, "*");
export const notify = (text: string) => post({ type: "notify", text });
/** Window size is set from the top edge: it stays put, the bottom moves. */
export const resizeWindow = (width: number, height: number) => parent.postMessage({ pluginMessage: { kind: "size", width, height, anchor: "top" } }, "*");

const ENTITY: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
export const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ENTITY[c]);

export const extOf = (name: string) => /\.([A-Za-z0-9]{1,6})$/.exec(name || "")?.[1].toLowerCase() || "";
export const fmtSize = (n: number) => (n < 1024 ? n + " B" : n < 1048576 ? Math.round(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB");

const svg = (paths: string) =>
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
export const ICON = {
  x: svg('<path d="M18 6 6 18" /><path d="m6 6 12 12" />'),
  trash: svg('<path d="M10 11v6" /><path d="M14 11v6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M3 6h18" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />'),
  reply: svg('<path d="M20 18v-2a4 4 0 0 0-4-4H4" /><path d="m9 17-5-5 5-5" />'),
  chev: svg('<path d="m9 18 6-6-6-6" />'),
};
