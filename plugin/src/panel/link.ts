// Every frame the panel sends to the bridge goes through here. `ask` waits for the answer carrying the same
// `ref` (note-created, or note-error); `tell` is fire-and-forget and says so when there is no bridge.
// Both sit on the bar's `send` (the bar owns the socket).

import { notify } from "./dom";

type Wait = { resolve: (v: any) => void; reject: (e: Error) => void; timer: number };
let seq = 0;
const waits = new Map<string, Wait>();

export const isOpen = () => !!socket && socket.readyState === 1;

export function ask(frame: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!isOpen()) return reject(new Error("no bridge"));
    const ref = `n${++seq}`;
    const timer = window.setTimeout(() => {
      waits.delete(ref);
      reject(new Error("the bridge did not answer"));
    }, 15000);
    waits.set(ref, { resolve, reject, timer });
    send({ ...frame, ref });
  });
}

/** Answers the `ask` with this ref. False when nobody was waiting for it. */
export function settle(ref: string, error: string | null, value?: unknown): boolean {
  const w = waits.get(ref);
  if (!w) return false;
  waits.delete(ref);
  clearTimeout(w.timer);
  error ? w.reject(new Error(error)) : w.resolve(value);
  return true;
}

export const failAll = (error: string) => [...waits.keys()].forEach((ref) => settle(ref, error));

export function tell(frame: Record<string, unknown>): boolean {
  if (!isOpen()) {
    notify("No bridge: start Claude Code or npm run bridge");
    return false;
  }
  send(frame);
  return true;
}
